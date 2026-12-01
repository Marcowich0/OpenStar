// The judged point (ADR 0009) on its own: a Mic's readings pushed into a
// ring buffer as they would arrive, and the point advanced as the scoring tick
// and the render loop advance it.
//
// Grid: Beat b spans [b / 4, (b + 1) / 4) s (#GAP 0, 250 ms Beats), so every
// Beat boundary is exact in binary.

import { describe, expect, it } from "vitest";

import { PitchBuffer } from "../pitch/pitchBuffer";
import { SCORING } from "./constants";
import {
  JUDGED_POINT,
  JudgedPoint,
  judgedPointCapMs,
  valueBetween,
} from "./judgedPoint";

const grid = { gapSeconds: 0, beatsPerMinute: 240 };
const THRESHOLD = -40;

function judgedPoint(micDelayMs = 0, lastBeat = 40): JudgedPoint {
  return new JudgedPoint({
    grid,
    range: { firstBeat: 0, lastBeat },
    micThresholdDbfs: THRESHOLD,
    micDelayMs,
  });
}

function push(buffer: PitchBuffer, songTime: number, pitch: number | null) {
  buffer.push(
    {
      captureMs: songTime * 1000,
      pitch,
      clarity: pitch === null ? 0.1 : 0.95,
      loudness: pitch === null ? -80 : -20,
    },
    songTime,
  );
}

/**
 * Readings every 10 ms of Song time, each arriving `late(t)` s after it was
 * sung, the point advanced every `frame` s from `from` to `to`; `seen` gets
 * each update's Song time.
 */
function stream(
  j: JudgedPoint,
  buffer: PitchBuffer,
  options: {
    from: number;
    to: number;
    late: (songTime: number) => number;
    pitch?: (songTime: number) => number | null;
    frame?: number;
    seen?: (t: number) => void;
  },
) {
  const frame = options.frame ?? 1 / 60;
  let next = Math.max(0, Math.round(options.from * 100));
  for (let t = options.from; t <= options.to + 1e-9; t += frame) {
    for (; ; next++) {
      const sung = next / 100;
      if (sung + options.late(sung) > t) break;
      push(buffer, sung, options.pitch ? options.pitch(sung) : 60);
    }
    j.advance(t, buffer);
    options.seen?.(t);
  }
}

describe("the display delay", () => {
  it("covers the most lateness seen, plus the margin, at once", () => {
    const j = judgedPoint();
    const buffer = new PitchBuffer(2000);
    stream(j, buffer, { from: 0, to: 2, late: () => 0.1 });
    // 100 ms late, 10 ms apart: up to 110 ms as a frame finds it.
    expect(j.delay).toBeGreaterThanOrEqual(0.1 + JUDGED_POINT.marginSeconds);
    expect(j.delay).toBeLessThanOrEqual(0.11 + JUDGED_POINT.marginSeconds);
    // A stretch 80 ms later raises it in the same frame.
    stream(j, buffer, { from: 2 + 1 / 60, to: 2.5, late: () => 0.18 });
    expect(j.delay).toBeGreaterThanOrEqual(0.18 + JUDGED_POINT.marginSeconds);
  });

  it("falls back no faster than 20 ms a second once the late stretch leaves its 2 s window", () => {
    const j = judgedPoint();
    const buffer = new PitchBuffer(4000);
    const last: [number, number][] = [];
    // 130 ms late for 3 s, then 100 ms late.
    stream(j, buffer, {
      from: 0,
      to: 8,
      late: (t) => (t < 3 ? 0.13 : 0.1),
      seen: (t) => {
        const delay = j.delay;
        // Within the window after the late stretch, it holds.
        if (t > 3.2 && t < 4.9) expect(delay).toBeGreaterThan(0.13);
        last.push([t, delay]);
      },
    });
    for (let i = 1; i < last.length; i++) {
      const [t0, d0] = last[i - 1] ?? [0, 0];
      const [t1, d1] = last[i] ?? [0, 0];
      // Never faster than the catch-up allows for an excess under 40 ms.
      expect(d0 - d1).toBeLessThanOrEqual(
        JUDGED_POINT.decayPerSecond * (t1 - t0) + 1e-9,
      );
    }
    // By 8 s it is back down to the new lateness.
    expect(j.delay).toBeLessThan(0.1 + 0.011 + JUDGED_POINT.marginSeconds);
  });

  it("catches up faster after a long stall, by half its excess a second", () => {
    const j = judgedPoint();
    const buffer = new PitchBuffer(4000);
    // Steady at 100 ms, a 350 ms stall around 2 s, steady again.
    stream(j, buffer, {
      from: 0,
      to: 3,
      late: (t) => (t >= 1.9 && t < 2 ? 0.1 + (2 - t) * 3.5 : 0.1),
    });
    const high = j.delay;
    expect(high).toBeGreaterThan(0.3);
    stream(j, buffer, { from: 3 + 1 / 60, to: 7, late: () => 0.1 });
    // 2 s after the stall left the window, well over 20 ms a second.
    expect(high - j.delay).toBeGreaterThan(0.1);
  });
});

describe("the judged point", () => {
  it("moves at Song speed, the display delay behind, and never past the newest reading", () => {
    const j = judgedPoint();
    const buffer = new PitchBuffer(2000);
    stream(j, buffer, {
      from: 0,
      to: 3,
      late: () => 0.1,
      seen: (t) => {
        // Before the first reading arrives, only the cap moves it.
        if (t <= 0.5) return;
        expect(j.at).toBeLessThanOrEqual(buffer.newestSongTime() ?? NaN);
        expect(j.at).toBeCloseTo(t - j.delay, 9);
      },
    });
  });

  it("holds while readings stall, and never moves back", () => {
    const j = judgedPoint();
    const buffer = new PitchBuffer(2000);
    stream(j, buffer, { from: 0, to: 1, late: () => 0.1 });
    const at = j.at;
    // Nothing arrives for 200 ms: the display delay rises with the stall,
    // and the point stays by the newest reading, the margin behind it.
    j.advance(1.1, buffer);
    j.advance(1.2, buffer);
    const newest = buffer.newestSongTime() ?? NaN;
    expect(j.at).toBeCloseTo(newest - JUDGED_POINT.marginSeconds, 9);
    expect(j.at).toBeGreaterThanOrEqual(at);
    // An earlier Song time (a clock correction) does not move it back.
    const held = j.at;
    j.advance(1.15, buffer);
    expect(j.at).toBe(held);
  });

  it("trails Song time by at most the Mic delay plus SCORING.maxTripMs", () => {
    expect(judgedPointCapMs(100)).toBe(100 + SCORING.maxTripMs);
    expect(judgedPointCapMs(-20)).toBe(SCORING.maxTripMs);
    const j = judgedPoint(100);
    const buffer = new PitchBuffer(100);
    push(buffer, 0.2, 60);
    j.advance(0.3, buffer);
    // Nothing more ever arrives: the point moves on 0.5 s behind.
    j.advance(2, buffer);
    expect(j.at).toBeCloseTo(1.5, 9);
    expect(j.delay).toBeLessThanOrEqual(0.5);
  });

  it("measures afresh after a jump in Song time (a skip)", () => {
    const j = judgedPoint();
    const buffer = new PitchBuffer(4000);
    stream(j, buffer, { from: 0, to: 2, late: () => 0.1 });
    // Skip to 10 s: the readings before the skip say nothing of after it.
    j.advance(10, buffer);
    expect(j.at).toBeCloseTo(10 - 0.4, 9);
    stream(j, buffer, { from: 10 + 1 / 60, to: 11, late: () => 0.05 });
    expect(j.delay).toBeLessThan(0.07 + JUDGED_POINT.marginSeconds);
    expect(j.at).toBeGreaterThan(11 - 0.08);
  });
});

describe("what the mic lag readout reads", () => {
  it("keeps the Mic delay, the last update's Song time and the lateness it measured", () => {
    const j = judgedPoint(120);
    expect(j.micDelayMs).toBe(120);
    expect(j.updatedAt).toBeNull();
    expect(j.lateness).toBeNull();
    const buffer = new PitchBuffer(100);
    // No reading yet: nothing measured.
    j.advance(0.1, buffer);
    expect(j.updatedAt).toBe(0.1);
    expect(j.lateness).toBeNull();
    push(buffer, 0.05, 60);
    j.advance(0.2, buffer);
    expect(j.lateness).toBeCloseTo(0.15, 9);
    // Never more than the cap, as the display delay sees it.
    for (let t = 0.3; t <= 2; t += 0.1) j.advance(t, buffer);
    expect(j.lateness).toBeCloseTo(j.capSeconds, 9);
    // A skip: the readings from before it are not measured.
    j.advance(10, buffer);
    expect(j.lateness).toBeNull();
    j.reset();
    expect(j.updatedAt).toBeNull();
    expect(j.lateness).toBeNull();
  });
});

describe("committed Beats", () => {
  it("commits each Beat once the point passes its end, with its readings' Beat value", () => {
    const j = judgedPoint(0, 3);
    const buffer = new PitchBuffer(1000);
    // Beat 0 in tune, Beat 1 silent, Beat 2 at 64 (C4 = 60).
    stream(j, buffer, {
      from: 0,
      to: 0.74,
      late: () => 0.05,
      pitch: (t) => (t < 0.25 ? 60 : t < 0.5 ? null : 64),
    });
    expect(j.next).toBe(2);
    expect(j.valueOf(0)).toEqual({ kind: "pitch", pitch: 60 });
    expect(j.valueOf(1)).toEqual({ kind: "noVoice" });
    expect(j.valueOf(2)).toBeUndefined();
    // A reading that arrives after its Beat was committed changes nothing.
    push(buffer, 0.1, 72);
    j.advance(0.76, buffer);
    expect(j.valueOf(0)).toEqual({ kind: "pitch", pitch: 60 });
  });

  it("commits a Beat the lost-Mic rule marked as no voice, and forgets everything on reset", () => {
    const j = judgedPoint(0, 3);
    const buffer = new PitchBuffer(1000);
    j.markLost(1, 1);
    stream(j, buffer, { from: 0, to: 1.2, late: () => 0.05 });
    expect(j.values).toEqual([
      { kind: "pitch", pitch: 60 },
      { kind: "noVoice" },
      { kind: "pitch", pitch: 60 },
      { kind: "pitch", pitch: 60 },
    ]);
    j.reset();
    expect([j.at, j.delay, j.next, j.values]).toEqual([-Infinity, 0, 0, []]);
    buffer.clear();
    stream(j, buffer, { from: 0, to: 0.4, late: () => 0.05 });
    expect(j.valueOf(0)).toEqual({ kind: "pitch", pitch: 60 });
  });

  it("reads a span's value with the scorer's beatValue, null with no readings", () => {
    const buffer = new PitchBuffer(10);
    expect(valueBetween(buffer, 0, 1, THRESHOLD)).toBeNull();
    push(buffer, 0.1, 61);
    push(buffer, 0.2, null);
    push(buffer, 0.3, 62);
    expect(valueBetween(buffer, 0, 0.25, THRESHOLD)).toEqual({
      kind: "pitch",
      pitch: 61,
    });
    expect(valueBetween(buffer, 0.25, 1, THRESHOLD)).toEqual({
      kind: "pitch",
      pitch: 62,
    });
  });
});
