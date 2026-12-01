/**
 * The mic lag readout's figures for one seated Player (Stage option "Show
 * mic lag"), read from the Player's judged point (ADR 0009) and Pitch
 * buffer: nothing here estimates a lag of its own.
 *
 * - **Line delay.** The judged point's display delay: how far the pitch line
 *   and the head ball trail Song time.
 * - **Late.** The lateness the judged point measured (Song time less the
 *   newest arrived reading's, so the Mic delay plus the reading's trip),
 *   sampled once per judged-point update, as p50, p95 and the most over the
 *   last `MIC_LAG.windowMs` of Stage time. The display delay follows the
 *   most of it.
 * - **Mic delay.** The one placing the Player's readings, fixed at Start.
 * - **Readings a second and the longest gap.** From the Pitch buffer: the
 *   readings placed in the last second of Song time up to the newest, and
 *   the longest time between two readings' captures over the window. A gap
 *   here is readings that never came (or were dropped); readings that came
 *   late in a bunch show in Late instead.
 *
 * Sampling allocates nothing; `figures` is read a couple of times a second.
 */

import type { PitchBuffer, PitchReadingVisitor } from "../../pitch/pitchBuffer";
import { spreadOf, type Spread } from "../../pitch/capture/micDiagnostics";
import type { JudgedPoint } from "../../scoring/judgedPoint";

export const MIC_LAG = {
  /** How far back Late and the longest gap look, ms. */
  windowMs: 2000,
  /** How often the readout shows new figures, ms. */
  refreshMs: 500,
} as const;

/** Far more than two seconds of updates at 144 frames a second. */
const CAPACITY = 512;

export interface MicLagFigures {
  /** The judged point's display delay, ms. */
  lineDelayMs: number;
  /** The judged point's measured lateness over the window, ms. */
  lateMs: Spread;
  /** The Mic delay placing the readings, ms. */
  micDelayMs: number;
  /** Readings placed in the last second of Song time. */
  readingsPerSecond: number;
  /** The longest time between two readings' captures in the window, ms. */
  longestGapMs: number | null;
}

// Walking a buffer's recent readings without allocating: module state, as
// the judged point's gathering does. Single-threaded and never re-entered.
let newest = 0;
let count = 0;
let previousCapture = Number.NaN;
let gap = Number.NEGATIVE_INFINITY;
const visit: PitchReadingVisitor = (songTime, _p, _c, _l, captureMs) => {
  if (songTime > newest - 1) count += 1;
  if (!Number.isNaN(previousCapture))
    gap = Math.max(gap, captureMs - previousCapture);
  previousCapture = captureMs;
};

/** One Player's samples of the judged point's lateness. */
export class MicLagSampler {
  private readonly at = new Float64Array(CAPACITY);
  private readonly lateMs = new Float64Array(CAPACITY);
  private next = 0;
  private count = 0;
  /** The judged point's Song time at the last sample. */
  private sampled: number | null = null;

  /**
   * Takes the lateness `judged` measured at its latest update, at Stage
   * time `nowMs`: once per update, none when it measured none.
   */
  sample(nowMs: number, judged: JudgedPoint): void {
    const updatedAt = judged.updatedAt;
    if (updatedAt === null || updatedAt === this.sampled) return;
    this.sampled = updatedAt;
    if (judged.lateness === null) return;
    this.at[this.next] = nowMs;
    this.lateMs[this.next] = judged.lateness * 1000;
    this.next = (this.next + 1) % CAPACITY;
    this.count = Math.min(this.count + 1, CAPACITY);
  }

  /** The figures at Stage time `nowMs`. */
  figures(
    nowMs: number,
    judged: JudgedPoint,
    buffer: PitchBuffer | undefined,
  ): MicLagFigures {
    const late: number[] = [];
    for (let i = 0; i < this.count; i++) {
      const slot = (this.next - 1 - i + CAPACITY) % CAPACITY;
      const at = this.at[slot] ?? 0;
      if (at <= nowMs - MIC_LAG.windowMs) break;
      if (at <= nowMs) late.push(this.lateMs[slot] ?? 0);
    }
    const watermark = buffer?.newestSongTime() ?? null;
    newest = watermark ?? 0;
    count = 0;
    previousCapture = Number.NaN;
    gap = Number.NEGATIVE_INFINITY;
    if (buffer && watermark !== null) {
      buffer.forEachFrom(watermark - MIC_LAG.windowMs / 1000, visit);
    }
    return {
      lineDelayMs: judged.delay * 1000,
      lateMs: spreadOf(late),
      micDelayMs: judged.micDelayMs,
      readingsPerSecond: count,
      longestGapMs: gap === Number.NEGATIVE_INFINITY ? null : gap,
    };
  }
}
