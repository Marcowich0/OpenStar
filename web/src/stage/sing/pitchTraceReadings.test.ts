/**
 * The pitch line replayed from real Phone singing: the recorded runs in
 * `fixtures/readings/` (format: its README), drawn frame by frame with each
 * reading arriving 100 ms after its Song time, as over Wi-Fi. It pins how
 * steady the line looks while someone sings: the head ball stays up through
 * the detector's short dropouts, and the line seldom breaks inside a Note,
 * changes colour or changes height. Gaps at Note boundaries are wanted: each
 * hit Note is filled in as its own bar.
 */

import { describe, expect, it } from "vitest";

import type { Note } from "../../generated/Note";
import { PitchBuffer } from "../../pitch/pitchBuffer";
import { frame, singVoices, type DrawList, type SingState } from "./frame";
import { laneLayout } from "./laneLayout";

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
/** Readings reach the Stage this long after their Song time. */
const LATENESS = 0.1;
/** One frame every 20 ms of Song time. */
const FRAME = 0.02;
/** The calibrated threshold sits far below singing in every run. */
const THRESHOLD = -70;

function voiceNotes(run: ReadingsRun): Note[] {
  return run.notes.map((n) => ({
    kind: "normal",
    start: n.startMs / BEAT_MS,
    length: (n.endMs - n.startMs) / BEAT_MS,
    pitch: n.midi - 60,
    text: "la ",
    line: 1,
  }));
}

/** Replays `run`, calling `seen` with each frame's draw list and Song time. */
function replay(run: ReadingsRun, seen: (list: DrawList, t: number) => void) {
  const readings = new PitchBuffer(4000);
  const state: SingState = {
    grid,
    voices: singVoices({
      voices: [{ lines: [{ notes: voiceNotes(run), end: null }] }],
    }),
    lanes: [
      {
        colour: "cherry",
        voice: 0,
        trace: {
          readings,
          micThresholdDbfs: THRESHOLD,
          difficulty: "medium",
          lostAt: null,
        },
      },
    ],
  };
  const placed = run.readings
    .map(([captureMs, pitch, clarity, loudness]) => ({
      songTime: (captureMs - run.micDelayMs) / 1000,
      reading: { captureMs, pitch, clarity, loudness },
    }))
    .sort((a, b) => a.songTime - b.songTime);
  const end = (run.notes.at(-1)?.endMs ?? 0) / 1000;
  const layout = laneLayout(1);
  let next = 0;
  for (let t = 0; t <= end; t += FRAME) {
    for (
      let r = placed[next];
      r !== undefined && r.songTime <= t - LATENESS;
      r = placed[++next]
    ) {
      readings.push(r.reading, r.songTime);
    }
    seen(frame(state, t, layout), t);
  }
}

/** Inside a Note, past its first 150 ms (the singer's own way in). */
function singing(run: ReadingsRun, t: number): boolean {
  const ms = t * 1000;
  return run.notes.some((n) => ms >= n.startMs + 150 && ms < n.endMs);
}

/** How the settled line and the head ball looked over a whole run. */
interface Looks {
  /** Share of frames inside Notes that show the head ball. */
  ballShown: number;
  /** Gaps in the settled line inside one Note (not at its boundaries). */
  breaks: number;
  /** Switches between hit and miss along the settled line. */
  colourSwitches: number;
  /** Changes of height along the settled line. */
  heightChanges: number;
}

/** The index of the Note sung at 10 ms slot `slot`, −1 between Notes. */
function noteOf(run: ReadingsRun, slot: number): number {
  const ms = slot * 10;
  return run.notes.findIndex((n) => ms >= n.startMs && ms < n.endMs);
}

/**
 * Replays `run` and reads the line once it has settled: each 10 ms of Song
 * time as drawn 0.6 s later, when no later reading can change it.
 */
function looks(run: ReadingsRun): Looks {
  let frames = 0;
  let shown = 0;
  const slots = new Map<number, { hit: boolean; y: number }>();
  replay(run, (list, t) => {
    if (singing(run, t)) {
      frames += 1;
      if (list.some((e) => e.type === "headBall")) shown += 1;
    }
    for (const e of list) {
      if (e.type !== "pitchLine") continue;
      for (let i = 1; i < e.points.length; i++) {
        const a = e.points[i - 1];
        const b = e.points[i];
        if (!a || !b || b.guessed) continue;
        const from = Math.ceil(a.songTime * 100);
        for (let s = from; s <= Math.floor(b.songTime * 100); s++) {
          if (s / 100 > t - 0.6 && s / 100 <= t - 0.58) {
            slots.set(s, { hit: b.hit, y: b.y });
          }
        }
      }
    }
  });
  const keys = [...slots.keys()].sort((a, b) => a - b);
  let breaks = 0;
  let colourSwitches = 0;
  let heightChanges = 0;
  for (let i = 1; i < keys.length; i++) {
    const a = slots.get(keys[i - 1] ?? 0);
    const b = slots.get(keys[i] ?? 0);
    if (!a || !b) continue;
    const from = keys[i - 1] ?? 0;
    const to = keys[i] ?? 0;
    if (to - from > 1) {
      const n = noteOf(run, from);
      if (n >= 0 && noteOf(run, to) === n) breaks += 1;
    } else {
      if (a.hit !== b.hit) colourSwitches += 1;
      if (a.y !== b.y) heightChanges += 1;
    }
  }
  return { ballShown: shown / frames, breaks, colourSwitches, heightChanges };
}

describe("the pitch line on recorded Phone singing", () => {
  // Measured on the 16-Note runs before levels and dropout bridging (the line
  // drawn per reading): the ball showed on 82–98 % of frames inside Notes,
  // and the settled line had 21–61 breaks, 33–63 colour switches and 385–578
  // height changes. With them: 98–100 %, 0–7, 19–35 and 35–58. With one bar
  // per hit Note (breaks now counted inside a Note only): 98–100 %, 0–5,
  // 16–29 and 26–53.
  it.each(runs.map((run) => [run.file, run] as const))(
    "%s: the head ball stays up, and the line is steady",
    (_, run) => {
      const seen = looks(run);
      const notes = run.notes.length;
      expect(seen.ballShown).toBeGreaterThan(0.97);
      expect(seen.breaks / notes).toBeLessThan(0.5);
      expect(seen.colourSwitches / notes).toBeLessThan(2.5);
      expect(seen.heightChanges / notes).toBeLessThan(4.5);
    },
  );
});
