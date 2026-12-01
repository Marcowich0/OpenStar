import { describe, expect, it } from "vitest";

import type { Note } from "../generated/Note";
import { testDetail } from "../stage/scenes/sing/testSong";
import { BREAK_SKIP, breakAt, skipOffer, songBreaks } from "./breakSkip";

// The test Song: 240 Beats a minute (a Beat is 0.25 s), `#GAP` 1 s. Each
// Voice sings Beats 0 to 16 (its last Note ends at 5 s); `later` adds a Note
// at that Beat.
function song(later: number[] = [], duet = false) {
  const detail = testDetail({ duet });
  for (const voice of detail.song.voices) {
    for (const beat of later) {
      const note: Note = {
        kind: "normal",
        start: beat,
        length: 4,
        pitch: 0,
        text: "la ",
        line: 9,
      };
      voice.lines.push({ notes: [note], end: null });
    }
  }
  return detail.song;
}

const input = (
  s: ReturnType<typeof song>,
  over: {
    startSeconds?: number;
    endSeconds?: number | null;
    voices?: number[];
  } = {},
) => ({
  song: s,
  voices: over.voices ?? [0],
  startSeconds: over.startSeconds ?? 0,
  endSeconds: over.endSeconds ?? null,
});

describe("songBreaks", () => {
  it("finds a long silence between two Notes: offered once the Note before is scored, landing before the next", () => {
    // The next Note at Beat 100: 26 s, after 21 s of nothing sung.
    expect(songBreaks(input(song([100])))).toEqual([
      {
        startSeconds: 5 + BREAK_SKIP.settleSeconds,
        endSeconds: 26 - BREAK_SKIP.leadInSeconds,
      },
    ]);
  });

  it("needs at least the minimum silence, and none after the last Note", () => {
    // 5 s to 15 s: exactly the minimum.
    expect(songBreaks(input(song([56])))).toHaveLength(1);
    // 5 s to 14.75 s: too short.
    expect(songBreaks(input(song([55])))).toEqual([]);
    expect(songBreaks(input(song()))).toEqual([]);
  });

  it("finds every Break, in Song order", () => {
    // Notes at 26 s (Beat 100, ending at 27 s) and 41 s (Beat 160).
    expect(songBreaks(input(song([160, 100])))).toEqual([
      { startSeconds: 7, endSeconds: 23 },
      { startSeconds: 29, endSeconds: 38 },
    ]);
  });

  it("counts every Voice the Line-up sings: one Voice singing is no Break", () => {
    const duet = song([100], true);
    // P2 holds a Note from 11 s to 21 s, in the middle of P1's silence.
    duet.voices[1]?.lines.push({
      notes: [
        {
          kind: "normal",
          start: 40,
          length: 40,
          pitch: 0,
          text: "la ",
          line: 9,
        },
      ],
      end: null,
    });
    expect(songBreaks(input(duet, { voices: [0] }))).toHaveLength(1);
    expect(songBreaks(input(duet, { voices: [0, 1] }))).toEqual([]);
  });

  it("leaves out Breaks before where the Song starts or past where it stops, and offers one it starts in from there", () => {
    const s = song([100]);
    expect(songBreaks(input(s, { startSeconds: 23 }))).toEqual([]);
    expect(songBreaks(input(s, { startSeconds: 12 }))).toEqual([
      { startSeconds: 12, endSeconds: 23 },
    ]);
    expect(songBreaks(input(s, { endSeconds: 26 }))).toEqual([]);
  });
});

describe("breakAt", () => {
  const breaks = [{ startSeconds: 7, endSeconds: 23 }];

  it("is the Break from where it is offered until shortly before it lands", () => {
    expect(breakAt(breaks, 6.9)).toBeNull();
    expect(breakAt(breaks, 7)).toEqual(breaks[0]);
    expect(breakAt(breaks, 21.9)).toEqual(breaks[0]);
    expect(breakAt(breaks, 23 - BREAK_SKIP.hideBeforeSeconds)).toBeNull();
  });
});

describe("skipOffer", () => {
  it("offers Skip intro in the Intro, Skip break in a Break, and nothing between", () => {
    const breaks = [{ startSeconds: 40, endSeconds: 60 }];
    expect(skipOffer(27, breaks, 5)).toEqual({ kind: "intro", landsAt: 27 });
    expect(skipOffer(27, breaks, 30)).toBeNull();
    expect(skipOffer(27, breaks, 45)).toEqual({ kind: "break", landsAt: 60 });
    expect(skipOffer(null, [], 45)).toBeNull();
  });
});
