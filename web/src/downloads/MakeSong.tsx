// "Can't find it?": making a Song from a video, on the Downloads page under
// its search box, for a song USDB has no text for. "Find videos" looks for
// music videos by the same search words (or a pasted link); picking one
// opens a sheet with the artist and title guessed from it to check, and the
// language it is sung in; "Make the Song" starts the job, which the list at
// the page's top follows (`admin/DownloadList.tsx`).
//
// It shows once something is typed. Searching is free; starting is guarded
// and writes the Library. The Song maker is a container of its own
// (docs/song-maker.md): with none set up, or when it does not answer, a
// line says so instead (folded "For the owner" on the Stage).

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  Button as AriaButton,
  Input,
  Label,
  TextField,
} from "react-aria-components";

import { ApiFailure, api } from "../api/api";
import { songMakerQuery, videoSearchQuery } from "../api/queries";
import type { FoundVideo } from "../generated/FoundVideo";
import type { SongMakerState } from "../generated/SongMakerState";
import { LibraryReadOnlyNotice } from "../guarded/LibraryReadOnlyNotice";
import { useGuardedAction } from "../guarded/useGuardedAction";
import { userMessageText } from "../i18n/serverText";
import { t } from "../i18n/t";
import { browserStorage } from "../live/browserLive";
import { phoneId } from "../live/phoneId";
import { songLength } from "../phone/songs/SongTags";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { OwnerFold } from "../ui/OwnerFold";
import { Sheet } from "../ui/Sheet";
import { MADE_SONG_LANGUAGES } from "./songMakerLanguages";

/** The longest artist or title the server takes (`MAX_MADE_SONG_NAME`). */
const MAX_NAME = 200;

const CARD = "flex flex-col gap-4 rounded-card-sm bg-surface p-5 shadow-ledge";

export function MakeSong({
  search,
  foldOwnerDetail = false,
}: {
  /** What the page's search box holds. */
  search: string;
  foldOwnerDetail?: boolean;
}) {
  const headingId = useId();
  const words = search.trim();
  const status = useQuery({ ...songMakerQuery, enabled: words !== "" });
  const maker = status.data;
  // The words last searched for: typing on does not search again by itself.
  const [asked, setAsked] = useState<string | null>(null);
  if (words === "" || maker === undefined) return null;
  const ready = maker.state === "ready";

  return (
    <section aria-labelledby={headingId} className={CARD}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Icon name="wand" className="size-8 shrink-0 text-ink-2" />
        <div className="flex min-w-0 grow basis-64 flex-col">
          <h3 id={headingId} className="text-xl font-bold text-ink">
            {t("admin.makeSong.title")}
          </h3>
          <p className="text-base text-ink-2">
            {ready
              ? t("admin.makeSong.explain")
              : maker.state === "unreachable"
                ? t("admin.makeSong.unreachable")
                : t("admin.makeSong.notSetUp")}
          </p>
        </div>
        {ready ? (
          <Button
            size="small"
            fill="cream"
            isDisabled={asked === words}
            onPress={() => {
              setAsked(words);
            }}
          >
            {t("admin.makeSong.find")}
          </Button>
        ) : maker.state === "unreachable" ? (
          <Button
            size="small"
            fill="cream"
            isDisabled={status.isFetching}
            onPress={() => {
              void status.refetch();
            }}
          >
            {t("admin.makeSong.checkAgain")}
          </Button>
        ) : null}
      </div>
      {ready ? null : foldOwnerDetail ? (
        <OwnerFold>
          <OwnerDetail state={maker.state} />
        </OwnerFold>
      ) : (
        <OwnerDetail state={maker.state} />
      )}
      {ready && asked !== null ? <Videos search={asked} /> : null}
    </section>
  );
}

function OwnerDetail({ state }: { state: SongMakerState }) {
  return (
    <p className="text-base text-ink-2">
      {t(
        state === "unreachable"
          ? "admin.makeSong.unreachable.owner"
          : "admin.makeSong.notSetUp.owner",
      )}
    </p>
  );
}

function Videos({ search }: { search: string }) {
  const found = useQuery(videoSearchQuery(search));
  // Kept after the sheet closes, so its content stays while it slides away.
  const [picked, setPicked] = useState<FoundVideo | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [started, setStarted] = useState<readonly string[]>([]);

  if (found.isError)
    return (
      <p role="alert" className="text-base font-semibold text-warn-fg">
        {refusalText(found.error, t("admin.downloads.picker.failed"))}
      </p>
    );
  if (!found.data)
    return (
      <p role="status" className="text-base text-ink-2">
        {t("admin.downloads.picker.loading")}
      </p>
    );
  if (found.data.videos.length === 0)
    return (
      <p role="status" className="text-base text-ink-2">
        {t("admin.makeSong.none")}
      </p>
    );
  return (
    <>
      <ul
        aria-label={t("admin.makeSong.videos")}
        className="grid gap-1 @4xl:grid-cols-2 @4xl:gap-x-4"
      >
        {found.data.videos.map((video) => (
          <li key={video.url}>
            <VideoRow
              video={video}
              started={started.includes(video.url)}
              onPress={() => {
                setPicked(video);
                setIsOpen(true);
              }}
            />
          </li>
        ))}
      </ul>
      <Sheet
        label={t("admin.makeSong.sheet")}
        isOpen={isOpen}
        onOpenChange={setIsOpen}
      >
        {picked === null ? null : (
          <MakeForm
            key={picked.url}
            video={picked}
            onStarted={() => {
              setStarted((urls) => [...urls, picked.url]);
              setIsOpen(false);
            }}
          />
        )}
      </Sheet>
    </>
  );
}

const TAG =
  "shrink-0 rounded-full px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap";

function Thumbnail({
  video,
  className,
}: {
  video: FoundVideo;
  className: string;
}) {
  return (
    <span
      className={`aspect-video shrink-0 overflow-hidden rounded-card-sm bg-ledge ${className}`}
    >
      {video.details.thumbnail ? (
        <img
          src={video.details.thumbnail}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-full object-cover"
        />
      ) : null}
    </span>
  );
}

/** "Some Channel · 3:33", what is known of it. */
function facts(video: FoundVideo): string {
  const { durationSeconds } = video.details;
  return [
    video.channel ?? "",
    durationSeconds === null ? "" : songLength(durationSeconds),
  ]
    .filter((fact) => fact !== "")
    .join(" · ");
}

function VideoRow({
  video,
  started,
  onPress,
}: {
  video: FoundVideo;
  /** Started from this page. It can be picked again: the job may have
   * failed, and the server refuses a second one while it runs. */
  started: boolean;
  onPress: () => void;
}) {
  return (
    <AriaButton
      onPress={onPress}
      className="flex w-full min-w-0 cursor-pointer items-center gap-4 rounded-card-sm p-2 text-left outline-none transition-colors duration-150 hover:bg-cream data-focus-visible:outline-6 data-focus-visible:outline-yellow data-pressed:bg-cream"
    >
      <Thumbnail video={video} className="w-28" />
      <span className="flex min-w-0 grow flex-col items-start gap-0.5">
        <span className="line-clamp-2 text-lg leading-tight font-semibold text-ink">
          {video.details.title}
        </span>
        <span className="max-w-full truncate text-base text-ink-2">
          {facts(video)}
        </span>
        {started ? (
          <span role="status" className={`${TAG} bg-passed text-ink`}>
            {t("admin.makeSong.started")}
          </span>
        ) : video.withoutSinging ? (
          <span className={`${TAG} bg-warn-bg text-warn-fg`}>
            {t("admin.makeSong.withoutSinging")}
          </span>
        ) : null}
      </span>
    </AriaButton>
  );
}

const FIELD =
  "min-h-13 w-full rounded-card-sm bg-surface px-4 text-xl font-semibold text-ink shadow-ledge-sm outline-none focus-visible:outline-6 focus-visible:outline-yellow";

function MakeForm({
  video,
  onStarted,
}: {
  video: FoundVideo;
  onStarted: () => void;
}) {
  const [artist, setArtist] = useState(video.artist);
  const [title, setTitle] = useState(video.title);
  const [language, setLanguage] = useState("");
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const start = useGuardedAction(
    () =>
      api("POST /api/made-songs", {
        body: {
          videoUrl: video.url,
          artist: artist.trim(),
          title: title.trim(),
          language: language === "" ? null : language,
          browser: phoneId(browserStorage()),
        },
      }),
    { writesLibrary: true },
  );
  const make = () => {
    setStarting(true);
    setRefusal(null);
    start
      .run()
      .then(
        (outcome) => {
          if (outcome.kind === "done") onStarted();
        },
        (error: unknown) => {
          setRefusal(refusalText(error, t("admin.makeSong.startFailed")));
        },
      )
      .finally(() => {
        setStarting(false);
      });
  };

  return (
    <form
      className="mx-auto flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <header className="flex min-w-0 items-center gap-4">
        <Thumbnail video={video} className="w-32" />
        <div className="flex min-w-0 flex-col">
          <h2 className="text-2xl font-bold">{t("admin.makeSong.sheet")}</h2>
          <span className="truncate text-base text-ink-2">
            {video.details.title}
          </span>
          <span className="truncate text-base text-ink-2">{facts(video)}</span>
        </div>
      </header>
      {video.withoutSinging ? (
        <p className="rounded-card-sm bg-warn-bg px-4 py-3 font-semibold text-warn-fg">
          {t("admin.makeSong.withoutSinging.explain")}
        </p>
      ) : null}
      <TextField
        value={artist}
        onChange={setArtist}
        maxLength={MAX_NAME}
        autoComplete="off"
        className="flex flex-col gap-1"
      >
        <Label className="font-semibold">{t("admin.makeSong.artist")}</Label>
        <Input className={FIELD} />
      </TextField>
      <TextField
        value={title}
        onChange={setTitle}
        maxLength={MAX_NAME}
        autoComplete="off"
        className="flex flex-col gap-1"
      >
        <Label className="font-semibold">{t("admin.makeSong.songTitle")}</Label>
        <Input className={FIELD} />
      </TextField>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">{t("admin.makeSong.language")}</span>
        <select
          value={language}
          onChange={(event) => {
            setLanguage(event.currentTarget.value);
          }}
          className={FIELD}
        >
          <option value="">{t("admin.makeSong.language.auto")}</option>
          {MADE_SONG_LANGUAGES.map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p className="text-base text-ink-2">{t("admin.makeSong.expect")}</p>
      <LibraryReadOnlyNotice />
      {refusal === null ? null : (
        <p role="alert" className="font-semibold text-warn-fg">
          {refusal}
        </p>
      )}
      <Button
        fill="green"
        isDisabled={
          start.isDisabled ||
          starting ||
          artist.trim() === "" ||
          title.trim() === ""
        }
        onPress={make}
        className="w-full"
      >
        {t("admin.makeSong.make")}
      </Button>
      {start.dialog}
    </form>
  );
}

function refusalText(error: unknown, otherwise: string): string {
  return error instanceof ApiFailure && error.failure.kind === "refused"
    ? userMessageText(error.failure.error)
    : otherwise;
}
