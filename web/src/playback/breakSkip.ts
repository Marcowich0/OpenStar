/**
 * Breaks and Skip break: the long stretches between two Lines where nothing
 * is sung (an instrumental part), and where Skip break lands.
 *
 * A Break runs from the end of a Note of the Voices the Line-up sings to the
 * start of the next one, when it lasts at least `BREAK_SKIP.minBreakSeconds`.
 * Skip break is offered from `settleSeconds` after that Note ends (by then
 * its Beats are scored: a seek drops the readings still on their way, so
 * skipping any sooner could cost the Note before the Break) and lands
 * `leadInSeconds` before the next Note, like Skip intro, so the next Line
 * shows before it is sung. Nothing is sung in a Break, so skipping it
 * leaves the Score untouched.
 *
 * The Stage finds a Song's Breaks with `songBreaks` and reports them to every
 * Remote (`SongProgress.breaks`); both offer Skip intro or Skip break with
 * `skipOffer`.
 */

import { beatStart } from "../clock/beats";
import type { ParsedSong } from "../generated/ParsedSong";
import type { SongBreak } from "../generated/SongBreak";
import { INTRO_SKIP, offersSkipIntro } from "./introSkip";

export const BREAK_SKIP = {
  /** From the end of one Note to the start of the next: shorter is no Break. */
  minBreakSeconds: 10,
  /** Skip break is offered this long after the Note before the Break ends. */
  settleSeconds: 2,
  /** Skip break lands this long before the next Note, as Skip intro does. */
  leadInSeconds: INTRO_SKIP.leadInSeconds,
  /** The button goes this long before the landing spot, as Skip intro's does. */
  hideBeforeSeconds: INTRO_SKIP.hideBeforeSeconds,
} as const;

export interface BreaksInput {
  song: ParsedSong;
  /** The Voices the Line-up sings. */
  voices: readonly number[];
  /** Where the Song starts playing, seconds (`#START`, or past the Intro). */
  startSeconds: number;
  /** Where it stops (`#END`), seconds, or `null` at the end of its audio. */
  endSeconds: number | null;
}

/**
 * The Song's Breaks between the Notes of Voices `voices`, in Song order.
 * Every Note counts, a Freestyle note too: its lyric shows. A Break whose
 * landing spot is not past `startSeconds`, or whose next Note is past where
 * the Song stops, is left out; one the Song starts inside of is offered from
 * `startSeconds`.
 */
export function songBreaks({
  song,
  voices,
  startSeconds,
  endSeconds,
}: BreaksInput): SongBreak[] {
  const notes: { start: number; end: number }[] = [];
  for (const index of voices) {
    for (const line of song.voices[index]?.lines ?? []) {
      for (const note of line.notes) {
        notes.push({
          start: note.start,
          end: note.start + Math.max(0, note.length),
        });
      }
    }
  }
  notes.sort((a, b) => a.start - b.start);
  const breaks: SongBreak[] = [];
  let sungUntil: number | null = null;
  for (const note of notes) {
    if (sungUntil !== null) {
      const silenceStart = beatStart(song.headers, sungUntil);
      const next = beatStart(song.headers, note.start);
      const landing = next - BREAK_SKIP.leadInSeconds;
      if (
        next - silenceStart >= BREAK_SKIP.minBreakSeconds &&
        landing > startSeconds &&
        (endSeconds === null || next < endSeconds)
      ) {
        breaks.push({
          startSeconds: Math.max(
            startSeconds,
            silenceStart + BREAK_SKIP.settleSeconds,
          ),
          endSeconds: landing,
        });
      }
    }
    sungUntil = sungUntil === null ? note.end : Math.max(sungUntil, note.end);
  }
  return breaks;
}

/**
 * The Break Song time `songSeconds` is in, from where Skip break is offered
 * up to `hideBeforeSeconds` before it lands; `null` in none.
 */
export function breakAt(
  breaks: readonly SongBreak[],
  songSeconds: number,
): SongBreak | null {
  return (
    breaks.find(
      (b) =>
        b.startSeconds <= songSeconds &&
        songSeconds < b.endSeconds - BREAK_SKIP.hideBeforeSeconds,
    ) ?? null
  );
}

/** Skip intro or Skip break, offered now, and where it lands (seconds). */
export interface SkipOffer {
  kind: "intro" | "break";
  landsAt: number;
}

/**
 * What is offered at Song time `songSeconds`, for a Song whose Intro ends at
 * `introEndSeconds` (`null`: none) with Breaks `breaks`: Skip intro in the
 * Intro, Skip break in a Break, else nothing.
 */
export function skipOffer(
  introEndSeconds: number | null,
  breaks: readonly SongBreak[],
  songSeconds: number,
): SkipOffer | null {
  if (
    introEndSeconds !== null &&
    offersSkipIntro(introEndSeconds, songSeconds)
  ) {
    return { kind: "intro", landsAt: introEndSeconds };
  }
  const found = breakAt(breaks, songSeconds);
  return found ? { kind: "break", landsAt: found.endSeconds } : null;
}
