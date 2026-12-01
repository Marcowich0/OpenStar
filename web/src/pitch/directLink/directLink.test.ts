// Both halves of a Direct link together, on the in-memory WebRTC
// (`testRtc.ts`) and a fake server that relays the steps and readings the
// way `relay.rs` does: the Phone's link, the Stage's links and the reading
// gate, with a test clock.

import { describe, expect, it } from "vitest";

import type { ClientMessage } from "../../generated/ClientMessage";
import type { MicId } from "../../generated/MicId";
import type { PitchReading } from "../../generated/PitchReading";
import type { RtcSignal } from "../../generated/RtcSignal";
import type { ClockPongFields } from "../clock/senderSession";
import {
  createPhoneLink,
  OPEN_TIMEOUT_MS,
  RETRY_FIRST_MS,
  STALL_MS,
} from "./phoneLink";
import { createReadingGate, type ReadingPath } from "./readingGate";
import { createStageLinks } from "./stageLinks";
import { createFakeNetwork, type FakePeer } from "./testRtc";
import { decodePhoneMessage } from "./wire";

const mic: MicId = { kind: "phone", phoneId: "p" };

const at = (captureMs: number): PitchReading => ({
  captureMs,
  pitch: 60,
  clarity: 0.9,
  loudness: -20,
});

/** Lets the peers' promises and queued events run. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

function setUp(options: { stageHasWebRtc?: boolean } = {}) {
  let now = 1000;
  const timers: { at: number; run: () => void }[] = [];
  const setTimer = (run: () => void, ms: number) => {
    const timer = { at: now + ms, run };
    timers.push(timer);
    return timer;
  };
  const clearTimer = (timer: unknown) => {
    const i = timers.indexOf(timer as (typeof timers)[number]);
    if (i >= 0) timers.splice(i, 1);
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers
        .filter((t) => t.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = Math.max(now, due.at);
      due.run();
    }
    now = until;
  };

  const network = createFakeNetwork();
  const received: { captureMs: number; path: ReadingPath }[] = [];
  const gate = createReadingGate({
    now: () => now,
    deliver(_mic, reading, path) {
      received.push({ captureMs: reading.captureMs, path });
    },
    setTimer,
    clearTimer,
  });

  // The fake server: the WebSocket's way, with readings that can be held.
  const server = {
    connected: true,
    isStage: true,
    holdReadings: false,
    heldReadings: [] as PitchReading[],
    sent: [] as ClientMessage[],
    phoneSignals: new Set<(signal: RtcSignal) => void>(),
    stageChanged: new Set<() => void>(),
    connection: new Set<(open: boolean) => void>(),
    pongs: [] as ClockPongFields[],
  };
  const stage = createStageLinks({
    createPeer: options.stageHasWebRtc === false ? null : network.createPeer,
    send(to, signal) {
      if (to.kind === "phone" && server.connected)
        for (const listener of [...server.phoneSignals]) listener(signal);
    },
    isStage: () => server.isStage,
    gate,
    pageClock: { now: () => now, epoch: () => 1.7e12 },
  });
  const link = createPhoneLink({
    createPeer: network.createPeer,
    socket: {
      send(message) {
        if (!server.connected) return false;
        server.sent.push(message);
        if (message.type === "rtcSignal") stage.signal(mic, message.signal);
        if (message.type === "pitchReading") {
          if (server.holdReadings) server.heldReadings.push(message.reading);
          else gate.fromWebSocket(mic, message.reading);
        }
        if (message.type === "clockPing")
          server.pongs.push({ t0: message.t0, ts: now, epoch: 1.7e12 });
        return true;
      },
      connected: () => server.connected,
      onSignal(listener) {
        server.phoneSignals.add(listener);
        return () => server.phoneSignals.delete(listener);
      },
      onStageChanged(listener) {
        server.stageChanged.add(listener);
        return () => server.stageChanged.delete(listener);
      },
      onConnection(listener) {
        server.connection.add(listener);
        return () => server.connection.delete(listener);
      },
    },
    now: () => now,
    setTimer,
    clearTimer,
    random: () => 0,
  });
  const releaseReadings = () => {
    server.holdReadings = false;
    for (const reading of server.heldReadings) gate.fromWebSocket(mic, reading);
    server.heldReadings = [];
  };
  const overSocket = () =>
    server.sent.filter((m) => m.type === "pitchReading").length;
  const offers = () =>
    server.sent.flatMap((m) =>
      m.type === "rtcSignal" && m.signal.kind === "offer"
        ? [m.signal.link]
        : [],
    );
  const times = () => received.map((r) => r.captureMs);
  /** Sends one reading every 10 ms. */
  let next = 0;
  const sing = (count: number) => {
    for (let i = 0; i < count; i++) {
      next += 10;
      link.sendReading(at(next));
      advance(10);
    }
  };
  const phonePeer = () =>
    network.peers.filter((p) => p.channel !== null).at(-1) as FakePeer;
  return {
    network,
    server,
    stage,
    link,
    gate,
    received,
    times,
    advance,
    releaseReadings,
    overSocket,
    offers,
    sing,
    phonePeer,
    sent: () => next,
  };
}

/** Every capture time from 10 to `last`, 10 apart. */
const all = (last: number) =>
  Array.from({ length: last / 10 }, (_, i) => (i + 1) * 10);

describe("a Direct link", () => {
  it("carries readings once it opens, each arriving once and in order", async () => {
    const t = setUp();
    t.sing(3);
    expect(t.link.path()).toBe("webSocket");
    t.link.start();
    await settle();
    expect(t.link.path()).toBe("directLink");
    expect(t.stage.isOpen(mic)).toBe(true);
    t.sing(5);
    expect(t.times()).toEqual(all(80));
    expect(t.received.map((r) => r.path)).toEqual([
      ...Array<string>(3).fill("webSocket"),
      ...Array<string>(5).fill("directLink"),
    ]);
    expect(t.overSocket()).toBe(3);
  });

  it("asks the data channel for unordered delivery with no retransmits", () => {
    const network = createFakeNetwork();
    const channels: { label: string; init: unknown }[] = [];
    const link = createPhoneLink({
      createPeer() {
        const peer = network.createPeer();
        const create = peer.createDataChannel.bind(peer);
        peer.createDataChannel = (label, init) => {
          channels.push({ label, init });
          return create(label, init);
        };
        return peer;
      },
      socket: {
        send: () => true,
        connected: () => true,
        onSignal: () => () => undefined,
        onStageChanged: () => () => undefined,
        onConnection: () => () => undefined,
      },
      now: () => 0,
    });
    link.start();
    expect(channels).toEqual([
      {
        label: "openstar-readings-1",
        init: { ordered: false, maxRetransmits: 0 },
      },
    ]);
    link.dispose();
  });

  it("loses nothing the WebSocket still carries when it opens: the Stage holds the link's readings behind it", async () => {
    const t = setUp();
    t.server.holdReadings = true;
    t.sing(3);
    t.link.start();
    await settle();
    t.sing(3);
    // The link's readings arrived first; the gate holds them.
    expect(t.times()).toEqual([]);
    t.releaseReadings();
    expect(t.times()).toEqual(all(60));
  });

  it("sends unacknowledged readings again over the WebSocket when the link stalls, goes both ways, and returns when acks do", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    t.sing(2);
    t.network.blackHole = true;
    t.sing(Math.ceil(STALL_MS / 10) + 3);
    expect(t.link.path()).toBe("both");
    t.sing(3);
    t.network.blackHole = false;
    t.sing(3);
    expect(t.link.path()).toBe("directLink");
    t.sing(3);
    expect(t.times()).toEqual(all(t.sent()));
  });

  it("falls back to the WebSocket when the link closes, sending again what the Stage had not acknowledged, and offers again", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    t.sing(2);
    // Two more are on their way when the Stage closes the link.
    t.network.hold = true;
    t.sing(2);
    t.stage.micClosed(mic);
    expect(t.link.path()).toBe("webSocket");
    t.network.deliver();
    t.sing(2);
    expect(t.times()).toEqual(all(60));
    // It offers a new link after the first backoff.
    expect(t.offers()).toHaveLength(1);
    t.network.hold = false;
    t.advance(RETRY_FIRST_MS);
    await settle();
    expect(t.offers()).toHaveLength(2);
    expect(t.link.path()).toBe("directLink");
  });

  it("sends a reading over the WebSocket too while the link holds back earlier ones", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    t.sing(2);
    const channel = t.phonePeer().channel;
    if (!channel) throw new Error("no channel");
    channel.bufferedAmount = 200;
    t.sing(2);
    channel.bufferedAmount = 0;
    t.sing(2);
    expect(t.overSocket()).toBe(2);
    expect(t.link.path()).toBe("directLink");
    expect(t.times()).toEqual(all(60));
  });

  it("keeps capture order, repeats nothing and loses little over a lossy, reordering link", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    t.network.hold = true;
    for (let i = 0; i < 300; i++) {
      t.sing(1);
      // A fifth of the messages are lost, the rest arrive in a shuffled order.
      if (i % 3 === 2)
        t.network.deliver((held) =>
          held.filter(() => random() >= 0.2).sort(() => random() - 0.5),
        );
    }
    t.network.hold = false;
    t.network.deliver();
    const times = t.times();
    for (let i = 1; i < times.length; i++)
      expect(times[i]).toBeGreaterThan(times[i - 1] ?? 0);
    // Repeats, and readings sent again after a stall, fill most gaps; a
    // reading overtaken by a newer one is dropped.
    expect(times.length).toBeGreaterThan(0.9 * 300);
  });

  it("sends pings on the link and takes their pongs from it", async () => {
    const t = setUp();
    const pongs: ClockPongFields[] = [];
    t.link.onPong((pong) => pongs.push(pong));
    t.link.start();
    await settle();
    t.link.sendPing(5);
    expect(pongs).toHaveLength(1);
    expect(pongs[0]).toMatchObject({ t0: 5, epoch: 1.7e12 });
    expect(t.server.pongs).toEqual([]);
    const pings = t.phonePeer().channel?.sent.map(decodePhoneMessage);
    expect(pings).toContainEqual({ kind: "ping", t0: 5 });
  });

  it("closes with the WebSocket and offers again once it is back", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    t.server.connected = false;
    for (const listener of t.server.connection) listener(false);
    expect(t.link.path()).toBe("webSocket");
    await settle();
    expect(t.stage.isOpen(mic)).toBe(false);
    // No offer while the WebSocket is down.
    t.advance(60_000);
    expect(t.offers()).toHaveLength(1);
    t.server.connected = true;
    for (const listener of t.server.connection) listener(true);
    await settle();
    expect(t.offers()).toHaveLength(2);
    expect(t.link.path()).toBe("directLink");
  });

  it("ends the link and offers again at once when the Stage changes", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    const [first] = t.offers();
    for (const listener of t.server.stageChanged) listener();
    expect(t.link.path()).toBe("webSocket");
    await settle();
    expect(t.offers()).toEqual([first, (first ?? 0) + 1]);
    expect(t.link.path()).toBe("directLink");
  });

  it("stays on the WebSocket while the Stage cannot take a link, trying again with backoff", async () => {
    const t = setUp({ stageHasWebRtc: false });
    t.link.start();
    await settle();
    expect(t.link.path()).toBe("webSocket");
    expect(t.offers()).toHaveLength(1);
    t.advance(RETRY_FIRST_MS);
    await settle();
    expect(t.offers()).toHaveLength(2);
    t.advance(RETRY_FIRST_MS);
    await settle();
    expect(t.offers()).toHaveLength(2);
    t.advance(RETRY_FIRST_MS);
    await settle();
    expect(t.offers()).toHaveLength(3);
    t.sing(2);
    expect(t.times()).toEqual(all(20));
  });

  it("gives an attempt up when it never opens, and a page that is not the Stage never answers", async () => {
    const t = setUp();
    t.server.isStage = false;
    t.link.start();
    await settle();
    expect(t.link.path()).toBe("webSocket");
    t.advance(OPEN_TIMEOUT_MS);
    expect(t.offers()).toHaveLength(1);
    t.server.isStage = true;
    t.advance(RETRY_FIRST_MS);
    await settle();
    expect(t.offers()).toHaveLength(2);
    expect(t.link.path()).toBe("directLink");
  });

  it("closes when the mic stops, and the Stage forgets it", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    t.link.stop();
    expect(t.link.path()).toBe("webSocket");
    expect(t.stage.isOpen(mic)).toBe(false);
    expect(t.stage.openCount()).toBe(0);
    t.advance(60_000);
    expect(t.offers()).toHaveLength(1);
  });

  it("opens once when a step arrives twice", async () => {
    const t = setUp();
    // Every step the server relays arrives twice.
    for (const listeners of [t.server.phoneSignals]) {
      const original = [...listeners];
      listeners.clear();
      for (const listener of original)
        listeners.add((signal) => {
          listener(signal);
          listener(signal);
        });
    }
    const signal = t.stage.signal.bind(t.stage);
    t.stage.signal = (mic, step) => {
      signal(mic, step);
      signal(mic, step);
    };
    t.link.start();
    await settle();
    expect(t.link.path()).toBe("directLink");
    expect(t.stage.openCount()).toBe(1);
    t.sing(3);
    expect(t.times()).toEqual(all(30));
  });

  it("falls back when ICE fails", async () => {
    const t = setUp();
    t.link.start();
    await settle();
    t.phonePeer().fail();
    expect(t.link.path()).toBe("webSocket");
    t.sing(1);
    expect(t.times()).toEqual([10]);
  });
});
