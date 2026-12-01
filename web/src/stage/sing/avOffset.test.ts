// The A/V offset (#161) at a frozen `songTime()`: everything drawn against
// Song time is drawn at `songTime() − A/V offset`, all by the same amount.
// The video is never in the draw list; `songTimeReaders.test.ts` checks that
// nothing but the drawing reads the offset.

import { describe, expect, it } from "vitest";

import type { DrawList, LyricEntry, PillEntry } from "./frame";
import { laneLayout } from "./laneLayout";
import { createRenderLoop } from "./renderLoop";
import { syntheticSing } from "./syntheticSing";

/** Frozen Song time: Beat 42 of the synthetic Song (an eighth of a second per Beat). */
const SONG_TIME = 6;
/** +120 ms: the sound reaches the room 120 ms after the picture. */
const OFFSET = 0.12;
const lane = laneLayout(1)[0];
if (!lane) throw new Error("no lane");
/** The lane scrolls this fast whatever the BPM. */
const pixelsPerSecond = lane.pixelsPerSecond;

/** The draw list the render loop paints at a frozen `songTime()` and offset. */
function drawnAt(songTime: number, avOffset: number): DrawList {
  const state = syntheticSing("one");
  let list: DrawList = [];
  createRenderLoop({
    clock: () => ({ songTime: () => songTime }),
    avOffset: () => avOffset,
    state: () => state,
    paint: (painted) => {
      list = painted;
    },
    requestFrame: () => 0,
    cancelFrame: () => {},
  }).step();
  return list;
}

function only<T extends DrawList[number]["type"]>(list: DrawList, type: T) {
  return list.filter((e) => e.type === type) as Extract<
    DrawList[number],
    { type: T }
  >[];
}

describe("drawing with an A/V offset", () => {
  const still = drawnAt(SONG_TIME, 0);
  const shifted = drawnAt(SONG_TIME, OFFSET);

  it("moves every Note right by the offset's worth of scrolling", () => {
    const before = only(still, "pill");
    const after = only(shifted, "pill");
    const byStart = new Map<number, PillEntry>(
      after.map((p) => [p.note.start, p]),
    );
    const common = before.filter((p) => byStart.has(p.note.start));
    expect(common.length).toBeGreaterThan(3);
    for (const pill of common) {
      expect(byStart.get(pill.note.start)?.x).toBeCloseTo(
        pill.x + OFFSET * pixelsPerSecond,
        6,
      );
    }
  });

  it("keeps the playhead where it is, at the shifted Song time: the Note at Beat 42 starts just after it", () => {
    const [playhead] = only(shifted, "playhead");
    expect(playhead?.x).toBe(only(still, "playhead")[0]?.x);
    // At 0 the Note at Beat 42 (6 s) starts on the playhead; 120 ms behind,
    // it is 120 ms of scrolling to the right of it.
    const onBeat42 = only(shifted, "pill").find((p) => p.note.start === 42);
    expect(onBeat42?.x).toBeCloseTo(
      (playhead?.x ?? 0) + OFFSET * pixelsPerSecond,
      6,
    );
    expect(only(still, "pill").find((p) => p.note.start === 42)?.x).toBe(
      playhead?.x,
    );
  });

  it("fills the lyric as at the shifted time", () => {
    // Beat 42 is a 2-Beat Note: at 6 s it has just started; at 5.88 s the
    // Note before it (Beats 38–41, golden) is still the current one, fully sung.
    const [atZero] = only(still, "lyric");
    const [behind] = only(shifted, "lyric");
    expect(atZero).toMatchObject({ note: 2, fraction: 0, singing: true });
    expect(behind).toMatchObject({ note: 1, fraction: 1, singing: false });

    // The golden Note at Beat 48 starts at 6.75 s and lasts 0.5 s: 0.31 s
    // into it at 0, 0.19 s at 120 ms behind.
    const later = (avOffset: number) =>
      drawnAt(7.06, avOffset).find((e): e is LyricEntry => e.type === "lyric");
    expect(later(0)?.fraction).toBeCloseTo(0.62, 6);
    expect(later(OFFSET)?.fraction).toBeCloseTo(0.38, 6);
  });

  it("draws the pitch trace up to the judged point, on the Song clock, and moves it with the Notes", () => {
    const line = (list: DrawList) =>
      only(list, "pitchLine").flatMap((e) => e.points);
    const [playhead] = only(shifted, "playhead");

    // The judged point is on the Song clock (readings end at 5.85 s, so 5.845 s
    // with its 5 ms margin) whatever the offset, so the line ends at the same
    // Song time in both, never past the playhead.
    expect(line(still).at(-1)?.songTime).toBeCloseTo(5.845, 6);
    expect(line(shifted).at(-1)?.songTime).toBeCloseTo(5.845, 6);
    for (const p of line(shifted)) {
      expect(p.x).toBeLessThanOrEqual(playhead?.x ?? 0);
    }

    // Where a bar starts keeps its Song time and moves right with the Notes.
    const starts = (list: DrawList) =>
      only(list, "pitchLine").flatMap((e) => e.points.slice(0, 1));
    const sung = starts(still);
    expect(sung.length).toBeGreaterThan(2);
    for (const point of sung) {
      const same = starts(shifted).find((p) => p.songTime === point.songTime);
      expect(same?.x).toBeCloseTo(point.x + OFFSET * pixelsPerSecond, 6);
    }

    // The head ball rides the judged point: the offset narrows its gap to the
    // playhead by the offset's worth of scrolling.
    const ball = (list: DrawList) => only(list, "headBall")[0];
    expect(ball(still)?.x).toBeCloseTo(
      (playhead?.x ?? 0) - (SONG_TIME - 5.845) * pixelsPerSecond,
      6,
    );
    expect(ball(shifted)?.x).toBeCloseTo(
      (ball(still)?.x ?? 0) + OFFSET * pixelsPerSecond,
      6,
    );
  });
});
