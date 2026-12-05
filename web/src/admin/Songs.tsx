// The Admin area's Songs section (v1 spec #46): every playable Song (cover,
// title, artist) with a search box over artist and title, on the Library
// index's search (`GET /api/songs?search=`). It refreshes from the `library`
// change notice, like every Song list. Each row is where the Song's admin
// actions attach: Restore Original (#188, on a Song with an Original), Delete (#190,
// press and hold, to the trash), the Timing editor
// (#218), Fit to the singing (#223), Video (another audio and video for the
// Song) and Picture (another video only, the audio kept), both
// `ChangeVideo.tsx`, passed as the row's `children`.
// Below the list, the trash (#191) lists the deleted Songs to restore. The
// editor's link shows only with a fine pointer and room for it
// (`useFullTimingEditor`); any other browser gets Fit to the singing instead.

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useDeferredValue, useState, type ReactNode } from "react";
import { Input, SearchField } from "react-aria-components";

import { originalsQuery, songsQuery } from "../api/queries";
import type { SongQuery } from "../generated/SongQuery";
import type { SongSummary } from "../generated/SongSummary";
import { t } from "../i18n/t";
import type { LiveStore } from "../live/liveStore";
import { playingSong } from "../live/playingSong";
import { useLive } from "../live/useLive";
import { Cover } from "../ui/Cover";
import { Icon } from "../ui/Icon";
import { AdminSection } from "./AdminSection";
import { ChangeVideo } from "./ChangeVideo";
import { DeleteSong } from "./DeleteSong";
import { RestoreOriginal } from "./RestoreOriginal";
import { Trash } from "./Trash";
import { useLiveJobs } from "./useLiveJobs";
import { PhoneAutoFit } from "./timing/PhoneAutoFit";
import { TimingEditorLink } from "./timing/TimingEditorLink";
import { useFullTimingEditor } from "./timing/useFullTimingEditor";

const route = getRouteApi("/admin/songs");

/** The route view of `/admin/songs`, searched by its `?search=` if it has one. */
export function SongsPage() {
  const { search } = route.useSearch();
  return <Songs key={search} initialSearch={search ?? ""} />;
}

function searchQuery(search: string): SongQuery {
  const words = search.trim();
  return words === "" ? {} : { search: words };
}

export function Songs({
  store,
  initialSearch = "",
}: {
  /** Where the Song playing now comes from (the browser's live store by default). */
  store?: LiveStore;
  /** The search box's words when it opens. */
  initialSearch?: string;
} = {}) {
  const [search, setSearch] = useState(initialSearch);
  const query = searchQuery(useDeferredValue(search));
  const list = useQuery({
    ...songsQuery(query),
    placeholderData: keepPreviousData,
  });
  const originals = new Set(useQuery(originalsQuery).data ?? []);
  const fullEditor = useFullTimingEditor();
  const playing = useLive(playingSong, store);
  const jobs = useLiveJobs(store) ?? [];

  return (
    <AdminSection title={t("admin.songs")} writesLibrary>
      <div className="flex flex-col gap-4">
        <SearchField
          aria-label={t("admin.songs.search")}
          value={search}
          onChange={setSearch}
          className="flex h-13 items-center gap-2.5 rounded-full bg-surface px-4.5 ring-2 ring-ledge"
        >
          <Icon name="search" className="size-5.5 shrink-0 text-ink-2" />
          <Input
            placeholder={t("admin.songs.search")}
            autoComplete="off"
            className="min-w-0 grow bg-transparent text-lg text-ink outline-none placeholder:text-mute [&::-webkit-search-cancel-button]:hidden"
          />
        </SearchField>

        {list.data ? (
          list.data.songs.length === 0 ? (
            <p className="py-4 text-center">
              {t(
                query.search === undefined
                  ? "admin.songs.empty"
                  : "admin.songs.none",
              )}
            </p>
          ) : (
            <ul
              aria-label={t("admin.songs.list")}
              className="flex flex-col gap-3"
            >
              {list.data.songs.map((song) => {
                const restore = originals.has(song.id) ? (
                  <RestoreOriginal
                    songId={song.id}
                    playing={playing === song.id}
                  />
                ) : undefined;
                const video = (
                  <>
                    <ChangeVideo
                      song={song}
                      jobs={jobs}
                      playing={playing === song.id}
                    />
                    <ChangeVideo
                      mode="picture"
                      song={song}
                      jobs={jobs}
                      playing={playing === song.id}
                    />
                  </>
                );
                return fullEditor ? (
                  <AdminSongRow key={song.id} song={song}>
                    <TimingEditorLink song={song} />
                    {video}
                    {restore}
                    <DeleteSong song={song} />
                  </AdminSongRow>
                ) : (
                  <PhoneAutoFit
                    key={song.id}
                    song={song}
                    {...(store ? { store } : {})}
                  >
                    {(control, details) => (
                      <AdminSongRow song={song} below={details}>
                        {control}
                        {video}
                        {restore}
                        <DeleteSong song={song} />
                      </AdminSongRow>
                    )}
                  </PhoneAutoFit>
                );
              })}
            </ul>
          )
        ) : (
          <p role="status" className="py-4 text-center">
            {t(list.isError ? "admin.songs.failed" : "admin.songs.loading")}
          </p>
        )}

        <Trash />
      </div>
    </AdminSection>
  );
}

export interface AdminSongRowProps {
  song: SongSummary;
  /** The Song's admin actions, at the row's end (later tickets). */
  children?: ReactNode;
  /** What an action shows under the row (a Phone's fit proposal). */
  below?: ReactNode;
}

/** One Song in the Songs section: its cover, title and artist, and its actions. */
export function AdminSongRow({ song, children, below }: AdminSongRowProps) {
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-3">
      <Cover src={song.cover} song={song} rim={3} className="w-14 shrink-0" />
      <div className="flex min-w-0 grow basis-40 flex-col gap-0.5">
        <span className="truncate text-lg leading-tight font-semibold text-ink">
          {song.title}
        </span>
        <span className="truncate text-sm text-ink-2">{song.artist}</span>
      </div>
      {children === undefined ? null : (
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          {children}
        </div>
      )}
      {below === undefined || below === null ? null : (
        <div className="basis-full">{below}</div>
      )}
    </li>
  );
}
