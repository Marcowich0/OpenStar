/**
 * The pitch trace (ADR 0009, "what you see is what you score"): one lane's
 * pitch line and head ball, computed inside the pure `frame()` from the
 * Player's judged point and ring buffer.
 *
 * - **The judged point.** Everything left of the Player's judged point `J`
 *   (`scoring/judgedPoint.ts`) is final: every reading up to it has arrived,
 *   and every Beat that ended before it is committed. The line is drawn up to
 *   `J`, never past the drawn playhead (`J` is on the Song clock, the
 *   playhead at Song time minus the A/V offset), and it ends at `lostAt`
 *   while the Mic is lost.
 * - **One cell per Beat, equal to the Score.** A committed Beat is drawn from
 *   its committed value, the very value the live scorer judges, hit or miss
 *   by the scorer's own `beatHits`. The Beat containing `J` is drawn growing
 *   from its start to `J` from its readings so far (the same `beatValue`):
 *   only that cell can change, and only until `J` leaves it. Nothing left of
 *   it is ever redrawn.
 * - **Bars only inside Notes.** A hit fills its Note in at the Note's own
 *   height and thickness in the Party colour; a miss is a thin bar at the
 *   sung semitone, folded to within six semitones of the Note. Adjacent
 *   Beats on the same level merge into one bar, and every Note starts a new
 *   one, so a run of same-pitch Notes fills in as separate pills.
 * - **The head ball rides `J`**, a steady gap behind the playhead (the
 *   judged point's display delay less the A/V offset), at the level of the
 *   Beat being sung; outside Notes it alone shows the sung semitone, folded
 *   to the Note under or nearest the Beat. It shows only while that Beat is
 *   voiced, and sparkles while it hits a golden Note.
 *
 * Drawing never feeds scoring: nothing here writes the buffer or the judged
 * point. Committed Beats allocate nothing to draw; the growing Beat's value is
 * one `beatValue` call per lane per frame, and the draw list's own entries are
 * the rest. Per-lane context lives in module scratch variables (the frame is
 * single-threaded and never re-entered).
 */

import { beatAt, beatStart, type BeatGrid } from "../../clock/beats";
import type { BeatValue } from "../../generated/BeatValue";
import type { Difficulty } from "../../generated/Difficulty";
import type { Note } from "../../generated/Note";
import type { PitchBuffer } from "../../pitch/pitchBuffer";
import { valueBetween, type JudgedPoint } from "../../scoring/judgedPoint";
import { beatHits, foldedCents } from "../../scoring/scorer";
import type { PaletteKey, TokenName } from "../../theme/tokens";
import type { DrawList } from "./frame";

/** What a lane's trace reads, besides the frame's Song time. */
export interface LaneTrace {
  /** The Player's ring buffer, readings placed on Song time (#127). */
  readings: PitchBuffer;
  /**
   * The Player's judged point and committed Beat values, the live scorer's
   * own (`LiveScoring.judged`). The scoring tick and the render loop
   * (`advanceTraces`) move it; the frame only reads it.
   */
  judged: JudgedPoint;
  /** The Player's Difficulty, for the hit test. */
  difficulty: Difficulty;
  /**
   * Song time the Mic was lost, `null` while it is not. Read every frame, so
   * whoever detects the loss (and the return) sets it in place.
   */
  lostAt: number | null;
}

/**
 * Moves every lane's judged point to Song time `songTime` (the Song clock's,
 * before the A/V offset): the render loop's half of keeping it current, so a
 * frame draws up to the judged point as of that frame.
 */
export function advanceTraces(
  lanes: readonly { trace?: LaneTrace }[],
  songTime: number,
): void {
  for (const lane of lanes) {
    lane.trace?.judged.advance(songTime, lane.trace.readings);
  }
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

/** The head ball: at the judged point, at the level being sung, only while voiced. */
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

/**
 * The level sung at `pitch` (fractional MIDI) folded to `notePitch` (Note
 * pitch units, C4 = 0): the nearest semitone, moved by whole octaves to
 * within six semitones of the Note, as the scorer folds it.
 */
export function foldedLevel(pitch: number, notePitch: number): number {
  return notePitch + Math.round(foldedCents(pitch, notePitch) / 100);
}

// Module scratch: the lane being traced, and the level `levelOf` found.
let grid: BeatGrid = { gapSeconds: 0, beatsPerMinute: 1 };
let notes: readonly Note[] = [];
let index: NoteIndex = noteIndex([]);
let difficulty: Difficulty = "medium";
let playhead = 0;
let out: DrawList = [];
/** The size and styles of this lane's bars, made once per lane per frame. */
let style: PitchLineEntry = pitchLineEntry(
  0,
  "cherry",
  { laneHeight: 0, noteHeight: 0, noteOutline: 0 },
  [],
);

/** Whether the Beat `levelOf` looked at shows a level. */
let shown = false;
let levelPitch = 0;
let levelHit = false;
let levelGolden = false;

function noteAt(table: Int32Array, beat: number, outside: number): number {
  const i = beat - index.firstBeat;
  if (i < 0) return outside === -1 ? -1 : index.before;
  if (i >= table.length) return outside === -1 ? -1 : index.after;
  return table[i] ?? -1;
}

/**
 * Sets the level Beat `beat` shows with value `value`: on the Note under it,
 * a hit fills the Note, a pitch that misses is folded to it; outside Notes,
 * a pitch is folded to the Note nearest. Anything else shows nothing.
 */
function levelOf(beat: number, value: BeatValue | null) {
  shown = false;
  levelHit = false;
  levelGolden = false;
  if (!value) return;
  const under = notes[noteAt(index.under, beat, -1)];
  if (under && beatHits(under, value, difficulty)) {
    shown = true;
    levelHit = true;
    levelPitch = under.pitch;
    levelGolden = under.kind === "golden" || under.kind === "goldenRap";
    return;
  }
  if (value.kind !== "pitch") return;
  const foldTo = under ?? notes[noteAt(index.fold, beat, 0)];
  shown = true;
  levelPitch = foldTo
    ? foldedLevel(value.pitch, foldTo.pitch)
    : Math.round(value.pitch - 60);
}

/** The x of Song time `t` in lane `g`. */
function xOf(g: TraceLane, t: number): number {
  return g.playheadX + (t - playhead) * g.pixelsPerSecond;
}

/** The y of a level in lane `g`. */
function yOf(g: TraceLane, pitch: number): number {
  return g.bottom - ((pitch - g.low) / g.range) * g.inner;
}

function point(
  g: TraceLane,
  songTime: number,
  x: number,
  pitch: number,
  hit: boolean,
): TracePoint {
  return { songTime, pitch, x, y: yOf(g, pitch), hit };
}

/**
 * Draws one bar from `from` to `to` (Song time) at `pitch`. Its ends are set
 * in by half its width, except an end under the head ball (`openEnd`).
 */
function bar(
  g: TraceLane,
  from: number,
  to: number,
  pitch: number,
  hit: boolean,
  openEnd: boolean,
) {
  const tail = xOf(g, to);
  if (tail < g.notesX) return; // wholly scrolled out of view
  const inset = (hit ? style.hit.width : style.miss.width) / 2;
  let first = xOf(g, from) + inset;
  let last = openEnd ? tail : tail - inset;
  if (last < first) {
    first = (first + last) / 2;
    last = first;
  }
  out.push({
    ...style,
    points: [point(g, from, first, pitch, hit), point(g, to, last, pitch, hit)],
  });
}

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
  const { judged, readings } = trace;
  const lost = trace.lostAt !== null && trace.lostAt <= songTime;
  // Drawn up to the judged point, never past the playhead, never past a loss.
  let j = Math.min(judged.at, songTime);
  if (trace.lostAt !== null) j = Math.min(j, trace.lostAt);
  if (!Number.isFinite(j)) return;
  grid = songGrid;
  notes = voiceNotes;
  index = voiceIndex;
  difficulty = trace.difficulty;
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
  const threshold = judged.micThresholdDbfs;

  // The head ball: the level of the Beat containing J, from its readings so
  // far; just after a Beat starts, before any has arrived, the Beat before.
  const current = beatAt(grid, j);
  const currentStart = beatStart(grid, current);
  const currentValue =
    judged.valueOf(current) ??
    valueBetween(readings, currentStart, j, threshold);
  const ballBeat = currentValue ? current : current - 1;
  levelOf(
    ballBeat,
    currentValue ??
      judged.valueOf(ballBeat) ??
      valueBetween(
        readings,
        beatStart(grid, ballBeat),
        currentStart,
        threshold,
      ),
  );
  const ball = !lost && shown;
  const ballPitch = levelPitch;
  const ballGolden = levelHit && levelGolden;

  // The bars: Note by Note, Beat by Beat, up to J.
  const left = songTime - (g.playheadX - g.notesX) / g.pixelsPerSecond;
  for (const note of notes) {
    // Notes keep file order and are never re-sorted, so check each.
    const noteEnd = note.start + span(note);
    if (beatStart(grid, note.start) >= j) continue;
    if (beatStart(grid, noteEnd) <= left) continue;
    let open = false;
    let from = 0;
    let to = 0;
    let pitch = 0;
    let hit = false;
    for (let b = note.start; b < noteEnd; b++) {
      const start = beatStart(grid, b);
      if (start >= j) break;
      const end = Math.min(beatStart(grid, b + 1), j);
      if (end <= left) continue;
      levelOf(
        b,
        b === current
          ? currentValue
          : (judged.valueOf(b) ??
              valueBetween(readings, start, end, threshold)),
      );
      if (open && shown && levelPitch === pitch && levelHit === hit) {
        to = end;
        continue;
      }
      if (open) bar(g, from, to, pitch, hit, false);
      open = shown;
      from = start;
      to = end;
      pitch = levelPitch;
      hit = levelHit;
    }
    if (open) bar(g, from, to, pitch, hit, ball && to === j);
  }

  if (ball) {
    const x = xOf(g, j);
    if (x >= g.notesX) {
      const narrow = g.height < NARROW_LANE;
      list.push({
        type: "headBall",
        lane: g.lane,
        x,
        y: yOf(g, ballPitch),
        pitch: ballPitch,
        radius: narrow ? 11 : 14,
        colour: g.colour,
        rim: "--color-white",
        rimWidth: 3,
        squash: g.bounce ? headBallSquash(songTime, g.lane) : ROUND,
        golden: ballGolden,
      } satisfies HeadBallEntry);
    }
  }
  out = [];
}
