// The pitch trace (ADR 0009): one cell per Beat up to the judged point,
// drawn from the committed values the scorer judges, and the head ball riding
// the judged point. Each test lets every reading arrive first, then moves the
// judged point as the render loop does (`advanceTraces`) and draws: the
// judged point is then 5 ms (the margin) behind the newest reading.

import { describe, expect, it, vi } from "vitest";

import { THEMES } from "../../theme/themes";
import type { Difficulty } from "../../generated/Difficulty";
import { SCORING } from "../../scoring/constants";
import { JudgedPoint } from "../../scoring/judgedPoint";
import * as scorer from "../../scoring/scorer";
import { beatHits } from "../../scoring/scorer";
import { isPaletteKey, TOKEN_NAMES } from "../../theme/tokens";
import type { SingTheme } from "../../theme/themes";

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
import { laneLayout, type LaneLayout } from "./laneLayout";
import { advanceTraces, foldedLevel } from "./pitchTrace";

// Beat b starts at Song time 1 + b / 2 (Beat 0 at 1 s, half a second a Beat).
const grid = { gapSeconds: 1, beatsPerMinute: 120 };
/**
 * 88 px per second, 44 px per Beat on this grid: the lane shows 3.2 s behind
 * its playhead, so every test reading stays in view.
 */
const oneLane = laneLayout(1).map((lane) => ({ ...lane, pixelsPerSecond: 88 }));
const THRESHOLD = -40;
/** The judged point's margin behind the newest reading. */
const MARGIN = 0.005;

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
  for (const r of readings) {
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
  return b;
}

/** Voiced readings every 10 ms from `from` up to `to` (inclusive), at `pitch`. */
function sung(from: number, to: number, pitch: number): Reading[] {
  const out: Reading[] = [];
  for (let ms = Math.round(from * 1000); ms <= Math.round(to * 1000); ms += 10)
    out.push({ songTime: ms / 1000, pitch });
  return out;
}

/** Loud but unvoiced readings (clarity 0.3) every 10 ms from `from` to `to`. */
function unvoiced(from: number, to: number): Reading[] {
  return sung(from, to, 60).map((r) => ({ ...r, clarity: 0.3 }));
}

function trace(
  readings: PitchBuffer,
  overrides: Partial<LaneTrace> = {},
): LaneTrace {
  return {
    readings,
    judged: new JudgedPoint({
      grid,
      range: { firstBeat: 0, lastBeat: 40 },
      micThresholdDbfs: THRESHOLD,
      micDelayMs: 0,
    }),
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

/** Moves the judged points to `t`, as the render loop does, and draws at `t`. */
function drawAt(
  s: SingState,
  t: number,
  layout: LaneLayout = oneLane,
  theme?: SingTheme,
): DrawEntry[] {
  advanceTraces(s.lanes, t);
  return frame(s, t, layout, theme);
}

function lines(list: readonly DrawEntry[]): PitchLineEntry[] {
  return list.filter((e): e is PitchLineEntry => e.type === "pitchLine");
}

function points(list: readonly DrawEntry[]): TracePoint[] {
  return lines(list).flatMap((l) => l.points);
}

/** Each bar's Song time span, level and hit. */
function spans(list: readonly DrawEntry[]) {
  return lines(list).map((l) => ({
    from: l.points[0]?.songTime,
    to: l.points.at(-1)?.songTime,
    pitch: l.points[0]?.pitch,
    hit: l.points[0]?.hit,
  }));
}

function ballOf(list: readonly DrawEntry[]) {
  const ball = list.find((e) => e.type === "headBall");
  return ball?.type === "headBall" ? ball : undefined;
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

describe("the pitch line up to the judged point", () => {
  it("fills the Note it hits up to the judged point, where the head ball rides", () => {
    // Sung at C4 + 20 cents from 3.0 s to 3.5 s; the playhead is at 3.7 s.
    const list = drawAt(state(trace(buffer(sung(3, 3.5, 60.2)))), 3.7);
    const j = 3.5 - MARGIN;
    expect(spans(list)).toEqual([{ from: 3, to: j, pitch: 0, hit: true }]);
    const [bar] = lines(list);
    // Set in by half its width where it began; open under the ball.
    expect(bar?.points[0]?.x).toBeCloseTo(
      xAt(3, 3.7) + (bar?.hit.width ?? 0) / 2,
      9,
    );
    expect(bar?.points[1]?.x).toBeCloseTo(xAt(j, 3.7), 9);
    expect(ballOf(list)).toMatchObject({ pitch: 0, x: xAt(j, 3.7) });
    expect(ballOf(list)?.y).toBeCloseTo(bar?.points[0]?.y ?? NaN, 9);
  });

  it("never draws past the drawn playhead", () => {
    // Every reading has arrived, some ahead of the playhead at 3.3 s: the
    // judged point is the margin behind the playhead.
    const list = drawAt(state(trace(buffer(sung(3, 3.5, 60)))), 3.3);
    for (const p of points(list)) expect(p.x).toBeLessThanOrEqual(600);
    expect(ballOf(list)?.x).toBeCloseTo(600 - MARGIN * 88, 9);
  });

  it("draws nothing before the judged point has moved", () => {
    const s = state(trace(buffer(sung(3, 3.5, 60))));
    const list = frame(s, 3.7, oneLane);
    expect(lines(list)).toEqual([]);
    expect(ballOf(list)).toBeUndefined();
  });

  it("draws each Beat as its Beat value: a single reading's spike changes nothing", () => {
    const readings = sung(3, 3.9, 60).map((r) =>
      r.songTime === 3.2 ? { ...r, pitch: 67 } : r,
    );
    const list = drawAt(state(trace(buffer(readings))), 4);
    expect(spans(list)).toEqual([
      { from: 3, to: 3.9 - MARGIN, pitch: 0, hit: true },
    ]);
  });

  it("draws a miss on the sung semitone, folded to within six semitones of the Note", () => {
    expect(foldedLevel(64.4, 0)).toBe(4);
    expect(foldedLevel(67.4, 0)).toBe(-5); // 740 cents up folds to 460 down
    expect(foldedLevel(54, 0)).toBe(-6); // a tritone folds downward
    const list = drawAt(state(trace(buffer(sung(3, 3.4, 67.4)))), 3.6);
    expect(spans(list)).toEqual([
      { from: 3, to: 3.4 - MARGIN, pitch: -5, hit: false },
    ]);
    // An octave or two away is a hit, on the Note itself.
    const octave = drawAt(state(trace(buffer(sung(3, 3.4, 84.1)))), 3.6);
    expect(spans(octave)).toEqual([
      { from: 3, to: 3.4 - MARGIN, pitch: 0, hit: true },
    ]);
  });

  it("draws committed Beats from the judged point's committed values, the scorer's own", () => {
    const t = trace(buffer(sung(3, 4.4, 60)));
    // The lost-Mic rule made Beat 5 (3.5–4 s) no voice: it shows nothing,
    // though its readings are in tune.
    t.judged.markLost(5, 5);
    const list = drawAt(state(t), 4.6);
    expect(spans(list)).toEqual([
      { from: 3, to: 3.5, pitch: 0, hit: true },
      { from: 4, to: 4.4 - MARGIN, pitch: 0, hit: true },
    ]);
  });
});

describe("cells and bars", () => {
  it("merges Beats on one level and splits where the level changes", () => {
    const list = drawAt(
      state(trace(buffer([...sung(3, 3.99, 60), ...sung(4, 4.6, 64)]))),
      4.8,
    );
    expect(spans(list)).toEqual([
      { from: 3, to: 4, pitch: 0, hit: true },
      { from: 4, to: 4.6 - MARGIN, pitch: 4, hit: false },
    ]);
  });

  it("starts a new bar at every Note, even on the same pitch", () => {
    // Three 1-Beat Notes at C4 with a Beat's gap between them, as three
    // words on one pitch: Beats 4, 6 and 8 (3–3.5 s, 4–4.5 s, 5–5.5 s); and
    // two that touch: Beats 10 and 11.
    const words = [
      note("normal", 4, 1, 0),
      note("normal", 6, 1, 0),
      note("normal", 8, 1, 0),
      note("normal", 10, 1, 0),
      note("normal", 11, 1, 0),
    ];
    const list = drawAt(state(trace(buffer(sung(3, 7.2, 60))), words), 7.3);
    // Nothing is drawn between Notes, while the voice still holds the pitch
    // (the first Note has scrolled out of view, 3.2 s back).
    expect(spans(list)).toEqual([
      { from: 4, to: 4.5, pitch: 0, hit: true },
      { from: 5, to: 5.5, pitch: 0, hit: true },
      { from: 6, to: 6.5, pitch: 0, hit: true },
      { from: 6.5, to: 7, pitch: 0, hit: true },
    ]);
  });

  it("draws no bars outside Notes: the head ball alone shows the sung semitone, folded to the nearest Note", () => {
    // Between the Notes (Beats 8–9, 5–6 s), nearer the C4 one before.
    const list = drawAt(state(trace(buffer(sung(5.1, 5.4, 76.3)))), 5.6);
    expect(lines(list)).toEqual([]);
    expect(ballOf(list)).toMatchObject({ pitch: 4, golden: false });
    // Before the first Note: folded to it; after the last: to that one.
    const before = drawAt(state(trace(buffer(sung(1.1, 1.4, 66.2)))), 1.6);
    expect(ballOf(before)?.pitch).toBe(foldedLevel(66.2, 0));
    const after = drawAt(state(trace(buffer(sung(8.1, 8.4, 59)))), 8.6);
    expect(ballOf(after)?.pitch).toBe(foldedLevel(59, 4));
  });

  it("breaks the line at an unvoiced Beat, using exactly the scorer's voiced rule", () => {
    const floor = SCORING.voicedMinClarity;
    const list = drawAt(
      state(
        trace(
          buffer([
            ...sung(3, 3.49, 60),
            ...unvoiced(3.5, 3.99),
            ...sung(4, 4.49, 60).map((r) => ({ ...r, clarity: floor })),
            ...sung(4.5, 4.7, 60).map((r) => ({ ...r, clarity: floor - 0.01 })),
          ]),
        ),
      ),
      4.9,
    );
    expect(spans(list)).toEqual([
      { from: 3, to: 3.5, pitch: 0, hit: true },
      { from: 4, to: 4.5, pitch: 0, hit: true },
    ]);
    // The Beat being sung is unvoiced: no head ball.
    expect(ballOf(list)).toBeUndefined();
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
        drawAt(
          state(trace(buffer(sung(3, 3.3, pitch)), { difficulty }), mixed),
          3.5,
        ),
      );
      expect(
        beatHits(note("normal", 4, 4, 0), { kind: "pitch", pitch }, difficulty),
      ).toBe(hit);
      expect(pts.length).toBeGreaterThan(0);
      for (const p of pts) expect(p.hit).toBe(hit);
    },
  );

  it("hits a Rap Note with any voice, on the Note; never a Freestyle Note", () => {
    const rap = points(
      drawAt(
        state(
          trace(buffer([...sung(5.1, 5.4, 67), ...unvoiced(5.41, 5.8)])),
          mixed,
        ),
        5.9,
      ),
    );
    expect(rap.length).toBeGreaterThan(0);
    for (const p of rap) expect(p).toMatchObject({ pitch: 0, hit: true });
    const free = points(
      drawAt(state(trace(buffer(sung(7.1, 7.4, 60))), mixed), 7.6),
    );
    expect(free.length).toBeGreaterThan(0);
    for (const p of free) expect(p.hit).toBe(false);
  });

  it("calls the scorer's exported test, never its own", () => {
    const spy = vi.spyOn(scorer, "beatHits");
    drawAt(state(trace(buffer(sung(3, 3.2, 60)))), 3.4);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("the bars' looks", () => {
  it("fills a hit Note in: the Party colour at the pill's thickness, over an edge in its outline's colour and width", () => {
    const list = drawAt(state(trace(buffer(sung(3, 3.6, 60)))), 3.8);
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
    const list = drawAt(
      state(trace(buffer(sung(3, 3.2, 60)))),
      3.4,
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
    const [line] = lines(drawAt(state(trace(buffer(sung(3, 3.2, 64)))), 3.4));
    expect(line?.miss).toMatchObject({ colour: "--color-ink", alpha: 0.22 });
    expect(line?.miss.width).toBeCloseTo(6.6, 9);
    const narrow = lines(
      drawAt(
        state(trace(buffer(sung(3, 3.2, 64)))),
        3.4,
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
  it("rides the judged point, on the level of the Beat being sung", () => {
    const list = drawAt(state(trace(buffer(sung(3, 3.5, 72.5)))), 3.55);
    expect(ballOf(list)).toMatchObject({
      type: "headBall",
      x: xAt(3.5 - MARGIN, 3.55),
      radius: 14,
      colour: "cherry",
      rim: "--color-white",
      pitch: 0,
    });
    expect(ballOf(list)?.y).toBeCloseTo(points(list).at(-1)?.y ?? NaN, 9);
  });

  it("keeps the Beat before's level just after a Beat starts, before its readings arrive", () => {
    // The newest reading is 3.49 s; the playhead is at 3.505 s, so the
    // judged point (3.5 s) is just into Beat 5 with none of its readings.
    const readings = buffer(sung(3, 3.49, 60));
    const s = state(trace(readings));
    advanceTraces(s.lanes, 3.4);
    readings.push(
      { captureMs: 3500, pitch: 60, clarity: 0.95, loudness: -20 },
      3.5,
    );
    const list = drawAt(s, 3.505);
    expect(ballOf(list)).toMatchObject({ pitch: 0 });
  });

  it("is absent with no readings, in an unvoiced Beat, and on a lost lane", () => {
    const has = (s: SingState, t: number) => ballOf(drawAt(s, t)) !== undefined;
    expect(has(state(trace(buffer([]))), 3.5)).toBe(false);
    expect(
      has(
        state(trace(buffer([...sung(3, 3.49, 60), ...unvoiced(3.5, 3.7)]))),
        3.8,
      ),
    ).toBe(false);
    expect(
      has(state(trace(buffer(sung(3, 3.5, 60)), { lostAt: 3.5 })), 3.55),
    ).toBe(false);
  });

  it("bounces gently: wider and flatter by up to 14 %, keeping its area, moved by Song time", () => {
    const squash = (t: number) => {
      const ball = ballOf(drawAt(state(trace(buffer(sung(3, 3.6, 60)))), t));
      if (!ball) throw new Error("no ball");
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
    const xs = Array.from(
      { length: 200 },
      (_, i) => squash(3.05 + i * 0.0025).x,
    );
    expect(Math.max(...xs)).toBeGreaterThan(1.139);
    expect(Math.min(...xs)).toBeLessThan(1.001);
  });

  it("holds round with Effects calm or off: no screen motion", () => {
    for (const effectsMode of ["calm", "off"] as const) {
      for (const t of [3.3, 3.35, 3.4, 3.45, 3.5]) {
        const s = { ...state(trace(buffer(sung(3, 3.6, 60)))), effectsMode };
        expect(
          ballOf(drawAt(s, t)),
          `${effectsMode} at ${String(t)}`,
        ).toMatchObject({ squash: { x: 1, y: 1 } });
      }
    }
  });

  it("is marked golden only while it hits a golden Note", () => {
    const golden = [note("golden", 4, 4, 0), note("goldenRap", 10, 2, 4)];
    const ball = (s: SingState, t: number) => {
      const found = ballOf(drawAt(s, t));
      if (!found) throw new Error("no ball");
      return found.golden;
    };
    // On the golden Note's pitch: golden.
    expect(ball(state(trace(buffer(sung(3, 3.5, 60))), golden), 3.6)).toBe(
      true,
    );
    // Off its pitch: a miss, not golden.
    expect(ball(state(trace(buffer(sung(3, 3.5, 66))), golden), 3.6)).toBe(
      false,
    );
    // A golden Rap Note is hit by any voice.
    expect(ball(state(trace(buffer(sung(6, 6.4, 70))), golden), 6.6)).toBe(
      true,
    );
    // A Normal Note, hit: not golden.
    expect(ball(state(trace(buffer(sung(3, 3.5, 60)))), 3.6)).toBe(false);
    // Between Notes: not golden.
    expect(ball(state(trace(buffer(sung(5.1, 5.4, 60))), golden), 5.6)).toBe(
      false,
    );
  });

  it("is smaller in lanes under 130 px", () => {
    const list = drawAt(
      state(trace(buffer(sung(3, 3.5, 60)))),
      3.6,
      laneLayout(4).slice(0, 1),
    );
    expect(ballOf(list)).toMatchObject({ radius: 11 });
  });
});

describe("a lane whose Mic is lost", () => {
  const readings = () => buffer(sung(3, 3.5, 60));

  it("is marked lost, ends its line where the Mic was lost, and keeps its Notes scrolling", () => {
    const s = state(trace(readings(), { lostAt: 3.4 }));
    const list = drawAt(s, 3.6);
    expect(list.find((e) => e.type === "lane")).toMatchObject({
      lost: { colour: "--color-slate", alpha: 0.55, radius: 40 },
    });
    expect(spans(list)).toEqual([{ from: 3, to: 3.4, pitch: 0, hit: true }]);
    // The Notes still scroll with Song time.
    const pillX = (t: number) =>
      drawAt(s, t).find((e) => e.type === "pill" && e.note.start === 10);
    expect(pillX(3.6)).toMatchObject({ x: 600 + (10 - 5.2) * 44 });
    expect(pillX(4.1)).toMatchObject({ x: 600 + (10 - 6.2) * 44 });
  });

  it("is not lost before the loss reaches the drawing time, or once the Mic is back", () => {
    const lane = (lostAt: number | null) =>
      drawAt(state(trace(readings(), { lostAt })), 3.6).find(
        (e) => e.type === "lane",
      );
    expect(lane(3.7)).toMatchObject({ lost: null });
    expect(lane(null)).toMatchObject({ lost: null });
  });
});

describe("drawing never feeds scoring", () => {
  it("only reads the buffer and the judged point, and never runs the scorer", () => {
    const readings = buffer(sung(3, 3.5, 60));
    const t = trace(readings);
    const s = state(t);
    advanceTraces(s.lanes, 3.7);
    const at = t.judged.at;
    const next = t.judged.next;
    const push = vi.spyOn(readings, "push");
    const clear = vi.spyOn(readings, "clear");
    const advance = vi.spyOn(t.judged, "advance");
    const judge = vi.spyOn(scorer, "createScorer");
    const sizeBefore = readings.size;
    frame(s, 3.7, oneLane);
    frame(s, 3.8, oneLane);
    expect(push).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(advance).not.toHaveBeenCalled();
    expect(judge).not.toHaveBeenCalled();
    expect(readings.size).toBe(sizeBefore);
    expect([t.judged.at, t.judged.next]).toEqual([at, next]);
    judge.mockRestore();
  });
});
