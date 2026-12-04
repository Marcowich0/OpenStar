// One USDB song in the Downloads page's results: its cover, title and
// artist, what USDB says about it (language, year, genre, edition), its
// rating and views, and badges for Golden Notes and "In Library". Tapping
// it starts a Download. There is no choice of video: the server takes the
// media the text was timed to when the Download runs. The Song's video, or
// its picture alone, can be changed later in the Admin area's Songs.
// Starting is guarded: without an Unlock the PIN pad opens then, and a
// refusal shows under the row.

import { useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";

import { ApiFailure, api } from "../api/api";
import type { UsdbSong } from "../generated/UsdbSong";
import { useGuardedAction } from "../guarded/useGuardedAction";
import { userMessageText } from "../i18n/serverText";
import { t } from "../i18n/t";
import { browserStorage } from "../live/browserLive";
import { phoneId } from "../live/phoneId";
import { Cover } from "../ui/Cover";
import { useQueuedCover } from "./coverQueue";

/** The song's facts as one line: "English · 1999 · Pop · SingStar". */
function facts(song: UsdbSong): string[] {
  return [
    song.language,
    song.year === null ? "" : String(song.year),
    song.genre,
    song.edition,
  ].filter((fact) => fact.trim() !== "");
}

const BADGE =
  "shrink-0 rounded-full px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap";

export function UsdbSongRow({ song }: { song: UsdbSong }) {
  const row = useRef<HTMLLIElement>(null);
  // The tile until the cover has loaded, a few at a time (`coverQueue.ts`).
  const cover = useQueuedCover(song.cover, row);
  const [started, setStarted] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const start = useGuardedAction(
    () =>
      api("POST /api/downloads", {
        body: { usdbId: song.usdbId, browser: phoneId(browserStorage()) },
      }),
    { writesLibrary: true },
  );
  const download = () => {
    setRefusal(null);
    start.run().then(
      (outcome) => {
        if (outcome.kind === "done") setStarted(true);
      },
      (error: unknown) => {
        setRefusal(refusalText(error));
      },
    );
  };
  return (
    <li ref={row} className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2">
        <AriaButton
          aria-label={t("admin.downloads.download", { title: song.title })}
          isDisabled={start.isDisabled || started || song.inLibrary}
          onPress={download}
          className="flex min-w-0 grow cursor-pointer items-center gap-4 rounded-card-sm p-2 text-left outline-none transition-colors duration-150 hover:bg-cream data-disabled:cursor-default data-disabled:hover:bg-transparent data-focus-visible:outline-6 data-focus-visible:outline-yellow data-pressed:bg-cream"
        >
          <Cover
            src={cover}
            song={{
              id: song.usdbId,
              title: song.title,
              tileColour: song.tileColour,
            }}
            rim={3}
            className="w-16 shrink-0"
          />
          <div className="flex min-w-0 grow flex-col gap-0.5">
            <span className="truncate text-lg leading-tight font-semibold text-ink">
              {song.title}
            </span>
            <span className="truncate text-base text-ink-2">{song.artist}</span>
            <span className="truncate text-sm text-mute">
              {facts(song).join(" · ")}
            </span>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1 text-sm text-ink-2">
            <span className="font-semibold text-ink">
              {t("admin.downloads.rating", { rating: song.rating })}
            </span>
            <span>{t("admin.downloads.views", { count: song.views })}</span>
            <span className="flex flex-wrap justify-end gap-1">
              {song.golden ? (
                <span className={`${BADGE} bg-yellow text-on-bright`}>
                  {t("admin.downloads.goldenBadge")}
                </span>
              ) : null}
              {song.inLibrary ? (
                <span className={`${BADGE} bg-green text-white`}>
                  {t("admin.downloads.inLibrary")}
                </span>
              ) : started ? (
                <span role="status" className={`${BADGE} bg-passed text-ink`}>
                  {t("admin.downloads.started")}
                </span>
              ) : null}
            </span>
          </div>
        </AriaButton>
      </div>
      {refusal === null ? null : (
        <p role="alert" className="px-2 text-sm font-semibold text-warn-fg">
          {refusal}
        </p>
      )}
      {start.dialog}
    </li>
  );
}

function refusalText(error: unknown): string {
  return error instanceof ApiFailure && error.failure.kind === "refused"
    ? userMessageText(error.failure.error)
    : t("admin.downloads.downloadFailed");
}
