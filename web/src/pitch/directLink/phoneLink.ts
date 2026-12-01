// The Phone's half of its Direct link (ADR 0010): a WebRTC data channel to
// the Stage, unordered and never retransmitted, that carries the Phone's
// Pitch readings and clock pings past the server while it works. The
// WebSocket stays the way whenever it does not.
//
// Which way each message goes (`path()`):
// - `webSocket`: no open link. Readings and pings go to the server as
//   before.
// - `directLink`: the link is open and the Stage answers on it. Readings
//   and pings go on the link only. Each readings message repeats the two
//   readings before it (`wire.ts`), and while the Stage may still be waiting
//   for readings sent over the WebSocket it names the last of them as its
//   barrier (`readingGate.ts`).
// - `both`: the link is open but the Stage has said nothing on it (no ack,
//   no pong) for `STALL_MS` since the Phone sent something: Wi-Fi trouble,
//   or a link the Stage no longer reads. Every reading the Stage has not
//   acknowledged is sent again over the WebSocket, and from then on each
//   reading and ping goes both ways, until an ack comes back on the link.
//   The Stage's gate drops whichever copy arrives second.
//   A reading also goes both ways when the link still holds bytes from
//   earlier sends (`bufferedAmount`): after a burst of loss the channel's
//   congestion control can hold messages back for tens of milliseconds
//   without the Stage falling silent for `STALL_MS`.
//
// The link closes when the mic stops (`stop`), when the WebSocket drops (it
// is the link's signalling, and its close is the lost-Mic signal), and when
// the server says the active Stage changed; the Phone offers a new one at
// once after the last two, and after a failure with backoff. Readings the
// Stage had not acknowledged when the link closed go again over the
// WebSocket, so a switch either way loses nothing.

import type { ClientMessage } from "../../generated/ClientMessage";
import type { PitchReading } from "../../generated/PitchReading";
import type { RtcSignal } from "../../generated/RtcSignal";
import type { ClockPongFields } from "../clock/senderSession";
import {
  candidateOf,
  type LinkCandidate,
  type LinkChannel,
  type LinkPeer,
} from "./rtc";
import {
  CHANNEL_LABEL,
  decodeStageMessage,
  encodePing,
  encodeReadings,
  REPEATED_READINGS,
  type StageWireMessage,
} from "./wire";

/** Which way the Phone's readings and pings go now. */
export type LinkPath = "webSocket" | "directLink" | "both";

/** How long the Stage may stay silent on the link before readings go both ways. */
export const STALL_MS = 150;
/** How long an attempt may take to open before it is given up. */
export const OPEN_TIMEOUT_MS = 10_000;
/** The first wait before offering again after a failure; it doubles. */
export const RETRY_FIRST_MS = 1000;
export const RETRY_MAX_MS = 30_000;
/** At most this many unacknowledged readings are kept to send again. */
const UNACKED_LIMIT = 64;

export interface PhoneLinkOptions {
  /** Makes a peer connection; `null` where there is no WebRTC. */
  createPeer: (() => LinkPeer) | null;
  /** The live store's WebSocket: signalling, and the fallback path. */
  socket: {
    send: (message: ClientMessage) => boolean;
    /** Whether the WebSocket is open now. */
    connected: () => boolean;
    /** The Stage's Direct link steps for this Phone. */
    onSignal: (listener: (signal: RtcSignal) => void) => () => void;
    /** The server's `rtcStageChanged`. */
    onStageChanged: (listener: () => void) => () => void;
    /** Called each time the WebSocket opens or drops. */
    onConnection: (listener: (open: boolean) => void) => () => void;
  };
  /** This page's clock, ms. */
  now: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  /** Picks the first link number (`Math.random`). */
  random?: () => number;
}

export interface PhoneLink {
  /** The mic is open: offer a Direct link (inside a granted mic, so the
   * browser shows its host candidates). */
  start: () => void;
  /** The mic closed: close the link; everything goes over the WebSocket. */
  stop: () => void;
  sendReading: (reading: PitchReading) => void;
  sendPing: (t0: number) => void;
  /** Pongs that came back over the link; returns the unsubscribe. */
  onPong: (listener: (pong: ClockPongFields) => void) => () => void;
  path: () => LinkPath;
  /** Stops listening to the store. */
  dispose: () => void;
}

interface Attempt {
  link: number;
  peer: LinkPeer;
  channel: LinkChannel;
  open: boolean;
  /** The Stage's answer came: a second one is ignored. */
  answerSeen: boolean;
  /** The Stage's answer is applied: its candidates can be added. */
  answered: boolean;
  /** The Stage's candidates that came before its answer was applied. */
  pending: LinkCandidate[];
  timer: unknown;
}

export function createPhoneLink(options: PhoneLinkOptions): PhoneLink {
  const { socket } = options;
  const setTimer =
    options.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ??
    ((timer: unknown) => {
      clearTimeout(timer as ReturnType<typeof setTimeout>);
    });
  const pongListeners = new Set<(pong: ClockPongFields) => void>();

  let wanted = false;
  let attempt: Attempt | null = null;
  let nextLink = Math.floor((options.random ?? Math.random)() * 1_000_000) + 1;
  let retry: unknown = null;
  let retryMs = RETRY_FIRST_MS;
  let mode: LinkPath = "webSocket";
  /** The capture time of the last reading sent over the WebSocket. */
  let lastOverSocket: number | null = null;
  /** The barrier the link's readings name, until the Stage has it. */
  let barrier: number | null = null;
  /** The readings sent only on the link that the Stage has not acknowledged. */
  let unacked: PitchReading[] = [];
  /** The last readings sent on the link, repeated in the next message. */
  let repeated: PitchReading[] = [];
  /** When the Phone first sent on the link since the Stage last said anything. */
  let unheardSince: number | null = null;

  function send(signal: RtcSignal) {
    socket.send({ type: "rtcSignal", signal });
  }

  function sendOverSocket(reading: PitchReading) {
    socket.send({ type: "pitchReading", reading });
    lastOverSocket = reading.captureMs;
  }

  /** Sends every unacknowledged reading again over the WebSocket. */
  function resendUnacked() {
    const resend = unacked;
    unacked = [];
    for (const reading of resend) sendOverSocket(reading);
  }

  function fallBack() {
    if (mode === "directLink") resendUnacked();
    mode = "webSocket";
    unacked = [];
    repeated = [];
    barrier = null;
    unheardSince = null;
  }

  function scheduleRetry() {
    if (!wanted || retry !== null) return;
    retry = setTimer(() => {
      retry = null;
      offer();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  }

  function cancelRetry() {
    if (retry !== null) clearTimer(retry);
    retry = null;
  }

  /** Ends the current attempt; tells the Stage when `tell`. */
  function end(tell: boolean) {
    const ending = attempt;
    if (!ending) return;
    attempt = null;
    if (ending.timer !== null) clearTimer(ending.timer);
    if (tell && socket.connected()) send({ kind: "close", link: ending.link });
    ending.channel.onopen = null;
    ending.channel.onclose = null;
    ending.channel.onmessage = null;
    try {
      ending.channel.close();
    } catch {
      // Already closed.
    }
    ending.peer.onicecandidate = null;
    ending.peer.onconnectionstatechange = null;
    ending.peer.close();
    fallBack();
  }

  function fail() {
    end(true);
    scheduleRetry();
  }

  function offer() {
    if (!wanted || attempt || !options.createPeer || !socket.connected())
      return;
    cancelRetry();
    let peer: LinkPeer;
    let channel: LinkChannel;
    try {
      peer = options.createPeer();
      channel = peer.createDataChannel(CHANNEL_LABEL, {
        ordered: false,
        maxRetransmits: 0,
      });
    } catch {
      scheduleRetry();
      return;
    }
    channel.binaryType = "arraybuffer";
    const current: Attempt = {
      link: nextLink++,
      peer,
      channel,
      open: false,
      answerSeen: false,
      answered: false,
      pending: [],
      timer: null,
    };
    attempt = current;
    const link = current.link;
    let offered = false;
    const early: RtcSignal[] = [];
    peer.onicecandidate = (event) => {
      const candidate = candidateOf(event.candidate);
      if (attempt !== current || !candidate) return;
      const signal: RtcSignal = { kind: "candidate", link, ...candidate };
      if (offered) send(signal);
      else early.push(signal);
    };
    peer.onconnectionstatechange = () => {
      if (attempt === current && peer.connectionState === "failed") fail();
    };
    channel.onopen = () => {
      if (attempt !== current) return;
      current.open = true;
      if (current.timer !== null) clearTimer(current.timer);
      current.timer = null;
      retryMs = RETRY_FIRST_MS;
      mode = "directLink";
      barrier = lastOverSocket;
      unacked = [];
      repeated = [];
      unheardSince = null;
    };
    channel.onclose = () => {
      if (attempt === current) fail();
    };
    channel.onmessage = (event) => {
      if (attempt !== current) return;
      const message = decodeStageMessage(event.data);
      if (message) heard(message);
    };
    current.timer = setTimer(() => {
      current.timer = null;
      if (attempt === current && !current.open) fail();
    }, OPEN_TIMEOUT_MS);
    peer
      .createOffer()
      .then((description) => peer.setLocalDescription(description))
      .then(() => {
        if (attempt !== current) return;
        const sdp = peer.localDescription?.sdp;
        if (!sdp) {
          fail();
          return;
        }
        send({ kind: "offer", link, sdp });
        offered = true;
        for (const signal of early) send(signal);
      })
      .catch(() => {
        if (attempt === current) fail();
      });
  }

  function heard(message: StageWireMessage) {
    unheardSince = null;
    if (message.kind === "pong") {
      const pong = { t0: message.t0, ts: message.ts, epoch: message.epoch };
      for (const listener of [...pongListeners]) listener(pong);
      return;
    }
    const newest = message.newest;
    unacked = unacked.filter((reading) => reading.captureMs > newest);
    if (mode === "both") {
      // The link carries again. Each reading of the stall went both ways,
      // but the last one over the WebSocket may still be on its way.
      mode = "directLink";
      barrier = lastOverSocket;
    }
    if (barrier !== null && newest >= barrier) barrier = null;
  }

  /** Readings go both ways once the Stage has been silent on the link too long. */
  function checkStall() {
    if (
      mode === "directLink" &&
      unheardSince !== null &&
      options.now() - unheardSince > STALL_MS
    ) {
      mode = "both";
      barrier = null;
      resendUnacked();
    }
  }

  function sendOnLink(data: ArrayBuffer): boolean {
    const channel = attempt?.channel;
    if (!channel || channel.readyState !== "open") return false;
    try {
      channel.send(data);
    } catch {
      fail();
      return false;
    }
    unheardSince ??= options.now();
    return true;
  }

  const unsubscribe = [
    socket.onSignal((signal) => {
      const current = attempt;
      if (!current || signal.link !== current.link) return;
      switch (signal.kind) {
        case "answer":
          if (current.answerSeen) return;
          current.answerSeen = true;
          current.peer
            .setRemoteDescription({ type: "answer", sdp: signal.sdp })
            .then(() => {
              if (attempt !== current) return;
              current.answered = true;
              for (const candidate of current.pending)
                current.peer.addIceCandidate(candidate).catch(() => undefined);
              current.pending = [];
            })
            .catch(() => {
              if (attempt === current) fail();
            });
          return;
        case "candidate": {
          const candidate: LinkCandidate = {
            candidate: signal.candidate,
            sdpMid: signal.sdpMid,
            sdpMLineIndex: signal.sdpMLineIndex,
          };
          if (current.answered)
            current.peer.addIceCandidate(candidate).catch(() => undefined);
          else current.pending.push(candidate);
          return;
        }
        case "close":
          // The Stage cannot take a link now: try again later.
          end(false);
          scheduleRetry();
          return;
        case "offer":
          return;
      }
    }),
    socket.onStageChanged(() => {
      end(false);
      cancelRetry();
      retryMs = RETRY_FIRST_MS;
      offer();
    }),
    socket.onConnection((open) => {
      if (!open) {
        // The link's signalling is gone, and the server tells the Stage
        // this Mic closed: the link closes with it.
        end(false);
        cancelRetry();
        return;
      }
      retryMs = RETRY_FIRST_MS;
      offer();
    }),
  ];

  return {
    start() {
      wanted = true;
      retryMs = RETRY_FIRST_MS;
      offer();
    },
    stop() {
      wanted = false;
      cancelRetry();
      end(true);
      lastOverSocket = null;
    },
    sendReading(reading) {
      checkStall();
      if (mode === "webSocket") {
        sendOverSocket(reading);
        return;
      }
      const data = encodeReadings(
        [...repeated, reading],
        mode === "directLink" ? barrier : null,
      );
      repeated = [...repeated, reading].slice(-REPEATED_READINGS);
      // Bytes still waiting from earlier sends, one reading apart, mean the
      // channel's congestion control holds it back (after a burst of loss):
      // this reading goes over the WebSocket too.
      const held = (attempt?.channel.bufferedAmount ?? 0) > 0;
      if (!sendOnLink(data)) {
        sendOverSocket(reading);
        return;
      }
      if (mode === "both" || held) {
        sendOverSocket(reading);
        return;
      }
      unacked.push(reading);
      if (unacked.length > UNACKED_LIMIT) unacked.shift();
    },
    sendPing(t0) {
      checkStall();
      const onLink = mode !== "webSocket" && sendOnLink(encodePing(t0));
      if (!onLink || mode === "both") socket.send({ type: "clockPing", t0 });
    },
    onPong(listener) {
      pongListeners.add(listener);
      return () => {
        pongListeners.delete(listener);
      };
    },
    path: () => mode,
    dispose() {
      wanted = false;
      cancelRetry();
      end(true);
      for (const stop of unsubscribe) stop();
    },
  };
}
