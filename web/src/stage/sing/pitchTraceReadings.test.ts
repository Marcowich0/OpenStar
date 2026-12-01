/**
 * The pitch line replayed frame by frame (ADR 0009), from real Phone singing
 * (the recorded runs in `fixtures/readings/`, format: its README) and from
 * made-up singing. Each reading reaches the Stage 100 ms after its Song time,
 * delivered in bursts as over Wi-Fi, and each frame moves the judged point as
 * the render loop does, then draws. It pins the model's promises:
 *
 * - nothing left of the Beat being sung ever changes from one frame to the
 *   next: the line is never redrawn;
 * - while readings flow steadily, the head ball keeps one gap to the
 *   playhead;
 * - a change of pitch shows within the display delay plus one Beat;
 * - a held, loud Note draws as one unbroken bar.
 */

import { describe, expect, it } from "vitest";

import { beatAt, beatStart } from "../../clock/beats";
import type { Note } from "../../generated/Note";
import { PitchBuffer } from "../../pitch/pitchBuffer";
import { JudgedPoint } from "../../scoring/judgedPoint";
import { wholeVoice } from "../../scoring/scorer";
import { frame, singVoices, type DrawList, type SingState } from "./frame";
import { laneLayout } from "./laneLayout";
import { advanceTraces } from "./pitchTrace";

interface ReadingsRun {
  kind: "bleed" | "singing";
  micDelayMs: number;
  notes: { startMs: number; endMs: number; midi: number }[];
  readings: [number, number | null, number, number][];
}

const files = import.meta.glob<string>(
  "../../../../fixtures/readings/run-*-singing.json",
  { query: "?raw", import: "default", eager: true },
);
const runs = Object.entries(files).map(([path, text]) => ({
  file: path.split("/").pop() ?? path,
  ...(JSON.parse(text) as ReadingsRun),
}));

/** 50 ms Beats from Song time 0: every Note boundary in the runs is on one. */
const BEAT_MS = 50;
const grid = { gapSeconds: 0, beatsPerMinute: 60_000 / BEAT_MS };
/** Readings reach the Stage this long after their Song time… */
const LATENESS = 0.1;
/** …delivered together every 30 ms, as a Phone's batches over Wi-Fi. */
const BURST = 0.03;
/** One frame every 1/60 s of Song time. */
const FRAME = 1 / 60;
/** The calibrated threshold sits far below singing in every run. */
const THRESHOLD = -70;
const layout = laneLayout(1);
const lane = layout[0];
if (!lane) throw new Error("no lane");
const PLAYHEAD_X = lane.playheadX;
const PIXELS_PER_SECOND = lane.pixelsPerSecond;

interface Placed {
  songTime: number;
  pitch: number | null;
  clarity: number;
  loudness: number;
}

/** One drawn frame: its Song time, the judged point drawn, its bars and ball. */
interface Drawn {
  t: number;
  /** The judged point as drawn, from the head ball or the line's end. */
  ballX: number | null;
  bars: { from: number; to: number; pitch: number; hit: boolean }[];
}

/** Replays `readings` against `notes`, frame by frame from 0 to `end` s. */
function replay(notes: Note[], readings: Placed[], end: number): Drawn[] {
  const buffer = new PitchBuffer(4000);
  const voice = { lines: [{ notes, end: null }] };
  const judged = new JudgedPoint({
    grid,
    range: wholeVoice(voice),
    micThresholdDbfs: THRESHOLD,
    micDelayMs: 0,
  });
  const state: SingState = {
    grid,
    voices: singVoices({ voices: [voice] }),
    lanes: [
      {
        colour: "cherry",
        voice: 0,
        trace: { readings: buffer, judged, difficulty: "medium", lostAt: null },
      },
    ],
  };
  const placed = [...readings].sort((a, b) => a.songTime - b.songTime);
  const drawn: Drawn[] = [];
  let next = 0;
  for (let f = 0; f * FRAME <= end; f++) {
    const t = f * FRAME;
    for (
      let r = placed[next];
      r !== undefined && arrival(r.songTime) <= t;
      r = placed[++next]
    ) {
      buffer.push(
        {
          captureMs: r.songTime * 1000,
          pitch: r.pitch,
          clarity: r.clarity,
          loudness: r.loudness,
        },
        r.songTime,
      );
    }
    advanceTraces(state.lanes, t);
    drawn.push(drawnOf(frame(state, t, layout), t));
  }
  return drawn;
}

/** When a reading sung at `songTime` reaches the Stage. */
function arrival(songTime: number): number {
  return Math.ceil((songTime + LATENESS) / BURST - 1e-9) * BURST;
}

function drawnOf(list: DrawList, t: number): Drawn {
  const bars: Drawn["bars"] = [];
  let ballX: number | null = null;
  for (const e of list) {
    if (e.type === "headBall") ballX = e.x;
    if (e.type !== "pitchLine") continue;
    const [a, b] = e.points;
    if (a && b) {
      bars.push({
        from: a.songTime,
        to: b.songTime,
        pitch: b.pitch,
        hit: b.hit,
      });
    }
  }
  return { t, ballX, bars };
}

/** What the line shows at Song time `s` in `d`: a level, or nothing. */
function shownAt(d: Drawn, s: number): string {
  const bar = d.bars.find((b) => b.from <= s && s < b.to);
  return bar ? `${String(bar.pitch)}${bar.hit ? " hit" : ""}` : "-";
}

/** Slots (every 5 ms) at which one frame's drawing differs from the next's. */
function redrawn(drawn: Drawn[]): string[] {
  const changes: string[] = [];
  for (let i = 1; i < drawn.length; i++) {
    const before = drawn[i - 1];
    const after = drawn[i];
    if (!before || !after) continue;
    // Final: everything before the Beat the previous frame was still singing
    // (where its head ball was; without one, the judged point trails the
    // playhead by at most the cap, 0.4 s here) and still in view (the lane
    // shows 0.67 s of the past).
    const judged =
      before.ballX === null
        ? before.t - 0.4
        : before.t + (before.ballX - PLAYHEAD_X) / PIXELS_PER_SECOND;
    const finalTo = beatStart(grid, beatAt(grid, judged));
    for (let s = Math.max(0, before.t - 0.6); s < finalTo; s += 0.005) {
      if (shownAt(before, s) !== shownAt(after, s)) {
        changes.push(`${after.t.toFixed(3)} @ ${s.toFixed(3)}`);
      }
    }
  }
  return changes;
}

/** Each 10 ms from `from` to `to` (s), sung by `sing(t)`: a MIDI pitch or null. */
function readingsOf(
  from: number,
  to: number,
  sing: (t: number) => number | null,
): Placed[] {
  const out: Placed[] = [];
  for (let ms = Math.round(from * 1000); ms < to * 1000; ms += 10) {
    const pitch = sing(ms / 1000);
    out.push({
      songTime: ms / 1000,
      pitch,
      clarity: pitch === null ? 0.1 : 0.95,
      loudness: pitch === null ? -80 : -20,
    });
  }
  return out;
}

function note(start: number, length: number, pitch: number): Note {
  return { kind: "normal", start, length, pitch, text: "la ", line: 1 };
}

describe("the pitch line on recorded Phone singing", () => {
  const replays = runs.map((run) => {
    const notes = run.notes.map((n) =>
      note(n.startMs / BEAT_MS, (n.endMs - n.startMs) / BEAT_MS, n.midi - 60),
    );
    const readings = run.readings.map(
      ([captureMs, pitch, clarity, loudness]) => ({
        songTime: (captureMs - run.micDelayMs) / 1000,
        pitch,
        clarity,
        loudness,
      }),
    );
    const end = (run.notes.at(-1)?.endMs ?? 0) / 1000;
    return [run.file, run, replay(notes, readings, end)] as const;
  });

  it.each(replays)(
    "%s: nothing left of the Beat being sung is ever redrawn",
    (_, __, drawn) => {
      expect(redrawn(drawn)).toEqual([]);
    },
  );

  it.each(replays)(
    "%s: the head ball keeps its gap to the playhead while readings flow",
    (_, run, drawn) => {
      // Past the first 2 s (the display delay's window) and while the Phone
      // sends (its readings stop at the run's last capture).
      const lastSung = (run.readings.at(-1)?.[0] ?? 0) / 1000 - 0.5;
      const gaps = drawn
        .filter((d) => d.t > 2 && d.t < lastSung && d.ballX !== null)
        .map((d) => PLAYHEAD_X - (d.ballX ?? 0));
      expect(gaps.length).toBeGreaterThan(600);
      // The Phone's captures are 11 ms apart, now and then up to 44 ms: the
      // display delay rises at once to cover such a gap (a few frames per
      // run, a few px each) and falls back by 0.14 px a frame. Measured on
      // these runs: at most 3 rises over 1 px, the largest 4.5 px; no frame
      // closer by 1 px; every gap within 58–66 px (138–157 ms).
      const steps = gaps.slice(1).map((g, i) => g - (gaps[i] ?? 0));
      expect(steps.filter((step) => step > 1).length).toBeLessThanOrEqual(5);
      expect(Math.max(...steps)).toBeLessThan(5);
      expect(Math.min(...steps)).toBeGreaterThan(-1);
      expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(10);
    },
  );
});

describe("the pitch line on made-up singing", () => {
  it("shows a change of pitch within the display delay plus one Beat", () => {
    // One long Note at E4 (Beats 0–59, 0 to 3 s): C4 until 1.5 s, then E4.
    const notes = [note(0, 60, 4)];
    const change = 1.5;
    const drawn = replay(
      notes,
      readingsOf(0, 3, (t) => (t < change ? 60 : 64)),
      3,
    );
    const shownHit = drawn.find((d) =>
      d.bars.some((b) => b.hit && b.to > change),
    );
    const delay = 0.135;
    expect(shownHit?.t).toBeDefined();
    expect(shownHit?.t ?? Infinity).toBeLessThanOrEqual(
      change + delay + BEAT_MS / 1000 + 1e-9,
    );
    // And the miss before it stays exactly as it was.
    expect(redrawn(drawn)).toEqual([]);
  });

  it("keeps the head ball's gap to the playhead exactly while readings flow steadily", () => {
    const notes = [note(0, 80, 0)];
    const drawn = replay(
      notes,
      readingsOf(0, 4, () => 60),
      4,
    );
    const gaps = drawn
      .filter((d) => d.t > 2.1 && d.t < 3.9)
      .map((d) => PLAYHEAD_X - (d.ballX ?? NaN));
    expect(gaps.length).toBeGreaterThan(100);
    // 100 ms late in 30 ms bursts, as late as a frame finds them, plus 5 ms.
    const first = gaps[0] ?? NaN;
    expect(first).toBeGreaterThan(0.105 * PIXELS_PER_SECOND);
    expect(first).toBeLessThan(0.145 * PIXELS_PER_SECOND);
    for (const gap of gaps) expect(gap).toBeCloseTo(first, 6);
  });

  it("draws a held, loud Note as one unbroken bar, through the detector's dropouts", () => {
    // A Note at C4 over Beats 10–29 (0.5 s to 1.5 s), held on pitch with a
    // wobble, the detector losing the pitch on one reading in seven.
    const notes = [note(10, 20, 0)];
    const drawn = replay(
      notes,
      readingsOf(0.4, 1.7, (t) =>
        Math.round(t * 100) % 7 === 3 ? null : 60 + 0.2 * Math.sin(t * 30),
      ),
      1.8,
    );
    // Never more than one bar, always the Note filled in, in any frame.
    for (const d of drawn) {
      expect(d.bars.length).toBeLessThanOrEqual(1);
      for (const bar of d.bars) {
        expect(bar).toMatchObject({ pitch: 0, hit: true });
      }
    }
    // Once judged to its end, it ends with the Note.
    expect(drawn.find((d) => d.t >= 1.7)?.bars).toEqual([
      expect.objectContaining({ to: 1.5, pitch: 0, hit: true }),
    ]);
  });
});
