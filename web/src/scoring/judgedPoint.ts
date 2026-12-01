/**
 * The judged point (ADR 0009, "what you see is what you score"): for one
 * Player, the Song time up to which every Pitch reading has arrived, and the
 * Beat values committed up to it. The live scorer judges exactly these
 * values, and the pitch line draws exactly these values, so the two cannot
 * disagree.
 *
 * A Mic's readings reach the Stage in order (200 a second from a Local mic
 * or Mic bridge, 100 from a Phone; ADR 0011), voiced or
 * not, so the newest arrived reading's Song time (the watermark,
 * `PitchBuffer.newestSongTime()`) says how far every reading is in. How far
 * the watermark trails Song time (the lateness: the Mic delay plus the
 * reading's trip) is measured on the Song clock, the one the readings are
 * placed on; the A/V offset never enters here.
 *
 * - **Display delay `delay`.** The most lateness seen over the last
 *   `windowSeconds`, plus `marginSeconds`. It rises at once and falls back
 *   slowly (`decayPerSecond`, faster only when far above: `catchUpPerSecond`
 *   of the excess), so a change in speed never shows.
 * - **Judged point `at`.** `min(songTime − delay, watermark)`: it moves at
 *   Song speed, a steady `delay` behind Song time, and holds only when the
 *   readings truly stall. It never runs more than `capSeconds` (the Mic delay
 *   plus `SCORING.maxTripMs`) behind Song time, so a stalled or lost Mic
 *   cannot freeze scoring: past the cap its Beats are committed without the
 *   readings still to come, and the lost-Mic rule takes over. It never moves
 *   back, except on `reset`.
 * - **Committed Beats.** Each Beat of the range whose end is at or before
 *   the judged point is committed once, in order: its value is `beatValue`
 *   over the readings in its span (no voice for a Beat the lost-Mic rule
 *   marked), stored, and never revisited.
 *
 * Both the live scoring tick and the sing screen's render loop advance it
 * with the Song time they read; advancing is idempotent for a Song time
 * already seen, so whichever comes first in a frame commits. Advancing
 * allocates nothing besides the committed values themselves.
 */

import { beatStart, type BeatGrid } from "../clock/beats";
import type { BeatValue } from "../generated/BeatValue";
import type { PitchBuffer, PitchReadingVisitor } from "../pitch/pitchBuffer";
import { beatValue, type BeatReading } from "./beatValues";
import { SCORING } from "./constants";
import type { BeatRange } from "./scorer";

/** The judged point's tuning, in seconds of Song time. */
export const JUDGED_POINT = {
  /** The display delay covers the most lateness seen over this long. */
  windowSeconds: 2,
  /** Added to that, so a reading arriving on time never holds the point. */
  marginSeconds: 0.005,
  /** The display delay falls back at this rate (2 %: never seen)… */
  decayPerSecond: 0.02,
  /** …or this share of its excess per second, when that is faster. */
  catchUpPerSecond: 0.5,
  /**
   * Song time moving more than this between two updates (a skip, a Restart,
   * a stalled tab) is a jump: lateness is measured afresh after it.
   */
  jumpSeconds: 0.25,
} as const;

/** How many buckets the lateness window keeps (`windowSeconds` of them). */
const BUCKETS = 20;
const BUCKET_SECONDS = JUDGED_POINT.windowSeconds / BUCKETS;

const NO_VOICE: BeatValue = { kind: "noVoice" };

/**
 * How far (ms of Song time) the judged point may trail Song time for a Mic
 * with Mic delay `micDelayMs`: the delay (never less than 0) plus
 * `SCORING.maxTripMs`. A reading whose trip to the Stage takes longer may
 * miss its Beat; at most this long after a Beat's end, it is scored.
 */
export function judgedPointCapMs(micDelayMs: number): number {
  return Math.max(0, micDelayMs) + SCORING.maxTripMs;
}

export interface JudgedPointOptions {
  /** `#GAP` and `#BPM`. */
  grid: BeatGrid;
  /** The Beats to commit, both ends included (the scorer's range). */
  range: BeatRange;
  /** The Mic's effective Mic threshold, fixed from Start (dBFS). */
  micThresholdDbfs: number;
  /** The Mic delay that places the Player's readings, ms. */
  micDelayMs: number;
}

// Gathering one span's readings for `beatValue`, without allocating once the
// pool has grown to a Beat's worth. Single-threaded and never re-entered.
const pool: BeatReading[] = [];
const gathered: BeatReading[] = [];
let spanEnd = 0;
const gather: PitchReadingVisitor = (songTime, pitch, clarity, loudness) => {
  if (songTime >= spanEnd) return;
  let reading = pool[gathered.length];
  if (!reading) {
    reading = { songTime, pitch, clarity, loudness };
    pool.push(reading);
  } else {
    reading.songTime = songTime;
    reading.pitch = pitch;
    reading.clarity = clarity;
    reading.loudness = loudness;
  }
  gathered.push(reading);
};

/**
 * The Beat value of the readings in `buffer` placed in `[from, to)`, by the
 * scorer's own `beatValue`; `null` when there are none. The pitch line reads
 * the Beat still being sung with it, and commits use it for whole Beats.
 */
export function valueBetween(
  buffer: PitchBuffer,
  from: number,
  to: number,
  micThresholdDbfs: number,
): BeatValue | null {
  gathered.length = 0;
  spanEnd = to;
  buffer.forEachFrom(from, gather);
  return gathered.length === 0 ? null : beatValue(gathered, micThresholdDbfs);
}

export class JudgedPoint {
  readonly grid: BeatGrid;
  readonly range: BeatRange;
  readonly micThresholdDbfs: number;
  /** The Mic delay that places the Player's readings, ms. */
  readonly micDelayMs: number;
  /** The most the judged point trails Song time, seconds. */
  readonly capSeconds: number;
  /** The judged point: Song time; −∞ before the first update. */
  at = -Infinity;
  /** The display delay, seconds; 0 until a lateness is measured. */
  delay = 0;
  /**
   * The lateness the last update measured (Song time less the watermark,
   * at most `capSeconds`), seconds; `null` when it had no reading from
   * after the latest jump. The mic lag readout samples it
   * (`stage/micLag/micLagStats.ts`).
   */
  lateness: number | null = null;
  /** The next Beat to commit. */
  next: number;
  /** The committed values, Beat `range.firstBeat + i` at `i`. */
  readonly values: BeatValue[] = [];
  /** 1 where the lost-Mic rule makes a Beat of the range no voice. */
  private readonly lostBeats: Uint8Array;
  /** The Song time of the previous update, `null` before the first. */
  private last: number | null = null;
  /** Readings placed before this are from before the latest jump. */
  private since = -Infinity;
  // The lateness window: the most per bucket of `BUCKET_SECONDS`.
  private readonly bucketIds = new Float64Array(BUCKETS).fill(NaN);
  private readonly bucketMost = new Float64Array(BUCKETS);

  constructor(options: JudgedPointOptions) {
    this.grid = options.grid;
    this.range = { ...options.range };
    this.micThresholdDbfs = options.micThresholdDbfs;
    this.micDelayMs = options.micDelayMs;
    this.capSeconds = judgedPointCapMs(options.micDelayMs) / 1000;
    this.next = this.range.firstBeat;
    this.lostBeats = new Uint8Array(
      Math.max(this.range.lastBeat - this.range.firstBeat + 1, 0),
    );
  }

  /**
   * Moves the judged point to Song time `songTime` with the readings in
   * `buffer` (none: no readings), then commits every Beat it has passed.
   */
  advance(songTime: number, buffer: PitchBuffer | undefined): void {
    const last = this.last;
    const step = last === null ? 0 : songTime - last;
    if (last === null || Math.abs(step) > JUDGED_POINT.jumpSeconds) {
      // A jump: what was measured before says nothing about after.
      this.bucketIds.fill(NaN);
      this.delay = 0;
      this.since = last === null ? -Infinity : songTime;
    }
    if (last === null || step >= 0) this.last = songTime;
    const watermark = buffer?.newestSongTime() ?? null;
    const fresh = watermark !== null && watermark >= this.since;
    if (fresh) {
      const lateness = Math.min(
        Math.max(songTime - watermark, 0),
        this.capSeconds,
      );
      this.lateness = lateness;
      this.measure(songTime, lateness, Math.max(step, 0));
    } else {
      this.lateness = null;
    }
    const sung = fresh ? Math.min(songTime - this.delay, watermark) : -Infinity;
    this.at = Math.max(this.at, sung, songTime - this.capSeconds);
    this.commit(buffer);
  }

  /** The Song time of the latest update; `null` before the first. */
  get updatedAt(): number | null {
    return this.last;
  }

  /** The committed value of Beat `beat`; `undefined` until it is committed. */
  valueOf(beat: number): BeatValue | undefined {
    if (beat >= this.next) return undefined;
    return this.values[beat - this.range.firstBeat];
  }

  /** The lost-Mic rule: Beats `from` to `to` (inclusive) are no voice. */
  markLost(from: number, to: number): void {
    const { firstBeat, lastBeat } = this.range;
    for (let b = Math.max(from, firstBeat); b <= Math.min(to, lastBeat); b++) {
      this.lostBeats[b - firstBeat] = 1;
    }
  }

  /** Restart: forgets every committed value, mark and measurement. */
  reset(): void {
    this.at = -Infinity;
    this.delay = 0;
    this.lateness = null;
    this.next = this.range.firstBeat;
    this.values.length = 0;
    this.lostBeats.fill(0);
    this.last = null;
    this.since = -Infinity;
    this.bucketIds.fill(NaN);
  }

  /** Takes lateness `lateness` at `songTime`, `step` after the last update. */
  private measure(songTime: number, lateness: number, step: number) {
    const id = Math.floor(songTime / BUCKET_SECONDS);
    const slot = ((id % BUCKETS) + BUCKETS) % BUCKETS;
    if (this.bucketIds[slot] !== id) {
      this.bucketIds[slot] = id;
      this.bucketMost[slot] = lateness;
    } else if (lateness > (this.bucketMost[slot] ?? 0)) {
      this.bucketMost[slot] = lateness;
    }
    let most = 0;
    for (let i = 0; i < BUCKETS; i++) {
      const bucket = this.bucketIds[i] ?? NaN;
      if (bucket > id - BUCKETS && bucket <= id) {
        most = Math.max(most, this.bucketMost[i] ?? 0);
      }
    }
    const target = Math.min(most + JUDGED_POINT.marginSeconds, this.capSeconds);
    if (target >= this.delay) {
      this.delay = target;
    } else {
      const rate = Math.max(
        JUDGED_POINT.decayPerSecond,
        (this.delay - target) * JUDGED_POINT.catchUpPerSecond,
      );
      this.delay = Math.max(target, this.delay - rate * step);
    }
  }

  private commit(buffer: PitchBuffer | undefined) {
    const { firstBeat, lastBeat } = this.range;
    for (
      ;
      this.next <= lastBeat && beatStart(this.grid, this.next + 1) <= this.at;
      this.next++
    ) {
      const beat = this.next;
      const value =
        this.lostBeats[beat - firstBeat] === 1 || !buffer
          ? NO_VOICE
          : (valueBetween(
              buffer,
              beatStart(this.grid, beat),
              beatStart(this.grid, beat + 1),
              this.micThresholdDbfs,
            ) ?? NO_VOICE);
      this.values.push(value);
    }
  }
}
