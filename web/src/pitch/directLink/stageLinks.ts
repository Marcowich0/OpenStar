// The Stage's half of the Phones' Direct links (ADR 0010): it answers each
// Phone's offer, relayed by the server with the Phone's Mic, and reads that
// link's data channel. Readings go to the reading gate exactly as relayed
// ones do (`readingGate.ts`), as that Mic's; a ping is answered at once on
// the link, as a relayed `clockPing` is answered over the WebSocket; and
// while readings arrive the Stage acks the newest capture time it has let
// through, at most every `ACK_EVERY_MS`, which also tells the Phone the
// link still carries.
//
// Only the active Stage takes links: offered one otherwise it stays silent
// (the server tells the Phone the Stage changed), and when it stops being
// the Stage it closes them all. A Mic's
// link closes with its `micClosed`, so no reading arrives by the link after
// the lost-Mic signal that its connection closed; a Phone that is back
// offers a new one.

import type { MicId } from "../../generated/MicId";
import type { RtcSignal } from "../../generated/RtcSignal";
import type { LiveStore } from "../../live/liveStore";
import type { ReadingGate } from "./readingGate";
import { relayedMicKey } from "./readingGate";
import {
  candidateOf,
  type LinkCandidate,
  type LinkChannel,
  type LinkPeer,
} from "./rtc";
import {
  CHANNEL_LABEL,
  decodePhoneMessage,
  encodeAck,
  encodePong,
} from "./wire";

/** How often, at most, the Stage acks a Phone's readings on its link. */
export const ACK_EVERY_MS = 40;

export interface StageLinksOptions {
  /** Makes a peer connection; `null` where there is no WebRTC. */
  createPeer: (() => LinkPeer) | null;
  /** Sends the Stage's step for `mic` (`stageRtcSignal`). */
  send: (mic: MicId, signal: RtcSignal) => void;
  /** Whether this page is the active Stage now. */
  isStage: () => boolean;
  gate: Pick<ReadingGate, "fromDirectLink" | "newest">;
  /** The Stage page's clock, as its pongs report it. */
  pageClock: { now: () => number; epoch: () => number };
}

export interface StageLinks {
  /** A Phone's step, relayed by the server. */
  signal: (mic: MicId, signal: RtcSignal) => void;
  /** The server's `micClosed`: that Mic's link closes. */
  micClosed: (mic: MicId) => void;
  /** Closes every link: this page is no longer the Stage. The Phones are
   * not told; the server tells them the Stage changed. */
  closeAll: () => void;
  /** Whether `mic` has an open Direct link now. */
  isOpen: (mic: MicId) => boolean;
  /** How many Phones have an open Direct link now. */
  openCount: () => number;
}

interface Link {
  mic: MicId;
  link: number;
  peer: LinkPeer;
  channel: LinkChannel | null;
  /** The answer is set: the Phone's candidates can be added. */
  answered: boolean;
  pending: LinkCandidate[];
  lastAckAt: number;
}

export function createStageLinks(options: StageLinksOptions): StageLinks {
  const links = new Map<string, Link>();
  const { pageClock, gate } = options;

  function end(link: Link, tell: boolean) {
    const key = relayedMicKey(link.mic);
    if (links.get(key) !== link) return;
    links.delete(key);
    if (link.channel) {
      link.channel.onmessage = null;
      link.channel.onclose = null;
      try {
        link.channel.close();
      } catch {
        // Already closed.
      }
    }
    link.peer.onicecandidate = null;
    link.peer.ondatachannel = null;
    link.peer.onconnectionstatechange = null;
    link.peer.close();
    if (tell) options.send(link.mic, { kind: "close", link: link.link });
  }

  /** Sends on the link's channel; a channel that is closing ends the link. */
  function sendOn(link: Link, data: ArrayBuffer) {
    try {
      link.channel?.send(data);
    } catch {
      end(link, false);
    }
  }

  function receive(link: Link, data: unknown) {
    const message = decodePhoneMessage(data);
    if (!message || links.get(relayedMicKey(link.mic)) !== link) return;
    if (message.kind === "ping") {
      sendOn(
        link,
        encodePong({
          t0: message.t0,
          ts: pageClock.now(),
          epoch: pageClock.epoch(),
        }),
      );
      return;
    }
    gate.fromDirectLink(link.mic, message.readings, message.barrier);
    const now = pageClock.now();
    if (now - link.lastAckAt < ACK_EVERY_MS) return;
    link.lastAckAt = now;
    sendOn(link, encodeAck(gate.newest(link.mic) ?? Number.NEGATIVE_INFINITY));
  }

  function answer(mic: MicId, offered: number, sdp: string) {
    const key = relayedMicKey(mic);
    const earlier = links.get(key);
    // The same offer twice is answered once.
    if (earlier?.link === offered) return;
    if (earlier) end(earlier, false);
    // Not the Stage (any more): the server would refuse an answer, and the
    // Phone hears `rtcStageChanged` and offers the new Stage.
    if (!options.isStage()) return;
    if (mic.kind !== "phone" || !options.createPeer) {
      options.send(mic, { kind: "close", link: offered });
      return;
    }
    let peer: LinkPeer;
    try {
      peer = options.createPeer();
    } catch {
      options.send(mic, { kind: "close", link: offered });
      return;
    }
    const link: Link = {
      mic,
      link: offered,
      peer,
      channel: null,
      answered: false,
      pending: [],
      lastAckAt: Number.NEGATIVE_INFINITY,
    };
    links.set(key, link);
    const current = () => links.get(key) === link;
    peer.onicecandidate = (event) => {
      const candidate = candidateOf(event.candidate);
      if (current() && candidate)
        options.send(mic, { kind: "candidate", link: offered, ...candidate });
    };
    peer.onconnectionstatechange = () => {
      if (current() && peer.connectionState === "failed") end(link, true);
    };
    peer.ondatachannel = ({ channel }) => {
      if (!current() || link.channel || channel.label !== CHANNEL_LABEL) {
        // Another build's channel, or a second one: the Phone falls back.
        channel.close();
        if (current() && !link.channel) end(link, true);
        return;
      }
      channel.binaryType = "arraybuffer";
      link.channel = channel;
      channel.onmessage = (event) => {
        receive(link, event.data);
      };
      channel.onclose = () => {
        end(link, false);
      };
    };
    peer
      .setRemoteDescription({ type: "offer", sdp })
      .then(() => peer.createAnswer())
      .then((description) => peer.setLocalDescription(description))
      .then(() => {
        if (!current()) return;
        const answerSdp = peer.localDescription?.sdp;
        if (!answerSdp) {
          end(link, true);
          return;
        }
        options.send(mic, { kind: "answer", link: offered, sdp: answerSdp });
        link.answered = true;
        for (const candidate of link.pending)
          peer.addIceCandidate(candidate).catch(() => undefined);
        link.pending = [];
      })
      .catch(() => {
        if (current()) end(link, true);
      });
  }

  return {
    signal(mic, signal) {
      if (signal.kind === "offer") {
        answer(mic, signal.link, signal.sdp);
        return;
      }
      const link = links.get(relayedMicKey(mic));
      if (!link || link.link !== signal.link) return;
      switch (signal.kind) {
        case "candidate": {
          const candidate: LinkCandidate = {
            candidate: signal.candidate,
            sdpMid: signal.sdpMid,
            sdpMLineIndex: signal.sdpMLineIndex,
          };
          if (link.answered)
            link.peer.addIceCandidate(candidate).catch(() => undefined);
          else link.pending.push(candidate);
          return;
        }
        case "close":
          end(link, false);
          return;
        case "answer":
          return;
      }
    },
    micClosed(mic) {
      const link = links.get(relayedMicKey(mic));
      if (link) end(link, false);
    },
    closeAll() {
      // Not the Stage any more: the server would refuse a step, and each
      // Phone hears `rtcStageChanged` from it instead.
      for (const link of [...links.values()]) end(link, false);
    },
    isOpen(mic) {
      return links.get(relayedMicKey(mic))?.channel?.readyState === "open";
    },
    openCount() {
      let open = 0;
      for (const link of links.values())
        if (link.channel?.readyState === "open") open += 1;
      return open;
    },
  };
}

/**
 * The Stage page's links on its live store: they take the Phones' steps and
 * `micClosed`s from it, send the Stage's steps over it, hand readings to its
 * reading gate, and close when this page stops being the Stage. Returns the
 * links; `stop` lets the store go.
 */
export function followStore(
  store: Pick<
    LiveStore,
    | "send"
    | "getSnapshot"
    | "subscribe"
    | "onRtcSignal"
    | "onMicClosed"
    | "readingGate"
  >,
  createPeer: (() => LinkPeer) | null,
  pageClock: StageLinksOptions["pageClock"],
): StageLinks & { stop: () => void } {
  const isStage = () => store.getSnapshot().stage?.isStage === true;
  const links = createStageLinks({
    createPeer,
    send: (mic, signal) => {
      store.send({ type: "stageRtcSignal", mic, signal });
    },
    isStage,
    gate: store.readingGate,
    pageClock,
  });
  let wasStage = isStage();
  const stops = [
    store.onRtcSignal((mic, signal) => {
      links.signal(mic, signal);
    }),
    store.onMicClosed((mic) => {
      links.micClosed(mic);
    }),
    store.subscribe(() => {
      const now = isStage();
      if (wasStage && !now) links.closeAll();
      wasStage = now;
    }),
  ];
  return {
    ...links,
    stop() {
      for (const stop of stops) stop();
      links.closeAll();
    },
  };
}
