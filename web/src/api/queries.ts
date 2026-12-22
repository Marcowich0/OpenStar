// The app's queries, one `queryOptions` per HTTP+JSON resource. A screen
// reads one with `useQuery(serverInfoQuery)`; `changeNotices.ts` names its
// key under the change topic that invalidates it.

import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import type { ProfileId } from "../generated/ProfileId";
import type { SongId } from "../generated/SongId";
import type { SongQuery } from "../generated/SongQuery";
import type { UsdbSearchQuery } from "../generated/UsdbSearchQuery";
import { api } from "./api";

/** `GET /api/server-info`: the server's version, schema and Library state. */
export const serverInfoQuery = queryOptions({
  queryKey: ["serverInfo"],
  queryFn: ({ signal }) => api("GET /api/server-info", { signal }),
});

/**
 * `GET /api/unlock`: whether this browser holds an Unlock. The guarded-action
 * flow (`guarded/`) keeps it current from every guarded answer, the
 * heartbeat and Lock; it is only a display hint, the server decides.
 */
export const unlockQuery = queryOptions({
  queryKey: ["unlock"],
  queryFn: ({ signal }) => api("GET /api/unlock", { signal }),
});

/** `GET /api/profiles`: every Profile, in "Who's singing?" order. */
export const profilesQuery = queryOptions({
  queryKey: ["profiles"],
  queryFn: ({ signal }) => api("GET /api/profiles", { signal }),
});

/** `GET /api/profiles/{id}`: one Profile. Its key starts with the list's. */
export function profileQuery(id: ProfileId) {
  return queryOptions({
    queryKey: ["profiles", id],
    queryFn: ({ signal }) =>
      api("GET /api/profiles/{id}", { params: { id: String(id) }, signal }),
  });
}

/** The prefix of every Profile stats query's key. */
export const profileStatsKey = ["profileStats"] as const;

/**
 * `GET /api/profiles/{id}/stats`: what the Profile has sung. Its key starts
 * with `profileStatsKey`, which the `profiles` notice (a stored round, an
 * edit) and the `library` notice (a Song's title, cover or leaving) refresh.
 */
export function profileStatsQuery(id: ProfileId) {
  return queryOptions({
    queryKey: [...profileStatsKey, id],
    queryFn: ({ signal }) =>
      api("GET /api/profiles/{id}/stats", {
        params: { id: String(id) },
        signal,
      }),
  });
}

/** The prefix of every Song query's key: the lists' and each Song's. */
export const songsKey = ["songs"] as const;

/**
 * `GET /api/songs`: the playable Songs that match `query` (search and
 * filters; empty: every one), and the values each filter can take. Each
 * query has its own cache entry under `songsKey`.
 */
export function songsQuery(query: SongQuery = {}) {
  return queryOptions({
    queryKey: [...songsKey, "list", query],
    queryFn: ({ signal }) => api("GET /api/songs", { query, signal }),
  });
}

/** `GET /api/songs/{id}`: one playable Song. Its key starts with `songsKey`. */
export function songQuery(id: SongId) {
  return queryOptions({
    queryKey: [...songsKey, id],
    queryFn: ({ signal }) =>
      api("GET /api/songs/{id}", { params: { id: String(id) }, signal }),
  });
}

/**
 * `GET /api/songs/{id}/high-scores`: the Song's High score tables, one per
 * Voice and Difficulty. Its key starts with `songsKey`, so the `library`
 * notice a stored round sends refreshes it.
 */
export function songHighScoresQuery(id: SongId) {
  return queryOptions({
    queryKey: [...songsKey, id, "highScores"],
    queryFn: ({ signal }) =>
      api("GET /api/songs/{id}/high-scores", {
        params: { id: String(id) },
        signal,
      }),
  });
}

/**
 * `GET /api/library/originals`: the Songs with an Original to restore. Its
 * key starts with `songsKey`, so the `library` notice refreshes it.
 */
export const originalsQuery = queryOptions({
  queryKey: [...songsKey, "originals"],
  queryFn: ({ signal }) => api("GET /api/library/originals", { signal }),
});

/**
 * `GET /api/library/trash`: the Song folders in the trash. Its key starts
 * with `songsKey`, so the `library` notice (a delete, restore or purge)
 * refreshes it.
 */
export const trashQuery = queryOptions({
  queryKey: [...songsKey, "trash"],
  queryFn: ({ signal }) => api("GET /api/library/trash", { signal }),
});

/** `GET /api/library/problems`: every Library problem. */
export const libraryProblemsQuery = queryOptions({
  queryKey: ["library", "problems"],
  queryFn: ({ signal }) => api("GET /api/library/problems", { signal }),
});

/** `GET /api/library/scan`: the state of the scan. */
export const scanStatusQuery = queryOptions({
  queryKey: ["library", "scan"],
  queryFn: ({ signal }) => api("GET /api/library/scan", { signal }),
});

/**
 * `GET /api/local-mics`: every kept Local mic (name, switched on). Its key
 * starts with `micSettings`, the change topic the Stage's writes send.
 */
export const localMicsQuery = queryOptions({
  queryKey: ["micSettings", "localMics"],
  queryFn: ({ signal }) => api("GET /api/local-mics", { signal }),
});

/**
 * `GET /api/mic-bridges`: approved Mic bridges (open or closed, with their
 * channels) in order of approval, and bridges waiting for approval.
 */
export const micBridgesQuery = queryOptions({
  queryKey: ["micBridges"],
  queryFn: ({ signal }) => api("GET /api/mic-bridges", { signal }),
});

/**
 * `GET /api/jobs`: every kept background job. The Downloads list keeps it
 * current from the `jobChanged` messages (`DownloadList`).
 */
export const jobsQuery = queryOptions({
  queryKey: ["jobs"],
  queryFn: ({ signal }) => api("GET /api/jobs", { signal }),
});

/**
 * `GET /api/usdb/mirror`: where the USDB mirror stands (empty, filling,
 * fresh, ...). The Downloads section asks for a fresh mirror with
 * `POST /api/usdb/mirror/refresh` when it opens.
 */
export const usdbMirrorQuery = queryOptions({
  queryKey: ["usdb", "mirror"],
  queryFn: ({ signal }) => api("GET /api/usdb/mirror", { signal }),
});

/**
 * `GET /api/usdb/status`: where OpenStar's USDB login stands, for the
 * Downloads section's notices. The `usdbMirror` notice refreshes it (the
 * server sends one once the login has been checked).
 */
export const usdbStatusQuery = queryOptions({
  queryKey: ["usdb", "status"],
  queryFn: ({ signal }) => api("GET /api/usdb/status", { signal }),
});

/** The start of every USDB search's key, and of every facets query's. */
export const usdbSongsKey = ["usdb", "songs"] as const;
export const usdbFacetsKey = ["usdb", "facets"] as const;

/**
 * `GET /api/usdb/songs`: a search over the USDB mirror (never a request to
 * USDB itself), a page of results at a time: each next page starts at the
 * offset after the last. Refreshed by the `usdbMirror` notice as the mirror
 * fills, and by the `library` notice (which songs are in the Library).
 * `query`'s own `offset` is not used.
 */
export const usdbSongsQuery = (query: UsdbSearchQuery = {}) =>
  infiniteQueryOptions({
    queryKey: [...usdbSongsKey, query],
    queryFn: ({ pageParam, signal }) =>
      api("GET /api/usdb/songs", {
        query: pageParam === 0 ? query : { ...query, offset: pageParam },
        signal,
      }),
    initialPageParam: 0,
    getNextPageParam: (last) => {
      const next = last.offset + last.songs.length;
      return last.songs.length > 0 && next < last.total ? next : undefined;
    },
  });

/**
 * `GET /api/usdb/facets`: what the Downloads page's filters offer for a
 * search (languages, genres and decades, with their counts). On the mirror
 * alone; refreshed by the same notices as the search.
 */
export const usdbFacetsQuery = (query: UsdbSearchQuery = {}) =>
  queryOptions({
    queryKey: [...usdbFacetsKey, query],
    queryFn: ({ signal }) => api("GET /api/usdb/facets", { query, signal }),
  });

/**
 * `GET /api/songs/{id}/videos`: the videos a Library Song could take instead.
 * Not under `["songs"]`, so Library notices do not run the search again.
 */
export const songVideoCandidatesQuery = (songId: number) =>
  queryOptions({
    queryKey: ["videoPicker", "song", songId],
    queryFn: ({ signal }) =>
      api("GET /api/songs/{id}/videos", {
        params: { id: String(songId) },
        signal,
      }),
    retry: false,
  });

/** `GET /api/usdb/video-details`: what yt-dlp reads about one candidate. */
export const videoDetailsQuery = (url: string) =>
  queryOptions({
    queryKey: ["videoDetails", url],
    queryFn: ({ signal }) =>
      api("GET /api/usdb/video-details", { query: { url }, signal }),
    retry: false,
  });

/**
 * `GET /api/song-maker`: whether Songs can be made from videos. Never
 * fresh: nothing tells the server when the container starts or stops, so it
 * is asked on every opening (and by "Check again").
 */
export const songMakerQuery = queryOptions({
  queryKey: ["songMaker"],
  queryFn: ({ signal }) => api("GET /api/song-maker", { signal }),
  staleTime: 0,
});

/** `GET /api/videos`: the videos a Song could be made from. */
export const videoSearchQuery = (search: string) =>
  queryOptions({
    queryKey: ["videoSearch", search],
    queryFn: ({ signal }) =>
      api("GET /api/videos", { query: { search }, signal }),
    retry: false,
  });
