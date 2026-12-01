import { describe, expect, it } from "vitest";

import type { MicId } from "../../generated/MicId";
import type { PitchReading } from "../../generated/PitchReading";
import {
  BARRIER_WAIT_MS,
  createReadingGate,
  FUTURE_SLACK_MS,
  type ReadingPath,
} from "./readingGate";

const phone: MicId = { kind: "phone", phoneId: "p" };
const other: MicId = { kind: "phone", phoneId: "q" };

const at = (captureMs: number): PitchReading => ({
  captureMs,
  pitch: 60,
  clarity: 0.9,
  loudness: -20,
});

function setUp() {
  let now = 10_000;
  const timers: { at: number; run: () => void }[] = [];
  const passed: { mic: string; captureMs: number; path: ReadingPath }[] = [];
  const gate = createReadingGate({
    now: () => now,
    deliver(mic, reading, path) {
      passed.push({
        mic: mic.kind === "phone" ? mic.phoneId : mic.localMicId,
        captureMs: reading.captureMs,
        path,
      });
    },
    setTimer(run, ms) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return timer;
    },
    clearTimer(timer) {
      timers.splice(timers.indexOf(timer as (typeof timers)[number]), 1);
    },
  });
  const advance = (ms: number) => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.at <= now) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    }
  };
  const times = () => passed.map((p) => p.captureMs);
  return { gate, passed, times, advance };
}

describe("the reading gate", () => {
  it("lets each Mic's readings through in capture order, once", () => {
    const { gate, passed, times } = setUp();
    gate.fromWebSocket(phone, at(10));
    gate.fromWebSocket(phone, at(20));
    // Each Direct link message repeats the two before it.
    gate.fromDirectLink(phone, [at(10), at(20), at(30)], null);
    gate.fromDirectLink(phone, [at(20), at(30), at(40)], null);
    gate.fromWebSocket(other, at(5));
    expect(times()).toEqual([10, 20, 30, 40, 5]);
    expect(passed.map((p) => p.path)).toEqual([
      "webSocket",
      "webSocket",
      "directLink",
      "directLink",
      "webSocket",
    ]);
    expect(gate.newest(phone)).toBe(40);
    expect(gate.newest({ kind: "phone", phoneId: "none" })).toBeNull();
    expect(gate.counts(phone)).toEqual({
      webSocket: 2,
      directLink: 2,
      dropped: 0,
      lastPath: "directLink",
    });
  });

  it("drops a reading overtaken by a newer one, and a duplicate", () => {
    const { gate, times } = setUp();
    gate.fromDirectLink(phone, [at(30)], null);
    gate.fromDirectLink(phone, [at(20)], null);
    gate.fromWebSocket(phone, at(30));
    gate.fromWebSocket(phone, at(40));
    expect(times()).toEqual([30, 40]);
    expect(gate.counts(phone)?.dropped).toBe(2);
  });

  it("fills a lost message's gap from the repeats in the next", () => {
    const { gate, times } = setUp();
    gate.fromDirectLink(phone, [at(10)], null);
    // [10, 20] was lost; [10, 20, 30] brings 20 back.
    gate.fromDirectLink(phone, [at(10), at(20), at(30)], null);
    expect(times()).toEqual([10, 20, 30]);
  });

  it("holds Direct link readings behind their barrier until the WebSocket's arrive", () => {
    const { gate, times } = setUp();
    gate.fromWebSocket(phone, at(10));
    // 20 and 30 left over the WebSocket; the link opened and overtook them.
    gate.fromDirectLink(phone, [at(40)], 30);
    gate.fromDirectLink(phone, [at(40), at(50)], 30);
    expect(times()).toEqual([10]);
    gate.fromWebSocket(phone, at(20));
    expect(times()).toEqual([10, 20]);
    gate.fromWebSocket(phone, at(30));
    expect(times()).toEqual([10, 20, 30, 40, 50]);
    // Past the barrier nothing is held.
    gate.fromDirectLink(phone, [at(60)], 30);
    expect(times()).toEqual([10, 20, 30, 40, 50, 60]);
  });

  it("lets held readings through after the wait when the WebSocket's never come", () => {
    const { gate, times, advance } = setUp();
    gate.fromWebSocket(phone, at(10));
    gate.fromDirectLink(phone, [at(40)], 30);
    advance(BARRIER_WAIT_MS - 1);
    expect(times()).toEqual([10]);
    advance(1);
    expect(times()).toEqual([10, 40]);
    // The late one is overtaken now.
    gate.fromWebSocket(phone, at(30));
    expect(times()).toEqual([10, 40]);
  });

  it("holds nothing when the barrier is already through", () => {
    const { gate, times } = setUp();
    gate.fromWebSocket(phone, at(30));
    gate.fromDirectLink(phone, [at(40)], 30);
    expect(times()).toEqual([30, 40]);
  });

  it("passes a reading stamped for a Stage page that has gone without moving the gate", () => {
    const { gate, times } = setUp();
    // This page's clock reads 10 000; an old page's was far ahead.
    const old = 10_000 + FUTURE_SLACK_MS + 5_000;
    gate.fromWebSocket(phone, at(old));
    gate.fromWebSocket(phone, at(9_990));
    gate.fromWebSocket(phone, at(10_000));
    expect(times()).toEqual([old, 9_990, 10_000]);
    expect(gate.newest(phone)).toBe(10_000);
    // A barrier on that old clock holds nothing.
    gate.fromDirectLink(phone, [at(10_010)], old);
    expect(times()).toEqual([old, 9_990, 10_000, 10_010]);
  });

  it("keeps Mics apart: one Mic's hold delays no other", () => {
    const { gate, times } = setUp();
    gate.fromDirectLink(phone, [at(40)], 30);
    gate.fromWebSocket(other, at(35));
    gate.fromDirectLink(other, [at(45)], null);
    expect(times()).toEqual([35, 45]);
  });
});
