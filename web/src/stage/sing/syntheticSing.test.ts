import { describe, expect, it } from "vitest";

import { SING_TEST_CASES } from "../../singTest/search";
import { frame } from "./frame";
import { laneLayout } from "./laneLayout";
import { advanceTraces } from "./pitchTrace";
import { singLayout } from "./singLook";
import { syntheticSing } from "./syntheticSing";

describe("syntheticSing", () => {
  it.each([
    ["one", 1, [0]],
    ["four", 4, [0, 0, 0, 0]],
    ["eight", 8, [0, 0, 0, 0, 0, 0, 0, 0]],
    ["duet", 2, [0, 1]],
    ["noVideo", 2, [0, 0]],
  ] as const)(
    "case %s has %i lanes singing Voices %j",
    (name, lanes, voices) => {
      const state = syntheticSing(name);
      expect(state.lanes.map((l) => l.voice)).toEqual(voices);
      expect(state.lanes).toHaveLength(lanes);
      expect(new Set(state.lanes.map((l) => l.colour)).size).toBe(lanes);
    },
  );

  it.each(SING_TEST_CASES)(
    "case %s has a confetti burst in flight over the first lane header, in its colour",
    (name) => {
      const state = syntheticSing(name);
      const rect = laneLayout(state.lanes.length)[0];
      const particles = frame(state, 6, laneLayout(state.lanes.length)).filter(
        (e) => e.type === "particle",
      );
      expect(particles).toHaveLength(30);
      expect(particles.some((p) => p.colour === state.lanes[0]?.colour)).toBe(
        true,
      );
      // Thrown up from the header's centre, so all are above it by now.
      const centreY = (rect?.y ?? 0) + (rect?.height ?? 0) / 2;
      for (const p of particles) expect(p.y).toBeLessThan(centreY);
      // The same burst every time: the screenshots compare exactly.
      expect(
        frame(syntheticSing(name), 6, laneLayout(state.lanes.length)),
      ).toEqual(frame(state, 6, laneLayout(state.lanes.length)));
    },
  );

  it("takes a Lyric size, and bursts its confetti from the moved first lane header", () => {
    const state = syntheticSing("four", "xl");
    expect(state.look?.lyricSize).toBe("xl");
    const rect = singLayout(state)[0];
    expect(rect?.y).toBeLessThan(laneLayout(4)[0]?.y ?? 0);
    const centreY = (rect?.y ?? 0) + (rect?.height ?? 0) / 2;
    const particles = frame(state, 6, singLayout(state)).filter(
      (e) => e.type === "particle",
    );
    // Thrown up from the moved header's centre, not far below it.
    for (const p of particles) {
      expect(p.y).toBeLessThan(centreY);
      expect(p.y).toBeGreaterThan(centreY - 200);
    }
  });

  it.each(SING_TEST_CASES)(
    "case %s pops a settled Perfect! beside the first lane header, and Great! beside the second where there is one",
    (name) => {
      const state = syntheticSing(name);
      const ratings = frame(state, 6, laneLayout(state.lanes.length)).filter(
        (e) => e.type === "lineRating",
      );
      expect(ratings[0]).toMatchObject({
        lane: 0,
        word: "sing.lineRating.perfect",
        scale: 1,
        alpha: 1,
      });
      if (state.lanes.length > 1) {
        expect(ratings[1]).toMatchObject({
          lane: 1,
          word: "sing.lineRating.great",
        });
      }
      expect(ratings).toHaveLength(Math.min(2, state.lanes.length));
    },
  );

  it("draws the blobs only in the no-video case, moving but caught at the frozen time; the others keep the tile backdrop", () => {
    for (const name of SING_TEST_CASES) {
      expect(syntheticSing(name).background, name).toEqual(
        name === "noVideo" ? { kind: "blobs", still: false } : undefined,
      );
    }
  });

  it("covers every case the test entry accepts", () => {
    for (const name of SING_TEST_CASES)
      expect(syntheticSing(name).lanes.length).toBeGreaterThan(0);
  });

  it("shows every Note kind, a passed Note and a Note on the playhead at the default time", () => {
    const state = syntheticSing("one");
    const pills = frame(state, 6, laneLayout(1)).filter(
      (e) => e.type === "pill",
    );
    expect(new Set(pills.map((p) => p.kind))).toEqual(
      new Set(["normal", "golden", "rap", "goldenRap", "freestyle"]),
    );
    expect(pills.some((p) => p.passed)).toBe(true);
    expect(pills.some((p) => p.x === 600)).toBe(true);
  });

  it("shows a golden star and a shimmer in the one-Player case at the default time", () => {
    const pills = frame(syntheticSing("one"), 6, laneLayout(1)).filter(
      (e) => e.type === "pill",
    );
    expect(pills.some((p) => p.star !== null)).toBe(true);
    // A band part-way across its pill, so the screenshot shows it.
    expect(
      pills.some(
        (p) =>
          p.shimmer !== null &&
          p.shimmer.x > p.x &&
          p.shimmer.x + p.shimmer.width < p.x + p.width,
      ),
    ).toBe(true);
  });

  it("names a made-up Player in every lane, one of them a Guest, with a running Score", () => {
    for (const name of SING_TEST_CASES) {
      const lanes = syntheticSing(name).lanes;
      for (const lane of lanes) {
        expect(lane.player?.name).toBeTruthy();
        expect(lane.player?.score).toBeGreaterThanOrEqual(0);
      }
      if (lanes.length > 1) {
        expect(lanes.filter((l) => l.player?.guest)).toHaveLength(1);
      }
    }
  });

  it("uses placeholder lyrics only", () => {
    for (const voice of syntheticSing("duet").voices) {
      for (const note of voice.notes) expect(note.text.trim()).toBe("la");
    }
  });

  it("gives every lane a pitch line up to the judged point, with hits, misses and a head ball, at the default time", () => {
    const state = syntheticSing("one");
    advanceTraces(state.lanes, 6);
    const list = frame(state, 6, laneLayout(1));
    const points = list.flatMap((e) =>
      e.type === "pitchLine" ? e.points : [],
    );
    expect(points.some((p) => p.hit)).toBe(true);
    expect(points.some((p) => !p.hit)).toBe(true);
    // The readings end at 5.85 s: the judged point is 5 ms behind them, and
    // the head ball rides it, a steady gap behind the playhead.
    const ball = list.find((e) => e.type === "headBall");
    const lane = laneLayout(1)[0];
    expect(ball?.x).toBeCloseTo(600 - 0.155 * (lane?.pixelsPerSecond ?? 0), 6);
    for (const p of points) expect(p.x).toBeLessThanOrEqual(ball?.x ?? 0);
    // The unvoiced Beat breaks the line.
    expect(list.filter((e) => e.type === "pitchLine").length).toBeGreaterThan(
      1,
    );
    expect(list.filter((e) => e.type === "headBall")).toHaveLength(1);
  });

  it("shows a lost lane in the four-Player case", () => {
    const state = syntheticSing("four");
    advanceTraces(state.lanes, 6);
    const list = frame(state, 6, laneLayout(4));
    const lanes = list.filter((e) => e.type === "lane");
    expect(lanes.map((l) => l.lost !== null)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(list.filter((e) => e.type === "headBall")).toHaveLength(3);
  });
});
