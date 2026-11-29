// Skip intro on the sing screen, while the Song plays an Intro
// (`playback/introSkip.ts`): a white button with its key cap at the right of
// the top band, under the time left, with an ink pill under it counting down
// to the first Note. It mirrors the title card and pause hint at the left
// (`stage/sing/titleCard.ts`), in the clear video above the lanes, so it
// never covers a lane or the lyric bar. Pressing it (or Enter, `SingScene.tsx`)
// sends Skip intro through the server like any Remote.
//
// It drops in like a toast and leaves the same way: shortly before the
// landing spot, when nothing worth skipping is left, while the Song is paused
// or counting down, and as soon as a Skip intro is sent (back after
// `SKIP_RETRY_MS` if the Song is somehow still in its Intro).

import { useEffect, useState } from "react";

import type { SongClock } from "../../../clock/songClock";
import { t } from "../../../i18n/t";
import { offersSkipIntro, secondsToSinging } from "../../../playback/introSkip";
import { songLength } from "../../../phone/songs/SongTags";
import { Button } from "../../../ui/Button";
import { Icon } from "../../../ui/Icon";
import { ReferenceBox } from "../../frame/ReferenceBox";
import { KeyHint } from "../../input/KeyHint";

/** How often the countdown and the button's showing are checked. */
const TICK_MS = 250;
/** As long as `animate-toast-out` runs. */
export const LEAVE_MS = 350;
/** A sent Skip intro that did not land shows the button again after this long. */
export const SKIP_RETRY_MS = 2000;

/** The top band's right side, in the reference frame: under the time left. */
const TOP = 52;
const RIGHT = 80;

/**
 * Song time on `clock` every `TICK_MS` while `running`, for what follows Song
 * time only coarsely (no per-frame render).
 */
export function useCoarseSongTime(clock: SongClock, running: boolean): number {
  const [time, setTime] = useState(() => clock.songTime());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setTime(clock.songTime());
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [clock, running]);
  return time;
}

/**
 * Whether the button is mounted: from when `offered` turns true until
 * `LEAVE_MS` after it turns false, so it can leave.
 */
function usePresence(offered: boolean): boolean {
  const [present, setPresent] = useState(offered);
  if (offered && !present) setPresent(true);
  useEffect(() => {
    if (offered || !present) return;
    const timer = setTimeout(() => {
      setPresent(false);
    }, LEAVE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [offered, present]);
  return present;
}

/**
 * Whether a Skip intro was just sent: from when `skips` changes until
 * `SKIP_RETRY_MS` later.
 */
function useJustSkipped(skips: number): boolean {
  const [settled, setSettled] = useState(skips);
  useEffect(() => {
    if (skips === settled) return;
    const timer = setTimeout(() => {
      setSettled(skips);
    }, SKIP_RETRY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [skips, settled]);
  return skips !== settled;
}

export function SkipIntro({
  introEndSeconds,
  clock,
  playing,
  skips = 0,
  onSkip,
}: {
  /** Where Skip intro lands; `null` without an Intro. */
  introEndSeconds: number | null;
  clock: SongClock;
  /** The Song plays: not paused, counting down or ended. */
  playing: boolean;
  /** How many Skip intros this Stage sent; each change hides the button. */
  skips?: number;
  onSkip: () => void;
}) {
  const running = playing && introEndSeconds !== null;
  const now = useCoarseSongTime(clock, running);
  const skipped = useJustSkipped(skips);
  const offered = running && !skipped && offersSkipIntro(introEndSeconds, now);
  const present = usePresence(offered);
  // The countdown keeps its last value while the button leaves.
  const time =
    introEndSeconds === null
      ? null
      : songLength(secondsToSinging(introEndSeconds, now));
  const [shownTime, setShownTime] = useState(time);
  if (offered && time !== shownTime) setShownTime(time);
  if (!present) return null;
  return (
    <ReferenceBox passThrough>
      <div
        data-testid="skip-intro"
        data-leaving={offered ? undefined : ""}
        className="pointer-events-auto absolute flex animate-toast-in flex-col items-end gap-3.5 data-leaving:pointer-events-none data-leaving:animate-toast-out"
        style={{ top: TOP, right: RIGHT }}
      >
        <Button fill="white" onPress={onSkip}>
          <Icon name="fast-forward" className="size-9" />
          {t("stage.sing.skipIntro")}
          <KeyHint keyName="Enter" />
        </Button>
        {shownTime !== null && (
          <p className="rounded-full bg-ink-fill px-5.5 py-1.5 text-2xl font-semibold text-white tabular-nums">
            {t("skipIntro.singingIn", { time: shownTime })}
          </p>
        )}
      </div>
    </ReferenceBox>
  );
}
