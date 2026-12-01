/**
 * The pitch trace held to the playhead (#50): one lane's pitch line and head
 * ball, computed inside the pure `frame()` from the Player's ring buffer.
 *
 * The line is drawn as flat bars on whole-semitone levels, not as one point
 * per reading, so a held note is drawn dead straight:
 *
 * - **Levels.** Each voiced reading's pitch is smoothed by the median of the
 *   newest `TRACE_MEDIAN_READINGS` voiced readings, which removes the
 *   detector's single-reading spikes. When that pitch hits the Note under it
 *   (the scorer's own `readingHits`), the level is the Note's own pitch, so
 *   the bar lies exactly on the Note. Otherwise it is the nearest semitone.
 * - **Holding a level.** The line moves to a new level only once the new one
 *   has held for `TRACE_LEVEL_SWITCH_SECONDS` (shorter onto a hit), and the
 *   move is drawn where the new level began. A level is a hit or a miss as a
 *   whole, so the colour changes only where the level does.
 * - **One bar per Note.** A hit belongs to the Note it hits: its bar is cut
 *   to that Note's own Song time and ends where the next Note begins, even
 *   on the same pitch, so a run of same-pitch Notes fills in as separate
 *   pills, as UltraStar Deluxe draws them. Past a hit Note, while the pitch
 *   still hits it, the line rests: nothing is drawn in the gap, but the
 *   level and the head ball hold, so the gap shows between the filled
 *   pills and the next Note's hit carries on from the same level.
 * - **Octaves.** A miss is drawn in the octave nearest the level before it,
 *   as long as that stays within `TRACE_OCTAVE_REACH` semitones of the Note
 *   it is folded to (the one under it, else the nearest in time); otherwise
 *   in the octave nearest that Note. So a Note boundary or a gap between
 *   Notes never throws the line an octave up or down.
 * - **Short dropouts.** Unvoiced readings (the scorer's `isVoiced`) shorter
 *   than `TRACE_BRIDGE_SECONDS` do not break the line: it holds its level
 *   through them. A longer unvoiced stretch ends the line where the voice
 *   stopped, and nothing is guessed after it.
 * - **Held to the playhead.** From the newest reading the current level
 *   continues flat to the playhead, where the head ball sits; readings
 *   replace that guess as they arrive. The guess stops once the playhead is
 *   `TRACE_HOLD_SECONDS` past the newest reading, so a lost Phone's line
 *   just ends. A reading still ahead of the playhead is not drawn yet.
 *
 * Drawing never feeds scoring: nothing here writes the buffer or calls the
 * scorer's Beat judgement. Reading the buffer allocates nothing beyond the
 * draw list's own entries: the visitor is one module function and the per-lane
 * context lives in module scratch variables (the frame is single-threaded and
 * never re-entered).
 */

import { beatAt, beatStart, type BeatGrid } from "../../clock/beats";
import type { Difficulty } from "../../generated/Difficulty";
import type { Note } from "../../generated/Note";
import type { PitchBuffer, PitchReadingVisitor } from "../../pitch/pitchBuffer";
import { isVoiced } from "../../scoring/beatValues";
import { foldedCents, readingHits } from "../../scoring/scorer";
import type { PaletteKey, TokenName } from "../../theme/tokens";
import type { DrawList } from "./frame";

/**
 * How long the line is held flat past the newest reading before it ends, in
 * seconds of Song time. The one place this number lives; tune it here.
 */
export const TRACE_HOLD_SECONDS = 0.6;
/**
 * The longest stretch of unvoiced readings the line holds its level through,
 * in seconds of Song time. A longer one ends the line.
 */
export const TRACE_BRIDGE_SECONDS = 0.1;
/** Voiced readings in the median that smooths the pitch (about 70 ms). */
export const TRACE_MEDIAN_READINGS = 7;
/**
 * How long a new level must hold before the line moves to it, in seconds of
 * Song time: onto a hit, and to anything else.
 */
export const TRACE_LEVEL_SWITCH_SECONDS = { hit: 0.03, other: 0.06 } as const;
/**
 * A miss keeps the octave of the level before it while that stays within
 * this many semitones of the Note it is folded to.
 */
export const TRACE_OCTAVE_REACH = 9;
/**
 * Song time read before the lane's left edge, so the smoothing and the level
 * it is on are settled by the time a reading scrolls into view, and the
 * drawn line does not change as the edge moves.
 */
const WARM_UP_SECONDS = 0.5;

/** What a lane's trace reads, besides the frame's Song time. */
export interface LaneTrace {
  /** The Player's ring buffer, readings placed on Song time (#127). */
  readings: PitchBuffer;
  /** The Mic's effective Mic threshold, fixed from Start (dBFS). */
  micThresholdDbfs: number;
  /** The Player's Difficulty, for the hit test. */
  difficulty: Difficulty;
  /**
   * Song time the Mic was lost, `null` while it is not. Read every frame, so
   * whoever detects the loss (and the return) sets it in place.
   */
  lostAt: number | null;
}

/** One point of a pitch line, in the reference frame. */
export interface TracePoint {
  songTime: number;
  /** The drawn level, in Note pitch units (C4 = 0): a whole semitone, or a hit Note's pitch. */
  pitch: number;
  x: number;
  y: number;
  /** The stretch from the previous point to this one is a hit. */
  hit: boolean;
  /** A held point between the newest reading and the playhead. */
  guessed: boolean;
}

/**
 * One bar of a lane's pitch line: one level, oldest point first, every point
 * at the same height and all a hit or all a miss. Its ends are drawn round,
 * and the points are set in by half the bar's width, so the bar covers
 * exactly the Song time it was sung (a hit bar covers its Note's pill).
 */
export interface PitchLineEntry {
  type: "pitchLine";
  lane: number;
  points: TracePoint[];
  /**
   * Hit bars: the Note's own thickness in the Party colour, over an edge in
   * the Note's own outline colour and width, so a hit fills the Note in.
   */
  hit: {
    colour: PaletteKey;
    width: number;
    edge: TokenName;
    edgeWidth: number;
  };
  /** Miss bars: thin, no edge. */
  miss: { colour: TokenName; alpha: number; width: number };
}

/** The head ball: on the playhead at the current level, only while voiced. */
export interface HeadBallEntry {
  type: "headBall";
  lane: number;
  x: number;
  y: number;
  pitch: number;
  radius: number;
  colour: PaletteKey;
  rim: TokenName;
  rimWidth: number;
  /**
   * The bounce: the ball's horizontal (`x`) and vertical (`y`) scale. Wider
   * and flatter by up to `HEAD_BALL_SQUASH`, with `x × y = 1`, so it keeps
   * its area. The painter scales the disc and its rim about its centre.
   */
  squash: { x: number; y: number };
  /**
   * It is hitting a golden Note (a golden or golden Rap Note), so it
   * sparkles (#216). Absent: not golden (a drawing with no Notes of its own).
   */
  golden?: boolean;
}

/** The head ball's bounce at its widest: 14 % (#55). */
export const HEAD_BALL_SQUASH = 0.14;
/** A head ball that does not bounce (Effects calm or off). */
const ROUND = { x: 1, y: 1 } as const;
/** The bounce's speed, radians of Song time per second, as in the prototype. */
const BOUNCE_RATE = 9;

/**
 * The head ball's squash at Song time `songTime` in lane `lane` (lanes bounce
 * out of step). On Song time, so a paused or frozen frame holds still.
 */
export function headBallSquash(
  songTime: number,
  lane: number,
): { x: number; y: number } {
  const x =
    1 + HEAD_BALL_SQUASH * Math.abs(Math.sin(songTime * BOUNCE_RATE + lane));
  return { x, y: 1 / x };
}

/**
 * For each Beat, the Note under it (first in Note order) and the Note a point
 * there is folded to (the one under it, else the nearest in time). Built once
 * per Voice, so a frame looks Notes up without searching.
 */
export interface NoteIndex {
  firstBeat: number;
  /** Index into the Voice's Notes, −1 where no Note is under the Beat. */
  under: Int32Array;
  /** Index of the Note to fold to; −1 only for a Voice without Notes. */
  fold: Int32Array;
  /** Fold Note for Beats before `firstBeat`, and after the table. */
  before: number;
  after: number;
}

/** Beats a Note covers: zero-length Notes count as one Beat, as the scorer does. */
function span(note: Note): number {
  return Math.max(1, note.length);
}

export function noteIndex(notes: readonly Note[]): NoteIndex {
  if (notes.length === 0) {
    const empty = new Int32Array(0);
    return { firstBeat: 0, under: empty, fold: empty, before: -1, after: -1 };
  }
  let first = Infinity;
  let end = -Infinity;
  let before = 0;
  let after = 0;
  notes.forEach((n, i) => {
    if (n.start < first) {
      first = n.start;
      before = i;
    }
    if (n.start + span(n) > end) {
      end = n.start + span(n);
      after = i;
    }
  });
  const size = end - first;
  const under = new Int32Array(size).fill(-1);
  const distance = new Float64Array(size).fill(Infinity);
  const fold = new Int32Array(size).fill(-1);
  notes.forEach((n, i) => {
    for (let b = 0; b < size; b++) {
      const beat = first + b;
      const last = n.start + span(n) - 1;
      const d = beat < n.start ? n.start - beat : beat > last ? beat - last : 0;
      if (d === 0 && under[b] === -1) under[b] = i;
      if (d < (distance[b] ?? Infinity)) {
        distance[b] = d;
        fold[b] = i;
      }
    }
  });
  for (let b = 0; b < size; b++) {
    const u = under[b] ?? -1;
    if (u >= 0) fold[b] = u;
  }
  return { firstBeat: first, under, fold, before, after };
}

/** The lane geometry and styles the trace needs, from `frame()`. */
export interface TraceLane {
  lane: number;
  colour: PaletteKey;
  playheadX: number;
  /** Horizontal scale, px per second of Song time. */
  pixelsPerSecond: number;
  /** Left edge of the Notes area. */
  notesX: number;
  /** Lane height, for the narrow-lane sizes. */
  height: number;
  /** A Note pill's height and outline width in this lane: a hit bar's size. */
  noteHeight: number;
  noteOutline: number;
  /** The head ball bounces (Effects full); otherwise it holds round. */
  bounce: boolean;
  /** Maps a Note pitch to y. */
  low: number;
  range: number;
  inner: number;
  bottom: number;
}

/** A pitch line's size: from the lane's height and its Note pills. */
export interface PitchLineSize {
  /** The lane's height: lanes under 130 px get the narrow miss bar. */
  laneHeight: number;
  /** A Note pill's height and outline width. */
  noteHeight: number;
  noteOutline: number;
}

/** The hit bar's edge: the filled Note pills' own outline, dark in every theme. */
const EDGE: TokenName = "--color-on-bright";
const MISS_WIDE = {
  colour: "--color-ink",
  alpha: 0.22,
  width: 12 * 0.55,
} as const;
const MISS_NARROW = {
  colour: "--color-ink",
  alpha: 0.22,
  width: 9 * 0.55,
} as const;
/** Lanes under this height get the narrow miss bar and the small ball. */
const NARROW_LANE = 130;
/** A hit bar is never thinner than this, even on a lane's thinnest pills. */
const HIT_MIN_WIDTH = 10;

/**
 * A pitch line bar's entry in lane `lane`, drawing `points`: the sing
 * screen's line, and the pause menu legend's samples (#258).
 */
export function pitchLineEntry(
  lane: number,
  colour: PaletteKey,
  size: PitchLineSize,
  points: TracePoint[],
): PitchLineEntry {
  const width = Math.max(HIT_MIN_WIDTH, size.noteHeight);
  return {
    type: "pitchLine",
    lane,
    points,
    hit: { colour, width, edge: EDGE, edgeWidth: width + size.noteOutline },
    miss: size.laneHeight < NARROW_LANE ? MISS_NARROW : MISS_WIDE,
  };
}

// Module scratch: the lane being traced. Set before each `forEachFrom`, so the
// one visitor below needs no closure.
let grid: BeatGrid = { gapSeconds: 0, beatsPerMinute: 1 };
let notes: readonly Note[] = [];
let index: NoteIndex = noteIndex([]);
let geometry: TraceLane | null = null;
let threshold = 0;
let difficulty: Difficulty = "medium";
let lostAt: number | null = null;
let playhead = 0;
let out: DrawList = [];
/** The size and styles of this lane's bars, made once per lane per frame. */
let style: PitchLineEntry = pitchLineEntry(
  0,
  "cherry",
  { laneHeight: 0, noteHeight: 0, noteOutline: 0 },
  [],
);

/** The Song time of the newest reading seen, voiced or not. */
let newestTime = -Infinity;
/** The Song time of the newest voiced reading. */
let voicedTime = -Infinity;

// The open bar: its level, and the Song time it began.
let barOpen = false;
let barStart = 0;
let levelPitch = 0;
let levelHit = false;
/** The Note a hit level hits (index into `notes`), −1 for any other level. */
let levelNote = -1;
/** The level rests: past its hit Note, still on its pitch, drawn as nothing. */
let levelRest = false;
/** The open bar's level hits a golden Note at the newest voiced reading. */
let golden = false;

// A level the line may move to, and the Song time it began.
let pendingOpen = false;
let pendingSince = 0;
let pendingPitch = 0;
let pendingHit = false;
let pendingNote = -1;
let pendingRest = false;

// The median's window: the newest voiced pitches, octave-matched.
const recent = new Float64Array(TRACE_MEDIAN_READINGS);
const sorted = new Float64Array(TRACE_MEDIAN_READINGS);
let windowSize = 0;
let windowNext = 0;
let smoothed = 0;

/** The reading the hit test sees; reused, so testing allocates nothing. */
const reading = { pitch: null as number | null, clarity: 0, loudness: 0 };

function noteAt(table: Int32Array, beat: number, outside: number): number {
  const i = beat - index.firstBeat;
  if (i < 0) return outside === -1 ? -1 : index.before;
  if (i >= table.length) return outside === -1 ? -1 : index.after;
  return table[i] ?? -1;
}

/** `pitch` moved by whole octaves to the octave nearest `reference`. */
function nearestOctave(pitch: number, reference: number): number {
  return reference + foldedCents(pitch, reference) / 100;
}

/** The x of Song time `t` in the lane. */
function xOf(g: TraceLane, t: number): number {
  return g.playheadX + (t - playhead) * g.pixelsPerSecond;
}

/** The y of a level in the lane. */
function yOf(g: TraceLane, pitch: number): number {
  return g.bottom - ((pitch - g.low) / g.range) * g.inner;
}

function point(
  g: TraceLane,
  songTime: number,
  x: number,
  guessed: boolean,
): TracePoint {
  return {
    songTime,
    pitch: levelPitch,
    x,
    y: yOf(g, levelPitch),
    hit: levelHit,
    guessed,
  };
}

/**
 * Draws the open bar from its start to `end` (Song time), and on to the
 * playhead when `toPlayhead`. A hit bar is cut to its Note's Song time. Its
 * ends are set in by half its width, except at the playhead, where the head
 * ball covers it. A resting level draws nothing.
 */
function drawBar(end: number, toPlayhead: boolean) {
  const g = geometry;
  if (!g || levelRest) return;
  let from = barStart;
  let to = toPlayhead ? playhead : end;
  const hitNote = levelHit ? notes[levelNote] : undefined;
  if (hitNote) {
    from = Math.max(from, beatStart(grid, hitNote.start));
    to = Math.min(to, beatStart(grid, hitNote.start + span(hitNote)));
    if (to <= from) return;
  }
  const atPlayhead = toPlayhead && to === playhead;
  const tail = atPlayhead ? g.playheadX : xOf(g, to);
  if (tail < g.notesX) return; // wholly scrolled out of view
  const inset = (levelHit ? style.hit.width : style.miss.width) / 2;
  let first = xOf(g, from) + inset;
  let last = atPlayhead ? tail : tail - inset;
  if (last < first) {
    first = (first + last) / 2;
    last = first;
  }
  const points = [point(g, from, first, false)];
  if (toPlayhead && end > from && end < to) {
    points.push(
      point(g, end, Math.min(Math.max(xOf(g, end), first), last), false),
    );
  }
  points.push(point(g, to, last, toPlayhead && to > end));
  out.push({ ...style, points });
}

function closeBar(end: number) {
  if (barOpen) drawBar(end, false);
  barOpen = false;
  pendingOpen = false;
  windowSize = 0;
  windowNext = 0;
  golden = false;
}

function resetLane() {
  newestTime = -Infinity;
  voicedTime = -Infinity;
  barOpen = false;
  pendingOpen = false;
  windowSize = 0;
  windowNext = 0;
  golden = false;
}

/** Adds `pitch` (Note pitch units) to the window; returns the lower median. */
function smooth(pitch: number): number {
  const matched = windowSize > 0 ? nearestOctave(pitch, smoothed) : pitch;
  recent[windowNext] = matched;
  windowNext = (windowNext + 1) % TRACE_MEDIAN_READINGS;
  if (windowSize < TRACE_MEDIAN_READINGS) windowSize += 1;
  // Insertion sort into scratch: at most seven values, no allocation.
  for (let i = 0; i < windowSize; i++) {
    const v = recent[i] ?? 0;
    let j = i - 1;
    while (j >= 0 && (sorted[j] ?? 0) > v) {
      sorted[j + 1] = sorted[j] ?? 0;
      j -= 1;
    }
    sorted[j + 1] = v;
  }
  smoothed = sorted[Math.floor((windowSize - 1) / 2)] ?? pitch;
  return smoothed;
}

// The level a reading asks for, set by `wantedLevel`.
let wantPitch = 0;
let wantHit = false;
let wantNote = -1;
let wantRest = false;
let wantGolden = false;

/** The hit level held between Notes, as a Note for the scorer's test. */
const held: Pick<Note, "kind" | "pitch"> = { kind: "normal", pitch: 0 };

/** Sets `want*` to the level the smoothed `pitch` asks for in Beat `beat`. */
function wantedLevel(pitch: number, beat: number) {
  const underIndex = noteAt(index.under, beat, -1);
  const under = notes[underIndex];
  reading.pitch = pitch;
  held.pitch = levelPitch;
  wantRest = false;
  if (under && readingHits(reading, threshold, under, difficulty)) {
    wantPitch = under.pitch;
    wantHit = true;
    wantNote = underIndex;
    wantGolden = under.kind === "golden" || under.kind === "goldenRap";
    return;
  }
  wantHit = false;
  wantNote = -1;
  wantGolden = false;
  if (
    !under &&
    barOpen &&
    (levelHit || levelRest) &&
    readingHits(reading, threshold, held, difficulty)
  ) {
    // Between Notes, still on the hit Note's pitch: the line rests on that
    // level, drawn as nothing, so a held Note neither flashes to a miss nor
    // runs on into the gap before the next one.
    wantPitch = levelPitch;
    wantRest = true;
    return;
  }
  const semitone = Math.round(pitch);
  const foldTo = notes[noteAt(index.fold, beat, 0)];
  if (!foldTo) {
    wantPitch = barOpen ? nearestOctave(semitone, levelPitch) : semitone;
    return;
  }
  const byNote = nearestOctave(semitone, foldTo.pitch);
  if (!barOpen) {
    wantPitch = byNote;
    return;
  }
  const byLevel = nearestOctave(semitone, levelPitch);
  wantPitch =
    Math.abs(byLevel - foldTo.pitch) <= TRACE_OCTAVE_REACH ? byLevel : byNote;
}

const visit: PitchReadingVisitor = (songTime, pitch, clarity, loudness) => {
  if (songTime > playhead) return; // not reached by the playhead yet
  if (lostAt !== null && songTime >= lostAt) return;
  // No readings at all for longer than the hold: the line ended there.
  if (barOpen && songTime > newestTime + TRACE_HOLD_SECONDS) {
    closeBar(newestTime);
  }
  newestTime = songTime;
  reading.pitch = pitch;
  reading.clarity = clarity;
  reading.loudness = loudness;
  if (pitch === null || !isVoiced(reading, threshold)) {
    // A short dropout holds the level; a longer one ends the line where the
    // voice stopped.
    if (barOpen && songTime - voicedTime > TRACE_BRIDGE_SECONDS) {
      closeBar(voicedTime);
    }
    return;
  }
  const beat = beatAt(grid, songTime);
  wantedLevel(smooth(pitch - 60), beat);
  voicedTime = songTime;

  if (!barOpen) {
    barOpen = true;
    barStart = songTime;
    levelPitch = wantPitch;
    levelHit = wantHit;
    levelNote = wantNote;
    levelRest = wantRest;
    pendingOpen = false;
  } else if (
    wantPitch === levelPitch &&
    wantNote === levelNote &&
    wantRest === levelRest
  ) {
    pendingOpen = false;
  } else if (
    pendingOpen &&
    wantPitch === pendingPitch &&
    wantNote === pendingNote &&
    wantRest === pendingRest
  ) {
    const wait = pendingHit
      ? TRACE_LEVEL_SWITCH_SECONDS.hit
      : TRACE_LEVEL_SWITCH_SECONDS.other;
    if (songTime - pendingSince >= wait - 1e-9) {
      // The new level held: the line moves to it where it began.
      drawBar(pendingSince, false);
      barStart = pendingSince;
      levelPitch = pendingPitch;
      levelHit = pendingHit;
      levelNote = pendingNote;
      levelRest = pendingRest;
      pendingOpen = false;
    }
  } else {
    pendingOpen = true;
    pendingSince = songTime;
    pendingPitch = wantPitch;
    pendingHit = wantHit;
    pendingNote = wantNote;
    pendingRest = wantRest;
  }
  golden = levelHit && wantNote === levelNote && wantGolden;
};

/**
 * Appends lane `g`'s pitch line bars and head ball to `list`, for the drawing
 * time `songTime` (the playhead).
 */
export function traceLane(
  list: DrawList,
  trace: LaneTrace,
  g: TraceLane,
  songGrid: BeatGrid,
  voiceNotes: readonly Note[],
  voiceIndex: NoteIndex,
  songTime: number,
): void {
  grid = songGrid;
  notes = voiceNotes;
  index = voiceIndex;
  geometry = g;
  threshold = trace.micThresholdDbfs;
  difficulty = trace.difficulty;
  lostAt = trace.lostAt;
  playhead = songTime;
  out = list;
  style = pitchLineEntry(
    g.lane,
    g.colour,
    {
      laneHeight: g.height,
      noteHeight: g.noteHeight,
      noteOutline: g.noteOutline,
    },
    [],
  );
  // Reset in a function: the visitor changes these, which inline assignments
  // here would hide from TypeScript's narrowing.
  resetLane();

  const from =
    Math.min(
      songTime - (g.playheadX - g.notesX) / g.pixelsPerSecond,
      songTime - TRACE_HOLD_SECONDS,
    ) - WARM_UP_SECONDS;
  trace.readings.forEachFrom(from, visit);

  const lost = lostAt !== null && lostAt <= songTime;
  // Compared as a sum, so a playhead exactly 600 ms on stops the guess.
  const held = !lost && songTime < newestTime + TRACE_HOLD_SECONDS;
  // The newest readings are a dropout still short enough to hold through.
  const bridging = newestTime - voicedTime <= TRACE_BRIDGE_SECONDS;
  if (barOpen) {
    if (held && bridging) {
      drawBar(newestTime, true);
      const narrow = g.height < NARROW_LANE;
      list.push({
        type: "headBall",
        lane: g.lane,
        x: g.playheadX,
        y: yOf(g, levelPitch),
        pitch: levelPitch,
        radius: narrow ? 11 : 14,
        colour: g.colour,
        rim: "--color-white",
        rimWidth: 3,
        squash: g.bounce ? headBallSquash(songTime, g.lane) : ROUND,
        golden,
      } satisfies HeadBallEntry);
    } else {
      // Ended: the line stops where the voice (or the readings) stopped.
      drawBar(bridging ? newestTime : voicedTime, false);
    }
  }
  barOpen = false;
  out = [];
  geometry = null;
}
