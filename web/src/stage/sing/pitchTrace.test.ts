import { describe, expect, it, vi } from "vitest";

import { THEMES } from "../../theme/themes";
import type { Difficulty } from "../../generated/Difficulty";
import * as scorer from "../../scoring/scorer";
import { readingHits } from "../../scoring/scorer";
import { SCORING } from "../../scoring/constants";
import { isPaletteKey, TOKEN_NAMES } from "../../theme/tokens";

import type { Note } from "../../generated/Note";
import type { NoteKind } from "../../generated/NoteKind";
import { PitchBuffer } from "../../pitch/pitchBuffer";
import {
  frame,
  singVoices,
  type DrawEntry,
  type LaneTrace,
  type PitchLineEntry,
  type SingState,
  type TracePoint,
} from "./frame";
import { laneLayout } from "./laneLayout";
import { TRACE_BRIDGE_SECONDS, TRACE_HOLD_SECONDS } from "./pitchTrace";

// Beat b starts at Song time 1 + b / 2 (Beat 0 at 1 s, half a second a Beat).
const grid = { gapSeconds: 1, beatsPerMinute: 120 };
/**
 * 88 px per second, 44 px per Beat on this grid: the lane shows 3.2 s behind
 * its playhead, so every test reading stays in view.
 */
const oneLane = laneLayout(1).map((lane) => ({ ...lane, pixelsPerSecond: 88 }));
const THRESHOLD = -40;

function note(
  kind: NoteKind,
  start: number,
  length: number,
  pitch: number,
): Note {
  return { kind, start, length, pitch, text: "la ", line: 1 };
}

/** Beats 4–7 (3 s to 5 s) Normal at C4; Beats 10–11 (6 s to 7 s) Normal at E4. */
const notes = [note("normal", 4, 4, 0), note("normal", 10, 2, 4)];

interface Reading {
  songTime: number;
  /** Fractional MIDI note number (C4 = 60), or `null`. */
  pitch: number | null;
  clarity?: number;
  loudness?: number;
}

function buffer(readings: readonly Reading[], capacity = 2000): PitchBuffer {
  const b = new PitchBuffer(capacity);
  for (const r of readings) push(b, r);
  return b;
}

function push(b: PitchBuffer, r: Reading) {
  b.push(
    {
      captureMs: r.songTime * 1000,
      pitch: r.pitch,
      clarity: r.clarity ?? 0.95,
      loudness: r.loudness ?? -20,
    },
    r.songTime,
  );
}

/** Voiced readings every 10 ms from `from` up to `to` (inclusive), at `pitch`. */
function sung(from: number, to: number, pitch: number): Reading[] {
  const out: Reading[] = [];
  for (let ms = Math.round(from * 1000); ms <= Math.round(to * 1000); ms += 10)
    out.push({ songTime: ms / 1000, pitch });
  return out;
}

function trace(
  readings: PitchBuffer,
  overrides: Partial<LaneTrace> = {},
): LaneTrace {
  return {
    readings,
    micThresholdDbfs: THRESHOLD,
    difficulty: "medium",
    lostAt: null,
    ...overrides,
  };
}

function state(laneTrace: LaneTrace, voiceNotes: Note[] = notes): SingState {
  return {
    grid,
    voices: singVoices({
      voices: [{ lines: [{ notes: voiceNotes, end: null }] }],
    }),
    lanes: [{ colour: "cherry", voice: 0, trace: laneTrace }],
  };
}

function lines(list: readonly DrawEntry[]): PitchLineEntry[] {
  return list.filter((e): e is PitchLineEntry => e.type === "pitchLine");
}

function points(list: readonly DrawEntry[]): TracePoint[] {
  return lines(list).flatMap((l) => l.points);
}

function last<T>(items: readonly T[]): T {
  const item = items[items.length - 1];
  if (item === undefined) throw new Error("empty");
  return item;
}

/** Unvoiced readings (clarity 0.3, under the voiced floor) every 10 ms from `from` to `to`. */
function unvoiced(from: number, to: number): Reading[] {
  return sung(from, to, 60).map((r) => ({ ...r, clarity: 0.3 }));
}

/** The pill of the Note starting at Beat `start`. */
function pillAt(list: readonly DrawEntry[], start: number) {
  const pill = list.find((e) => e.type === "pill" && e.note.start === start);
  if (pill?.type !== "pill") throw new Error("no pill");
  return pill;
}

/** x of Song time `t` with the playhead at `playhead`: 88 px a second. */
function xAt(t: number, playhead: number): number {
  return 600 + (t - playhead) * 88;
}

describe("the pitch trace held to the playhead", () => {
  it("reaches the playhead flat on the Note it hits, with the head ball there", () => {
    // Sung at C4 + 20 cents from 3.0 s to 3.5 s; the playhead is at 3.7 s.
    const list = frame(state(trace(buffer(sung(3, 3.5, 60.2)))), 3.7, oneLane);
    const bars = lines(list);
    expect(bars).toHaveLength(1);
    const pts = points(list);
    // One bar: where it began, the newest reading, and the held end.
    expect(pts.map((p) => [p.songTime, p.guessed])).toEqual([
      [3, false],
      [3.5, false],
      [3.7, true],
    ]);
    expect(last(pts).x).toBe(600);
    // Dead straight on the Note's own pitch, not 20 cents off it.
    const pill = pillAt(list, 4);
    for (const p of pts) {
      expect(p.pitch).toBe(0);
      expect(p.hit).toBe(true);
      expect(p.y).toBeCloseTo(pill.y + pill.height / 2, 9);
    }
    // The bar begins half its width in, so its round end starts at 3.0 s.
    expect(pts[0]?.x).toBeCloseTo(
      xAt(3, 3.7) + (bars[0]?.hit.width ?? 0) / 2,
      9,
    );

    const balls = list.filter((e) => e.type === "headBall");
    expect(balls).toEqual([
      expect.objectContaining({ lane: 0, x: 600, y: last(pts).y, pitch: 0 }),
    ]);
  });

  it("draws a wavering held Note dead straight", () => {
    // ±40 cents of vibrato at 5 Hz around C4, with detector jitter.
    const wavering = sung(3, 3.8, 60).map((r, i) => ({
      ...r,
      pitch:
        60 + 0.4 * Math.sin(r.songTime * 2 * Math.PI * 5) + ((i * 7) % 5) / 100,
    }));
    const list = frame(state(trace(buffer(wavering))), 3.8, oneLane);
    expect(lines(list)).toHaveLength(1);
    expect(new Set(points(list).map((p) => p.y)).size).toBe(1);
  });

  it("ignores a single reading's spike", () => {
    const spiked = sung(3, 3.6, 60).map((r) =>
      r.songTime === 3.3 ? { ...r, pitch: 67 } : r,
    );
    const list = frame(state(trace(buffer(spiked))), 3.6, oneLane);
    expect(lines(list)).toHaveLength(1);
    expect(points(list).every((p) => p.pitch === 0 && p.hit)).toBe(true);
  });

  it("draws a miss on the nearest whole semitone", () => {
    // 240 cents above C4 at Medium: a miss, drawn on D4 (2).
    const pts = points(
      frame(state(trace(buffer(sung(3, 3.5, 62.4)))), 3.5, oneLane),
    );
    for (const p of pts) expect(p).toMatchObject({ pitch: 2, hit: false });
  });
});

describe("moving to a new level", () => {
  it("moves once the new level has held, drawn where it began", () => {
    // C4 until 3.5 s, then E4 (a miss on the C4 Note) from 3.51 s.
    const readings = buffer([...sung(3, 3.5, 60), ...sung(3.51, 3.8, 64)]);
    const bars = lines(frame(state(trace(readings)), 3.8, oneLane));
    expect(bars).toHaveLength(2);
    const [first, second] = bars.map((b) => b.points);
    // The median turns at the fourth E4 reading (3.54 s): the move is drawn there.
    expect(last(first ?? [])).toMatchObject({
      songTime: 3.54,
      pitch: 0,
      hit: true,
    });
    expect(second?.[0]).toMatchObject({ songTime: 3.54, pitch: 4, hit: false });
  });

  it("holds the old level until the new one has lasted 60 ms, or 30 ms onto a hit", () => {
    const readings = buffer([...sung(3, 3.5, 60), ...sung(3.51, 3.59, 64)]);
    // The E4 median began at 3.54 s: at 3.59 s it has held 50 ms, not yet 60.
    const waiting = lines(frame(state(trace(readings)), 3.59, oneLane));
    expect(waiting).toHaveLength(1);
    expect(points(waiting).every((p) => p.pitch === 0)).toBe(true);
    push(readings, { songTime: 3.6, pitch: 64 });
    expect(lines(frame(state(trace(readings)), 3.6, oneLane))).toHaveLength(2);

    // Back onto the Note: 30 ms is enough.
    const back = buffer([...sung(3, 3.3, 64), ...sung(3.31, 3.37, 60)]);
    const moved = lines(frame(state(trace(back)), 3.37, oneLane));
    expect(moved).toHaveLength(2);
    expect(moved[1]?.points[0]).toMatchObject({
      songTime: 3.34,
      pitch: 0,
      hit: true,
    });
  });
});

describe("readings replacing the guess", () => {
  it("draws later readings in place of the guessed part they cover, in the next frame", () => {
    const readings = buffer(sung(3, 3.5, 60));
    const s = state(trace(readings));
    const before = points(frame(s, 3.7, oneLane));
    expect(last(before)).toMatchObject({
      songTime: 3.7,
      guessed: true,
      pitch: 0,
    });
    // Delayed readings arrive: the Player went up to E4 at 3.51 s.
    for (const r of sung(3.51, 3.65, 64)) push(readings, r);
    const bars = lines(frame(s, 3.7, oneLane));
    expect(bars).toHaveLength(2);
    const held = bars[1]?.points ?? [];
    expect(held[0]).toMatchObject({ songTime: 3.54, pitch: 4, guessed: false });
    expect(held.at(-2)).toMatchObject({ songTime: 3.65, guessed: false });
    expect(last(held)).toMatchObject({
      songTime: 3.7,
      pitch: 4,
      guessed: true,
    });
  });
});

describe("short dropouts and when the line ends", () => {
  it("holds its level through unvoiced readings for up to 100 ms", () => {
    const readings = buffer([
      ...sung(3, 3.2, 60),
      ...unvoiced(3.21, 3.3),
      ...sung(3.31, 3.5, 60),
    ]);
    const list = frame(state(trace(readings)), 3.5, oneLane);
    expect(lines(list)).toHaveLength(1);
    expect(list.some((e) => e.type === "headBall")).toBe(true);
  });

  it("keeps the head ball through a dropout still short enough to hold", () => {
    const readings = buffer([...sung(3, 3.5, 60), ...unvoiced(3.51, 3.56)]);
    const list = frame(state(trace(readings)), 3.6, oneLane);
    expect(last(points(list))).toMatchObject({ songTime: 3.6, guessed: true });
    expect(list.some((e) => e.type === "headBall")).toBe(true);
  });

  it("ends the line where the voice stopped after a longer unvoiced stretch, and starts a new bar after it", () => {
    const readings = buffer([
      ...sung(3, 3.2, 60),
      ...unvoiced(3.21, 3.4),
      ...sung(3.41, 3.6, 60),
    ]);
    const bars = lines(frame(state(trace(readings)), 3.6, oneLane));
    expect(bars).toHaveLength(2);
    expect(last(bars[0]?.points ?? []).songTime).toBe(3.2);
    expect(bars[1]?.points[0]?.songTime).toBe(3.41);
  });

  it.each([
    ["below the Mic threshold", { loudness: THRESHOLD - 1 }],
    [
      "under the voiced clarity floor",
      { clarity: SCORING.voicedMinClarity - 0.01 },
    ],
    ["without a pitch", { pitch: null }],
  ])(
    "guesses nothing after 100 ms of readings %s, and shows no head ball",
    (_, r) => {
      const readings = buffer([
        ...sung(3, 3.5, 60),
        ...sung(3.51, 3.65, 60).map((q) => ({ ...q, ...r })),
      ]);
      const list = frame(state(trace(readings)), 3.7, oneLane);
      const pts = points(list);
      expect(pts.some((p) => p.guessed)).toBe(false);
      expect(last(pts).songTime).toBe(3.5);
      expect(list.some((e) => e.type === "headBall")).toBe(false);
    },
  );

  it("uses exactly the scorer's voiced rule: the clarity floor at the threshold is voiced", () => {
    const readings = buffer([
      ...sung(3, 3.5, 60),
      ...sung(3.51, 3.65, 60).map((q) => ({
        ...q,
        clarity: SCORING.voicedMinClarity,
        loudness: THRESHOLD,
      })),
    ]);
    const pts = points(frame(state(trace(readings)), 3.7, oneLane));
    expect(last(pts)).toMatchObject({ songTime: 3.7, guessed: true });
  });

  it("stops the guess once the playhead is 600 ms past the newest reading", () => {
    const readings = buffer(sung(3, 3.5, 60));
    const s = state(trace(readings));
    const held = frame(s, 4.09, oneLane);
    expect(last(points(held))).toMatchObject({ songTime: 4.09, guessed: true });
    expect(held.some((e) => e.type === "headBall")).toBe(true);

    const ended = frame(s, 4.1, oneLane);
    expect(last(points(ended))).toMatchObject({
      songTime: 3.5,
      guessed: false,
    });
    expect(ended.some((e) => e.type === "headBall")).toBe(false);
  });

  it("keeps its numbers in named constants", () => {
    expect(TRACE_HOLD_SECONDS).toBe(0.6);
    expect(TRACE_BRIDGE_SECONDS).toBe(0.1);
  });
});

describe("readings ahead of the playhead", () => {
  it("does not draw a reading whose Song time is still ahead", () => {
    // Drawing runs behind the clock (A/V offset), so readings can be ahead.
    const readings = buffer(sung(3, 3.5, 60));
    const list = frame(state(trace(readings)), 3.3, oneLane);
    const pts = points(list);
    expect(pts.every((p) => p.songTime <= 3.3)).toBe(true);
    expect(last(pts)).toMatchObject({ songTime: 3.3, x: 600, guessed: false });
  });
});

describe("octaves", () => {
  it("draws a hit an octave or two away on the Note itself", () => {
    for (const pitch of [72.3, 35.9]) {
      const pts = points(
        frame(state(trace(buffer(sung(3, 3.2, pitch)))), 3.2, oneLane),
      );
      for (const p of pts) expect(p).toMatchObject({ pitch: 0, hit: true });
    }
    // A miss an octave up is drawn in the Note's octave.
    const miss = points(
      frame(state(trace(buffer(sung(3, 3.2, 74.4)))), 3.2, oneLane),
    );
    for (const p of miss) expect(p).toMatchObject({ pitch: 2, hit: false });
  });

  it("keeps the octave across a Note boundary instead of jumping an octave", () => {
    // C4 on Beats 4–7, G4 on Beats 8–11: still on C4 into the G4 Note, which
    // is 7 semitones off, nearer the C an octave up. The line stays on C4.
    const boundary = [note("normal", 4, 4, 0), note("normal", 8, 4, 7)];
    const list = frame(
      state(trace(buffer(sung(4.5, 5.4, 60))), boundary),
      5.4,
      oneLane,
    );
    const pts = points(list);
    expect(pts.every((p) => p.pitch === 0)).toBe(true);
    // A hit on the C4 Note, then a miss once the G4 Note is under it.
    expect(lines(list).map((b) => b.points[0]?.hit)).toEqual([true, false]);
  });

  it("keeps the octave through a gap between Notes", () => {
    // Beats 8–9 (5 s to 6 s) have no Note: Beat 8 folds to C4, Beat 9 to E4.
    // A4 (9) is drawn at −3, near C4, and stays there rather than jumping up.
    const pts = points(
      frame(state(trace(buffer(sung(5, 5.9, 69)))), 5.9, oneLane),
    );
    expect(pts.length).toBeGreaterThan(0);
    for (const p of pts) expect(p.pitch).toBe(-3);
  });

  it("folds a new line to the nearest Note in time: the first before the Notes, the last after", () => {
    const early = points(
      frame(state(trace(buffer(sung(1, 1.2, 69)))), 1.2, oneLane),
    );
    for (const p of early) expect(p.pitch).toBe(-3);
    const late = points(
      frame(state(trace(buffer(sung(9, 9.2, 69)))), 9.2, oneLane),
    );
    for (const p of late) expect(p.pitch).toBe(9);
  });
});

describe("hit colouring", () => {
  // Beats 4–7 Normal at C4, Beats 8–9 Rap, Beats 10–11 nothing, Beats 12–13 Freestyle.
  const mixed = [
    note("normal", 4, 4, 0),
    note("rap", 8, 2, 0),
    note("freestyle", 12, 2, 0),
  ];

  it.each([
    ["easy", 62.4, true],
    ["easy", 62.6, false],
    ["medium", 61.5, true],
    ["medium", 61.6, false],
    ["hard", 60.5, true],
    ["hard", 60.6, false],
  ] as [Difficulty, number, boolean][])(
    "at %s, a held %f is a hit exactly when the scorer's test passes",
    (difficulty, pitch, hit) => {
      const pts = points(
        frame(
          state(trace(buffer(sung(3, 3.3, pitch)), { difficulty }), mixed),
          3.3,
          oneLane,
        ),
      );
      expect(
        readingHits(
          { pitch, clarity: 0.95, loudness: -20 },
          THRESHOLD,
          note("normal", 4, 4, 0),
          difficulty,
        ),
      ).toBe(hit);
      for (const p of pts) expect(p.hit).toBe(hit);
    },
  );

  it("hits a Rap Note with any voice, on the Note; never a Freestyle Note", () => {
    const rap = points(
      frame(state(trace(buffer(sung(5.1, 5.4, 67))), mixed), 5.4, oneLane),
    );
    for (const p of rap) expect(p).toMatchObject({ pitch: 0, hit: true });
    const free = points(
      frame(state(trace(buffer(sung(7.1, 7.4, 60))), mixed), 7.4, oneLane),
    );
    for (const p of free) expect(p.hit).toBe(false);
  });

  it("calls the scorer's exported test, never its own", () => {
    const spy = vi.spyOn(scorer, "readingHits");
    frame(state(trace(buffer(sung(3, 3.2, 60)))), 3.2, oneLane);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps the held level's colour in the guessed part, even past its Note", () => {
    // Held 100 cents sharp of C4: a hit at Easy and Medium, a miss at Hard.
    for (const [difficulty, hit] of [
      ["easy", true],
      ["medium", true],
      ["hard", false],
    ] as const) {
      const guessed = points(
        frame(
          state(trace(buffer(sung(3, 3.2, 61)), { difficulty })),
          3.7,
          oneLane,
        ),
      ).filter((p) => p.guessed);
      expect(guessed.length).toBeGreaterThan(0);
      for (const p of guessed) expect(p.hit).toBe(hit);
    }
    // Held across into a Beat with no Note under it: the guess does not
    // re-judge, so it cannot flicker before the real readings arrive, and the
    // hit bar stops at its Note's end (5 s) while the head ball goes on.
    const list = frame(state(trace(buffer(sung(4.7, 4.8, 60)))), 5.2, oneLane);
    const across = points(list).filter((p) => p.guessed);
    expect(across.map((p) => [p.songTime, p.hit])).toEqual([[5, true]]);
    expect(list.find((e) => e.type === "headBall")).toMatchObject({ x: 600 });
  });
});

describe("one bar per Note", () => {
  // Three 1-Beat Notes at C4 with a Beat's gap between them, as for three
  // words on one pitch: Beats 4, 6 and 8 (3–3.5 s, 4–4.5 s, 5–5.5 s).
  const words = [
    note("normal", 4, 1, 0),
    note("normal", 6, 1, 0),
    note("normal", 8, 1, 0),
  ];

  it("fills same-pitch Notes in as separate bars, each inside its own Note", () => {
    const list = frame(
      state(trace(buffer(sung(3, 5.6, 60))), words),
      5.6,
      oneLane,
    );
    const bars = lines(list).filter((b) => b.points[0]?.hit);
    expect(bars).toHaveLength(3);
    const spans = bars.map((b) => [
      b.points[0]?.songTime,
      last(b.points).songTime,
    ]);
    expect(spans).toEqual([
      [3, 3.5],
      [expect.closeTo(4, 2), 4.5],
      [expect.closeTo(5, 2), 5.5],
    ]);
    // Nothing is drawn in the gaps while the voice still holds the pitch.
    expect(lines(list).filter((b) => !b.points[0]?.hit)).toHaveLength(0);
  });

  it("keeps the head ball on the level through the gap between them", () => {
    const list = frame(
      state(trace(buffer(sung(3, 3.75, 60))), words),
      3.75,
      oneLane,
    );
    expect(list.find((e) => e.type === "headBall")).toMatchObject({
      x: 600,
      pitch: 0,
    });
    // The hit bar stops at the first Note's end.
    expect(last(points(list)).songTime).toBe(3.5);
  });

  it("splits Notes that touch, on the same pitch, at their boundary", () => {
    const touching = [note("normal", 4, 2, 0), note("normal", 6, 2, 0)];
    const bars = lines(
      frame(state(trace(buffer(sung(3, 4.9, 60))), touching), 4.9, oneLane),
    );
    expect(bars).toHaveLength(2);
    expect(last(bars[0]?.points ?? []).songTime).toBe(4);
    expect(bars[1]?.points[0]?.songTime).toBeGreaterThanOrEqual(4);
    expect(bars[1]?.points[0]?.songTime).toBeLessThan(4.05);
    for (const b of bars) expect(b.points.every((p) => p.hit)).toBe(true);
  });

  it("still draws a miss in a gap when the voice moves off the pitch", () => {
    const list = frame(
      state(
        trace(buffer([...sung(3, 3.5, 60), ...sung(3.51, 3.9, 65)])),
        words,
      ),
      3.9,
      oneLane,
    );
    expect(lines(list).some((b) => b.points.every((p) => !p.hit))).toBe(true);
  });
});

describe("the bars' looks", () => {
  it("fills a hit Note in: the Party colour at the pill's thickness, over an edge in its outline's colour and width", () => {
    const list = frame(state(trace(buffer(sung(3, 3.6, 60)))), 3.6, oneLane);
    const [line] = lines(list);
    const pill = pillAt(list, 4);
    const width = Math.max(10, pill.height);
    expect(line?.hit).toEqual({
      colour: "cherry",
      width,
      edge: "--color-on-bright",
      edgeWidth: width + pill.outlineWidth,
    });
    // Sung from the Note's start: the bar begins exactly where the pill does.
    expect((line?.points[0]?.x ?? 0) - width / 2).toBeCloseTo(pill.x, 9);
    expect(isPaletteKey(line?.hit.colour)).toBe(true);
  });

  it("draws the edge with the pills' thicker outline in High contrast", () => {
    const list = frame(
      state(trace(buffer(sung(3, 3.2, 60)))),
      3.2,
      oneLane,
      THEMES.highContrast.sing,
    );
    const [line] = lines(list);
    const pill = pillAt(list, 4);
    expect((line?.hit.edgeWidth ?? 0) - (line?.hit.width ?? 0)).toBe(
      pill.outlineWidth,
    );
  });

  it("draws misses thin in ink, thinner in lanes under 130 px", () => {
    const [line] = lines(
      frame(state(trace(buffer(sung(3, 3.2, 64)))), 3.2, oneLane),
    );
    expect(line?.miss).toMatchObject({ colour: "--color-ink", alpha: 0.22 });
    expect(line?.miss.width).toBeCloseTo(6.6, 9);
    const narrow = lines(
      frame(
        state(trace(buffer(sung(3, 3.2, 64)))),
        3.2,
        laneLayout(4).slice(0, 1),
      ),
    )[0];
    expect(narrow?.miss.width).toBeCloseTo(4.95, 9);
    const known = new Set<unknown>(TOKEN_NAMES);
    for (const c of [line?.hit.edge, line?.miss.colour])
      expect(known.has(c)).toBe(true);
  });
});

describe("the head ball", () => {
  it("sits at the playhead on the current level while the Player is voiced", () => {
    const list = frame(state(trace(buffer(sung(3, 3.5, 72.5)))), 3.55, oneLane);
    const ball = list.find((e) => e.type === "headBall");
    expect(ball).toMatchObject({
      type: "headBall",
      x: 600,
      radius: 14,
      colour: "cherry",
      rim: "--color-white",
      pitch: 0,
    });
    if (ball?.type !== "headBall") throw new Error("no ball");
    expect(ball.y).toBeCloseTo(last(points(list)).y, 9);
  });

  it("is absent with no readings, after a long unvoiced stretch, and on a lost lane", () => {
    const has = (s: SingState, t: number) =>
      frame(s, t, oneLane).some((e) => e.type === "headBall");
    expect(has(state(trace(buffer([]))), 3.5)).toBe(false);
    expect(
      has(
        state(trace(buffer([...sung(3, 3.4, 60), ...unvoiced(3.41, 3.55)]))),
        3.55,
      ),
    ).toBe(false);
    expect(
      has(state(trace(buffer(sung(3, 3.5, 60)), { lostAt: 3.5 })), 3.55),
    ).toBe(false);
  });

  it("bounces gently: wider and flatter by up to 14 %, keeping its area, moved by Song time", () => {
    const s = state(trace(buffer(sung(3, 3.5, 60))));
    const squash = (t: number) => {
      const ball = frame(s, t, oneLane).find((e) => e.type === "headBall");
      if (ball?.type !== "headBall") throw new Error("no ball");
      return ball.squash;
    };
    const seen = [3.3, 3.35, 3.4, 3.45, 3.5].map(squash);
    for (const { x, y } of seen) {
      expect(x).toBeGreaterThanOrEqual(1);
      expect(x).toBeLessThanOrEqual(1.14);
      expect(x * y).toBeCloseTo(1, 9);
    }
    // It moves: not the same shape at every Song time.
    expect(new Set(seen.map(({ x }) => x.toFixed(4))).size).toBeGreaterThan(1);
    // The same Song time gives the same shape (a frozen frame stays still).
    expect(squash(3.4)).toEqual(squash(3.4));
    // Over a whole bounce it reaches close to 14 % and back to round.
    const xs = Array.from({ length: 200 }, (_, i) => squash(3 + i * 0.0025).x);
    expect(Math.max(...xs)).toBeGreaterThan(1.139);
    expect(Math.min(...xs)).toBeLessThan(1.001);
  });

  it("holds round with Effects calm or off: no screen motion", () => {
    for (const effectsMode of ["calm", "off"] as const) {
      const s = { ...state(trace(buffer(sung(3, 3.5, 60)))), effectsMode };
      for (const t of [3.3, 3.35, 3.4, 3.45, 3.5]) {
        const ball = frame(s, t, oneLane).find((e) => e.type === "headBall");
        expect(ball, `${effectsMode} at ${String(t)}`).toMatchObject({
          squash: { x: 1, y: 1 },
        });
      }
    }
  });

  it("is marked golden only while it hits a golden Note", () => {
    const golden = [note("golden", 4, 4, 0), note("goldenRap", 10, 2, 4)];
    const ball = (s: SingState, t: number) => {
      const found = frame(s, t, oneLane).find((e) => e.type === "headBall");
      if (found?.type !== "headBall") throw new Error("no ball");
      return found.golden;
    };
    // On the golden Note's pitch: golden.
    expect(ball(state(trace(buffer(sung(3, 3.5, 60))), golden), 3.5)).toBe(
      true,
    );
    // Off its pitch: a miss, not golden.
    expect(ball(state(trace(buffer(sung(3, 3.5, 66))), golden), 3.5)).toBe(
      false,
    );
    // A golden Rap Note is hit by any voice.
    expect(ball(state(trace(buffer(sung(6, 6.5, 70))), golden), 6.5)).toBe(
      true,
    );
    // A Normal Note, hit: not golden.
    expect(ball(state(trace(buffer(sung(3, 3.5, 60)))), 3.5)).toBe(false);
    // Between Notes: not golden.
    expect(ball(state(trace(buffer(sung(5.1, 5.4, 60))), golden), 5.4)).toBe(
      false,
    );
  });

  it("is smaller in lanes under 130 px", () => {
    const list = frame(
      state(trace(buffer(sung(3, 3.5, 60)))),
      3.5,
      laneLayout(4).slice(0, 1),
    );
    expect(list.find((e) => e.type === "headBall")).toMatchObject({
      radius: 11,
    });
  });
});

describe("a lane whose Mic is lost", () => {
  const readings = () => buffer(sung(3, 3.5, 60));

  it("is marked lost, draws no pitch line after the loss, and keeps its Notes scrolling", () => {
    const s = state(trace(readings(), { lostAt: 3.4 }));
    const list = frame(s, 3.6, oneLane);
    expect(list.find((e) => e.type === "lane")).toMatchObject({
      lost: { colour: "--color-slate", alpha: 0.55, radius: 40 },
    });
    const pts = points(list);
    expect(pts.length).toBeGreaterThan(0);
    expect(pts.every((p) => p.songTime < 3.4 && !p.guessed)).toBe(true);
    // The Notes still scroll with Song time.
    const pillX = (t: number) =>
      frame(s, t, oneLane).find(
        (e) => e.type === "pill" && e.note.start === 10,
      );
    expect(pillX(3.6)).toMatchObject({ x: 600 + (10 - 5.2) * 44 });
    expect(pillX(4.1)).toMatchObject({ x: 600 + (10 - 6.2) * 44 });
  });

  it("is not lost before the loss reaches the drawing time, or once the Mic is back", () => {
    const lane = (lostAt: number | null) =>
      frame(state(trace(readings(), { lostAt })), 3.6, oneLane).find(
        (e) => e.type === "lane",
      );
    expect(lane(3.7)).toMatchObject({ lost: null });
    expect(lane(null)).toMatchObject({ lost: null });
  });
});

describe("drawing never feeds scoring", () => {
  it("only reads the buffer and never runs the scorer's Beat judgement", () => {
    const readings = buffer(sung(3, 3.5, 60));
    const push = vi.spyOn(readings, "push");
    const clear = vi.spyOn(readings, "clear");
    const judge = vi.spyOn(scorer, "createScorer");
    const sizeBefore = readings.size;
    frame(state(trace(readings)), 3.7, oneLane);
    expect(push).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(judge).not.toHaveBeenCalled();
    expect(readings.size).toBe(sizeBefore);
    // The guess is not in the buffer: its newest reading is still the real one.
    expect(readings.newestSongTime()).toBe(3.5);
    judge.mockRestore();
  });

  it("reads each buffer through one visitor that is the same every frame", () => {
    const readings = buffer(sung(3, 3.5, 60));
    const forEach = vi.spyOn(readings, "forEachFrom");
    const s = state(trace(readings));
    frame(s, 3.6, oneLane);
    frame(s, 3.7, oneLane);
    expect(forEach).toHaveBeenCalledTimes(2);
    expect(forEach.mock.calls[0]?.[1]).toBe(forEach.mock.calls[1]?.[1]);
  });
});
