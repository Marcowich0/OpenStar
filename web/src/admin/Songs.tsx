// The Admin area's Songs section (v1 spec #46), also Backstage's on the Stage
// (`backstage/BackstageSongs.tsx`): every playable Song (cover, title,
// artist) with a search box over artist and title, on the Library index's
// search (`GET /api/songs?search=`). It refreshes from the `library` change
// notice, like every Song list.
//
// A row is one line; choosing it opens the Song's panel (Marc asked,
// 2026-12-10: the four buttons on every row read as a wall): beside the list
// on a wide screen and on the Stage, under the row on a narrow one. The panel
// holds the Song's admin actions, each with a line saying what it does:
// its timing (the Timing editor, #218, with a fine pointer and room for it,
// `useFullTimingEditor`; Fit to the singing, #223, on any other browser),
// Video (another audio and video for the Song) and Picture (another video
// only, the audio kept), both `ChangeVideo.tsx`, Restore Original (#188, on a
// Song with an Original) and Delete (#190, press and hold, to the trash).
//
// The filter above the list also shows what else the Library holds: Songs
// with no video, the Library problems (`LibraryProblems.tsx`: what was
// rejected and why, and Rescan) and the trash (#191, the deleted Songs to
// restore).

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useDeferredValue, useState, type ReactNode } from "react";
import { Input, SearchField } from "react-aria-components";

import {
  libraryProblemsQuery,
  originalsQuery,
  songsQuery,
  trashQuery,
} from "../api/queries";
import type { SongId } from "../generated/SongId";
import type { SongQuery } from "../generated/SongQuery";
import type { SongSummary } from "../generated/SongSummary";
import { t, type MessageKey } from "../i18n/t";
import type { LiveStore } from "../live/liveStore";
import { playingSong } from "../live/playingSong";
import { useLive } from "../live/useLive";
import { Cover } from "../ui/Cover";
import { Icon } from "../ui/Icon";
import { AdminSection } from "./AdminSection";
import { ChangeVideo } from "./ChangeVideo";
import { DeleteSong } from "./DeleteSong";
import { LibraryProblemsBody } from "./LibraryProblems";
import { RestoreOriginal } from "./RestoreOriginal";
import { Trash } from "./Trash";
import { useLiveJobs } from "./useLiveJobs";
import { useRoomForSplit } from "./useRoomForSplit";
import { PhoneAutoFit } from "./timing/PhoneAutoFit";
import { TimingEditorLink } from "./timing/TimingEditorLink";
import { useFullTimingEditor } from "./timing/useFullTimingEditor";

/** What the Songs section lists. */
export const SONG_FILTERS = ["all", "noVideo", "problems", "trash"] as const;
export type SongFilter = (typeof SONG_FILTERS)[number];

const FILTER_LABELS: Record<SongFilter, MessageKey> = {
  all: "admin.songs.filter.all",
  noVideo: "admin.songs.filter.noVideo",
  problems: "admin.songs.filter.problems",
  trash: "admin.songs.filter.trash",
};

const route = getRouteApi("/admin/songs");

/**
 * The route view of `/admin/songs`: searched by its `?search=` if it has one
 * (and then open on the Song found, when it is the only one), on its
 * `?show=` filter if it has one.
 */
export function SongsPage() {
  const { search, show } = route.useSearch();
  return (
    <Songs
      key={`${search ?? ""}#${show ?? ""}`}
      initialSearch={search ?? ""}
      {...(show ? { initialFilter: show } : {})}
    />
  );
}

function searchQuery(search: string): SongQuery {
  const words = search.trim();
  return words === "" ? {} : { search: words };
}

export function Songs({
  store,
  initialSearch = "",
  initialFilter = "all",
  initialSong,
  showTitle = true,
  split: splitAsked,
  openTiming,
}: {
  /** Where the Song playing now comes from (the browser's live store by default). */
  store?: LiveStore;
  /** The search box's words when it opens. */
  initialSearch?: string;
  /** What it lists when it opens. */
  initialFilter?: SongFilter;
  /** The Song whose panel is open when it opens (the Stage's Fix). */
  initialSong?: SongId;
  /** Shows the heading; off where a frame around the section names it (Backstage). */
  showTitle?: boolean;
  /**
   * The Song's panel beside the list rather than under its row. By default
   * the window decides; Backstage, drawn in the Stage's frame, says.
   */
  split?: boolean;
  /**
   * Opens a Song's Timing editor from the Stage, in place of the link:
   * the editor is another page, and the Stage leaves through `adminEntry.ts`.
   */
  openTiming?: (song: SongSummary) => void;
} = {}) {
  const [search, setSearch] = useState(initialSearch);
  const [filter, setFilter] = useState<SongFilter>(initialFilter);
  const [chosen, setChosen] = useState<SongId | null>(initialSong ?? null);
  const query = searchQuery(useDeferredValue(search));
  const list = useQuery({
    ...songsQuery(query),
    placeholderData: keepPreviousData,
  });
  const originals = new Set(useQuery(originalsQuery).data ?? []);
  const problems = useQuery(libraryProblemsQuery).data;
  const trash = useQuery(trashQuery).data;
  const fullEditor = useFullTimingEditor();
  const roomForSplit = useRoomForSplit();
  const split = splitAsked ?? roomForSplit;
  const playing = useLive(playingSong, store);
  const jobs = useLiveJobs(store) ?? [];

  const all = list.data?.songs;
  const shown =
    filter === "noVideo" ? all?.filter((song) => !song.hasVideo) : all;
  // Beside the list a panel always shows: the first Song's until one is chosen.
  const open =
    shown?.find((song) => song.id === chosen) ??
    (split || (initialSearch !== "" && shown?.length === 1)
      ? shown?.[0]
      : undefined);
  const counts: Record<SongFilter, number | undefined> = {
    all: query.search === undefined ? all?.length : undefined,
    noVideo: all?.filter((song) => !song.hasVideo).length,
    // The red ones only, as on Backstage's rail: a warning still plays.
    problems: problems?.filter(({ severity }) => severity === "rejection")
      .length,
    trash: trash?.songs.length,
  };

  const panel = (song: SongSummary) => {
    const video = (mode: "media" | "picture") => (
      <ChangeVideo
        mode={mode}
        song={song}
        jobs={jobs}
        playing={playing === song.id}
      />
    );
    const rest = (timing: ReactNode, below?: ReactNode) => (
      <SongPanel song={song} split={split}>
        <PanelAction
          title={t("admin.songs.timing")}
          help={t(
            fullEditor
              ? "admin.songs.panel.timing.editor"
              : "admin.songs.panel.timing.fit",
          )}
          below={below}
        >
          {timing}
        </PanelAction>
        <PanelAction
          title={t("admin.songs.video")}
          help={t("admin.songs.panel.video")}
        >
          {video("media")}
        </PanelAction>
        <PanelAction
          title={t("admin.songs.picture")}
          help={t("admin.songs.panel.picture")}
        >
          {video("picture")}
        </PanelAction>
        {originals.has(song.id) ? (
          <PanelAction
            title={t("admin.songs.restoreOriginal")}
            help={t("admin.songs.panel.restore")}
          >
            <RestoreOriginal songId={song.id} playing={playing === song.id} />
          </PanelAction>
        ) : null}
        <PanelAction
          title={t("admin.songs.deleteShort")}
          help={t("admin.songs.panel.delete")}
        >
          <DeleteSong song={song} />
        </PanelAction>
      </SongPanel>
    );
    if (!fullEditor)
      return (
        <PhoneAutoFit key={song.id} song={song} {...(store ? { store } : {})}>
          {(control, details) => rest(control, details)}
        </PhoneAutoFit>
      );
    return rest(
      openTiming ? (
        <button
          type="button"
          aria-label={t("admin.songs.timingOf", { title: song.title })}
          onClick={() => {
            openTiming(song);
          }}
          className={TIMING_BUTTON}
        >
          {t("admin.songs.timing")}
        </button>
      ) : (
        <TimingEditorLink song={song} />
      ),
    );
  };

  return (
    <AdminSection title={t("admin.songs")} showTitle={showTitle} writesLibrary>
      <div className="flex flex-col gap-4">
        <div
          role="group"
          aria-label={t("admin.songs.filter")}
          className="flex flex-wrap gap-2"
        >
          {SONG_FILTERS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => {
                setFilter(id);
              }}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-base font-semibold outline-none focus-visible:outline-6 focus-visible:outline-yellow ${filter === id ? "bg-ink-fill text-white shadow-ledge-ink" : "bg-cream text-ink-2"}`}
            >
              {t(FILTER_LABELS[id])}
              {counts[id] === undefined ? null : (
                <span
                  className={
                    id === "problems" && counts[id] > 0 && filter !== id
                      ? "rounded-full bg-red px-2 text-sm text-white"
                      : "opacity-60"
                  }
                >
                  {t("admin.songs.filter.count", { count: counts[id] })}
                </span>
              )}
            </button>
          ))}
        </div>

        {filter === "problems" ? (
          <LibraryProblemsBody />
        ) : filter === "trash" ? (
          <Trash />
        ) : (
          <>
            {/* It stays in reach however far down a long Library one is, the
                rows passing out of sight behind it. */}
            <div className="sticky -top-2.5 z-10 -mx-5 -mt-2 -mb-2 bg-surface px-5 pt-4 pb-2">
              <SearchField
                aria-label={t("admin.songs.search")}
                value={search}
                onChange={setSearch}
                className="flex h-13 items-center gap-2.5 rounded-full bg-cream px-4.5 ring-2 ring-ledge focus-within:ring-ink"
              >
                <Icon name="search" className="size-5.5 shrink-0 text-ink-2" />
                <Input
                  placeholder={t("admin.songs.search")}
                  autoComplete="off"
                  className="min-w-0 grow bg-transparent text-lg text-ink outline-none placeholder:text-mute [&::-webkit-search-cancel-button]:hidden"
                />
              </SearchField>
            </div>

            {shown ? (
              shown.length === 0 ? (
                <p className="py-4 text-center">
                  {t(
                    filter === "noVideo"
                      ? "admin.songs.noneWithoutVideo"
                      : query.search === undefined
                        ? "admin.songs.empty"
                        : "admin.songs.none",
                  )}
                </p>
              ) : (
                <div
                  className={
                    split ? "grid grid-cols-[1fr_26rem] items-start gap-5" : ""
                  }
                >
                  <ul
                    aria-label={t("admin.songs.list")}
                    className="flex min-w-0 flex-col gap-1.5"
                  >
                    {shown.map((song) => (
                      <AdminSongRow
                        key={song.id}
                        song={song}
                        open={open?.id === song.id}
                        hideNoVideo={filter === "noVideo"}
                        onChoose={() => {
                          // Under its row a second press folds the panel away.
                          setChosen(
                            !split && open?.id === song.id ? null : song.id,
                          );
                        }}
                        below={
                          !split && open?.id === song.id
                            ? panel(song)
                            : undefined
                        }
                      />
                    ))}
                  </ul>
                  {split && open ? (
                    <div className="sticky top-20">{panel(open)}</div>
                  ) : null}
                </div>
              )
            ) : (
              <p role="status" className="py-4 text-center">
                {t(list.isError ? "admin.songs.failed" : "admin.songs.loading")}
              </p>
            )}
          </>
        )}
      </div>
    </AdminSection>
  );
}

const TIMING_BUTTON =
  "inline-flex min-h-12 cursor-pointer items-center rounded-full bg-ink-fill px-5 text-xl font-semibold text-white shadow-ledge-ink outline-none focus-visible:outline-6 focus-visible:outline-yellow";

const TAG =
  "inline-flex h-7 shrink-0 items-center rounded-full px-2.5 text-sm font-semibold";

function lengthText(seconds: number): string {
  const whole = Math.round(seconds);
  return t("admin.songs.length", {
    minutes: Math.floor(whole / 60),
    seconds: String(whole % 60).padStart(2, "0"),
  });
}

export interface AdminSongRowProps {
  song: SongSummary;
  /** Its panel shows. */
  open: boolean;
  onChoose: () => void;
  /** Under the "No video" filter every row would say it. */
  hideNoVideo?: boolean;
  /** The Song's panel, under its row on a narrow screen. */
  below?: ReactNode;
}

/** One Song in the Songs section: its cover, title and artist; choosing it opens its panel. */
export function AdminSongRow({
  song,
  open,
  onChoose,
  hideNoVideo = false,
  below,
}: AdminSongRowProps) {
  return (
    <li className="flex min-w-0 flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={onChoose}
        // The focus moves in under the sticky search box, not behind it.
        className={`flex scroll-mt-20 min-h-16 w-full min-w-0 cursor-pointer items-center gap-3 rounded-[22px] px-2 py-1.5 text-left outline-none focus-visible:outline-6 focus-visible:outline-yellow ${open ? "bg-cream ring-3 ring-ink" : "hover:bg-cream"}`}
      >
        <Cover src={song.cover} song={song} rim={3} className="w-13 shrink-0" />
        <span className="flex min-w-0 grow flex-col gap-0.5">
          <span className="truncate text-lg leading-tight font-semibold text-ink">
            {song.title}
          </span>
          <span className="truncate text-sm text-ink-2">{song.artist}</span>
        </span>
        {song.duet ? (
          <span className={`${TAG} bg-passed text-ink-2`}>
            {t("chip.duet")}
          </span>
        ) : null}
        {song.hasVideo || hideNoVideo ? null : (
          <span className={`${TAG} bg-passed text-ink-2`}>
            {t("admin.songs.noVideo")}
          </span>
        )}
        <Icon
          name="chevron"
          className={`size-5 shrink-0 text-mute ${below === undefined ? "" : "rotate-90"}`}
        />
      </button>
      {below === undefined || below === null ? null : below}
    </li>
  );
}

/** A Song's panel: what it is, and its admin actions. */
function SongPanel({
  song,
  split,
  children,
}: {
  song: SongSummary;
  split: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={t("admin.songs.panel", { title: song.title })}
      className={`flex min-w-0 flex-col gap-3 rounded-card-sm bg-cream p-4 ${split ? "" : "mb-2"}`}
    >
      {split ? (
        <div className="flex min-w-0 items-center gap-3 pb-1">
          <Cover
            src={song.cover}
            song={song}
            rim={3}
            className="w-20 shrink-0"
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <h3 className="text-xl leading-tight font-bold text-ink">
              {song.title}
            </h3>
            <span className="truncate text-base text-ink-2">{song.artist}</span>
            {song.lengthSeconds === null ? null : (
              <span className="text-sm text-ink-2">
                {lengthText(song.lengthSeconds)}
              </span>
            )}
          </div>
        </div>
      ) : null}
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

/** One action in a Song's panel: what it does, and its control. */
function PanelAction({
  title,
  help,
  children,
  below,
}: {
  title: string;
  help: string;
  children: ReactNode;
  /** What the action shows under its line (a fit proposal). */
  below?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-[22px] bg-surface px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2">
        <div className="flex min-w-0 grow basis-40 flex-col">
          <span className="text-base leading-tight font-semibold text-ink">
            {title}
          </span>
          <span className="text-sm text-ink-2">{help}</span>
        </div>
        {children}
      </div>
      {below === undefined || below === null ? null : below}
    </div>
  );
}
