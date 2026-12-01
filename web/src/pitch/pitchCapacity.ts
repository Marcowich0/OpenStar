/**
 * How many readings each Player's Pitch buffer holds, fixed when the sing
 * screen starts a Song.
 *
 * A buffer must hold every reading a lane can still draw and every reading the
 * judged point has not yet committed (ADR 0009). Both windows end at the
 * newest reading, so the longer of the two decides.
 */

import type { BeatGrid } from "../clock/beats";
import { SCORING } from "../scoring/constants";
import type { LaneLayout } from "../stage/sing/laneLayout";

/**
 * Pitch readings a Mic sends per second, at most: a Local mic reads every
 * 5 ms (a Phone every 10 ms, about 92 a second measured; ADR 0011).
 */
export const READINGS_PER_SECOND = 200;
/** Headroom over the computed window: bursts, a faster Mic, rounding. */
const MARGIN = 2;
/**
 * The drawn past moves back by the A/V offset (`songTime() − avOffset`), so
 * the lanes may need this much more Song time than their width shows.
 */
const AV_OFFSET_ALLOWANCE_SECONDS = 1;
/**
 * The longest Mic delay the judged point waits out: Calibration measures up
 * to about 450 ms (a Phone through a TV, soundbar or Bluetooth).
 */
const MAX_MIC_DELAY_SECONDS = 0.5;

/** The capacity for a Song with Beat grid `grid` drawn in `lanes`. */
export function pitchBufferCapacity(grid: BeatGrid, lanes: LaneLayout): number {
  const beatSeconds = 60 / grid.beatsPerMinute;
  let pastSeconds = 0;
  for (const lane of lanes) {
    pastSeconds = Math.max(
      pastSeconds,
      (lane.playheadX - lane.notesX) / lane.pixelsPerSecond,
    );
  }
  const drawnSeconds =
    lanes.length === 0 ? 0 : pastSeconds + AV_OFFSET_ALLOWANCE_SECONDS;
  // A Beat is committed once the judged point passes its end, and the judged
  // point trails the newest reading by at most its cap: the Mic delay plus
  // the longest trip.
  const uncommittedSeconds =
    beatSeconds + MAX_MIC_DELAY_SECONDS + SCORING.maxTripMs / 1000;
  const seconds = Math.max(drawnSeconds, uncommittedSeconds);
  // Less a hair, so a whole count off by floating point (0.85 × 200) stays put.
  return Math.ceil(seconds * READINGS_PER_SECOND * MARGIN - 1e-9);
}
