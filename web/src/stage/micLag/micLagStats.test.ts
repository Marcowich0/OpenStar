// The mic lag readout's figures, from a judged point and Pitch buffer fed as
// the scoring tick feeds them: readings every 10 ms of Song time, each
// arriving some time after it was sung, the point advanced every frame.

import { describe, expect, it } from "vitest";

import { PitchBuffer } from "../../pitch/pitchBuffer";
import { JUDGED_POINT, JudgedPoint } from "../../scoring/judgedPoint";
import { MIC_LAG, MicLagSampler } from "./micLagStats";

const FRAME = 1 / 60;

function setup(micDelayMs = 0) {
  const judged = new JudgedPoint({
    grid: { gapSeconds: 0, beatsPerMinute: 240 },
    range: { firstBeat: 0, lastBeat: 400 },
    micThresholdDbfs: -40,
    micDelayMs,
  });
  const buffer = new PitchBuffer(4000);
  const sampler = new MicLagSampler();
  let next = 0;
  /** Song time and Stage time (ms) run together from 0. */
  const play = (
    from: number,
    to: number,
    late: (sung: number) => number,
    skip: (sung: number) => boolean = () => false,
  ) => {
    for (let t = from; t <= to + 1e-9; t += FRAME) {
      for (; ; next++) {
        const sung = next / 100;
        if (sung + late(sung) > t) break;
        if (skip(sung)) continue;
        buffer.push(
          { captureMs: sung * 1000, pitch: 60, clarity: 0.9, loudness: -20 },
          sung,
        );
      }
      judged.advance(t, buffer);
      sampler.sample(t * 1000, judged);
    }
  };
  return { judged, buffer, sampler, play };
}

describe("the mic lag figures", () => {
  it("read the display delay, the measured lateness, the Mic delay, the rate and the gaps", () => {
    const { judged, buffer, sampler, play } = setup(60);
    play(0, 3, () => 0.1);
    const figures = sampler.figures(3000, judged, buffer);
    // The display delay is the judged point's own.
    expect(figures.lineDelayMs).toBe(judged.delay * 1000);
    expect(figures.lineDelayMs).toBeGreaterThanOrEqual(
      100 + JUDGED_POINT.marginSeconds * 1000,
    );
    // 100 ms late, plus up to a reading's 10 ms as a frame finds it.
    expect(figures.lateMs.p50).toBeGreaterThanOrEqual(100 - 1e-6);
    expect(figures.lateMs.max).toBeLessThanOrEqual(110 + 1e-6);
    expect(figures.micDelayMs).toBe(60);
    expect(figures.readingsPerSecond).toBe(100);
    expect(figures.longestGapMs).toBeCloseTo(10, 6);
  });

  it("show a late stretch in p95 and the most, and missing readings as a gap", () => {
    const { judged, buffer, sampler, play } = setup();
    play(0, 2, () => 0.05);
    // Half a second 250 ms late, and 80 ms of readings that never came.
    play(
      2 + FRAME,
      4,
      (sung) => (sung >= 2.5 && sung < 3 ? 0.25 : 0.05),
      (sung) => sung >= 3.5 && sung < 3.58,
    );
    const figures = sampler.figures(4000, judged, buffer);
    expect(figures.lateMs.p50).toBeLessThan(70);
    expect(figures.lateMs.max).toBeGreaterThan(250);
    expect(figures.lateMs.p95).toBeGreaterThan(200);
    expect(figures.lineDelayMs).toBeGreaterThan(250);
    expect(figures.longestGapMs).toBeCloseTo(90, 6);
    // The last second up to the newest reading misses those 8.
    expect(figures.readingsPerSecond).toBe(92);
  });

  it("keep only the last window, and nothing for an update that measured nothing", () => {
    const { judged, buffer, sampler, play } = setup();
    play(0, 1, () => 0.1);
    // Long after the last sample: no lateness to show.
    const later = 1000 + MIC_LAG.windowMs + 1;
    const stale = sampler.figures(later, judged, buffer);
    expect(stale.lateMs).toEqual({ p50: null, p95: null, max: null });
    // A skip: the point measures nothing until readings from after it come.
    judged.advance(10, buffer);
    sampler.sample(later + 10, judged);
    expect(sampler.figures(later + 20, judged, buffer).lateMs.max).toBeNull();
  });

  it("show no readings for an empty buffer or none", () => {
    const { judged, sampler } = setup();
    for (const buffer of [new PitchBuffer(10), undefined]) {
      const figures = sampler.figures(0, judged, buffer);
      expect(figures.readingsPerSecond).toBe(0);
      expect(figures.longestGapMs).toBeNull();
    }
  });
});
