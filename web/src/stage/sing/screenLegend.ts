/**
 * The samples of the pause menu's "How to read the screen" card (#258), as
 * draw lists for the sing screen's own painter. Nothing here picks a colour or
 * a size: each Note sample is one pill from `frame()` itself, built from a
 * one-Note Song, and each pitch line sample is a run from `pitchLineEntry`,
 * the sing screen's own. So the samples can never drift from the real screen.
 *
 * Coordinates are in a `LEGEND_SAMPLE.width` × `height` box of the reference
 * frame, drawn at the scale of a one-lane sing screen's Notes.
 */

import type { Note } from "../../generated/Note";
import type { NoteKind } from "../../generated/NoteKind";
import { PALETTE_KEYS, type PaletteKey } from "../../theme/tokens";
import { frame, type DrawList, type SingState, type TracePoint } from "./frame";
import type { LaneRect } from "./laneLayout";
import { noteIndex, pitchLineEntry } from "./pitchTrace";

const [FIRST_COLOUR] = PALETTE_KEYS;

/** One sample's box, and the Party colour its pitch line and lyric fill use. */
export const LEGEND_SAMPLE = {
  width: 240,
  height: 136,
  colour: FIRST_COLOUR satisfies PaletteKey as PaletteKey,
} as const;

/** px per second (and per Beat, at the samples' 60 BPM). */
const PIXELS_PER_SECOND = 100;
/** Every sample's Note: Beat 0.2 to 2.4, drawn from x 20 to 220. */
const START = 0.2;
const LENGTH = 2.2;
/** Song time at which a sample's Note has just passed the playhead. */
const PASSED_AT = 2.4;
/** Song time at which a golden pill's shimmer is near its middle. */
const SHIMMER_AT = 0.875;

/** The pill's centre line: a one-pitch lane draws its Notes halfway up. */
const MIDDLE = LEGEND_SAMPLE.height / 2;

/** The legend's Note looks: the four Note kinds, and a Note already sung. */
export type LegendNoteKind =
  "normal" | "golden" | "rap" | "freestyle" | "passed";

export interface LegendSample<Kind> {
  kind: Kind;
  list: DrawList;
}

/** A one-Note Song of `kind` at Song time `songTime`: only its pill. */
function pill(kind: NoteKind, songTime: number): DrawList {
  const note: Note = {
    kind,
    start: START,
    length: LENGTH,
    pitch: 0,
    text: "",
    line: 0,
  };
  const state: SingState = {
    grid: { gapSeconds: 0, beatsPerMinute: 60 },
    voices: [
      {
        notes: [note],
        lines: [],
        lowestPitch: 0,
        highestPitch: 0,
        index: noteIndex([note]),
        endBeat: START + LENGTH,
      },
    ],
    lanes: [{ colour: LEGEND_SAMPLE.colour, voice: 0 }],
  };
  // The playhead moves with Song time, so the Note always sits at x 20.
  const rect: LaneRect = {
    x: 0,
    y: 0,
    width: LEGEND_SAMPLE.width,
    height: LEGEND_SAMPLE.height,
    notesX: 0,
    playheadX: songTime * PIXELS_PER_SECOND,
    pixelsPerSecond: PIXELS_PER_SECOND,
  };
  return frame(state, songTime, [rect]).filter(
    (entry) => entry.type === "pill",
  );
}

export function legendNoteSamples(): LegendSample<LegendNoteKind>[] {
  return [
    { kind: "normal", list: pill("normal", 0) },
    { kind: "golden", list: pill("golden", SHIMMER_AT) },
    { kind: "rap", list: pill("rap", 0) },
    { kind: "freestyle", list: pill("freestyle", 0) },
    { kind: "passed", list: pill("normal", PASSED_AT) },
  ];
}

/**
 * One bar of `hit` from x `from` to `to` at `y`, its ends set in by half its
 * `width`, as the sing screen sets in its bars.
 */
function bar(
  from: number,
  to: number,
  y: number,
  hit: boolean,
  width: number,
): TracePoint[] {
  const point = (x: number): TracePoint => ({
    songTime: x / PIXELS_PER_SECOND,
    pitch: 0,
    x,
    y,
    hit,
    guessed: false,
  });
  return [point(from + width / 2), point(to - width / 2)];
}

/**
 * On pitch, filling the first two thirds of the Note in, and off pitch
 * above it: the sing screen's own bars, sized from the sample's pill.
 */
export function legendPitchSamples(): LegendSample<"hit" | "miss">[] {
  const notePill = pill("normal", 0);
  const [entry] = notePill;
  if (entry?.type !== "pill") throw new Error("the legend's Note has no pill");
  const size = {
    laneHeight: LEGEND_SAMPLE.height,
    noteHeight: entry.height,
    noteOutline: entry.outlineWidth,
  };
  const line = (y: number, hit: boolean) => {
    const style = pitchLineEntry(0, LEGEND_SAMPLE.colour, size, []);
    const width = hit ? style.hit.width : style.miss.width;
    const end = entry.x + (entry.width * 2) / 3;
    return { ...style, points: bar(entry.x, end, y, hit, width) };
  };
  return [
    { kind: "hit", list: [...notePill, line(MIDDLE, true)] },
    { kind: "miss", list: [...notePill, line(MIDDLE - 40, false)] },
  ];
}
