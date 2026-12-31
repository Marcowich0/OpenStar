import { describe, expect, it } from "vitest";

import { laneLayout } from "../stage/sing/laneLayout";
import { pitchBufferCapacity } from "./pitchCapacity";

// beatsPerMinute 240 → one Beat lasts 0.25 s.
const grid = { gapSeconds: 0, beatsPerMinute: 240 };

describe("Pitch buffer capacity", () => {
  it("covers one lane's drawable past and the A/V offset at 200 readings a second, doubled", () => {
    // One column: (600 − 320) px / 420 px/s behind the playhead = 0.6667 s,
    // plus 1 s for the A/V offset = 1.6667 s → × 200 × 2 = 666.7 → 667.
    expect(pitchBufferCapacity(grid, laneLayout(1))).toBe(667);
  });

  it("follows the lane that shows the most past time", () => {
    // Two columns show 170 px at 420 × 34 / 44 px/s = 0.5238 s, the
    // one-column part is not used: 0.5238 + 1 = 1.5238 s → 609.5 → 610. The
    // Beats are short, so the uncommitted window (1.45 s) stays under it.
    const quick = { gapSeconds: 0, beatsPerMinute: 1200 };
    expect(pitchBufferCapacity(quick, laneLayout(6))).toBe(610);
  });

  it("draws the same past time whatever the BPM", () => {
    const slow = { gapSeconds: 0, beatsPerMinute: 240 };
    const fast = { gapSeconds: 0, beatsPerMinute: 1200 };
    expect(pitchBufferCapacity(slow, laneLayout(1))).toBe(667);
    expect(pitchBufferCapacity(fast, laneLayout(1))).toBe(667);
  });

  it("grows for a slower Note speed", () => {
    // 280 px / 315 px/s = 0.8889 s + 1 s = 1.8889 s → 755.6 → 756.
    expect(pitchBufferCapacity(grid, laneLayout(1, "slow"))).toBe(756);
  });

  it("still covers the judged point's uncommitted window with no lanes", () => {
    // One Beat (0.25 s) + 1 s Mic delay + 0.4 s trip = 1.65 s → 660.
    expect(pitchBufferCapacity(grid, laneLayout(0))).toBe(660);
  });

  it("scales the uncommitted window with the Beat length", () => {
    // One Beat lasts 6 s: 6 + 1.4 = 7.4 s → 2960.
    const glacial = { gapSeconds: 0, beatsPerMinute: 10 };
    expect(pitchBufferCapacity(glacial, laneLayout(0))).toBe(2960);
  });
});
