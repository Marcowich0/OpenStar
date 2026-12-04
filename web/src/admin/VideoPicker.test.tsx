import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SongSummary } from "../generated/SongSummary";
import type { SongVideoCandidates } from "../generated/SongVideoCandidates";
import type { UsdbSong } from "../generated/UsdbSong";
import type { VideoDetails } from "../generated/VideoDetails";
import { fakeLibraryServer, renderLive, settle } from "./adminTestKit";
import { ChangeVideo } from "./ChangeVideo";
import { Downloads } from "./Downloads";

const SONG = {
  id: 5,
  path: "Placeholder Band - First Tune/song.txt",
  artist: "Placeholder Band",
  title: "First Tune",
  duet: false,
  identity: { kind: "usdb", usdbId: 11 },
  lengthSeconds: 213,
  hasVideo: true,
  preparing: false,
  cover: null,
  tileColour: "sky",
  topHighScore: null,
  year: null,
} satisfies SongSummary;

/** The text's `a=` audio, its `v=` music video, a comment and a search hit. */
const AUDIO = "https://www.youtube.com/watch?v=BBBBBBBBBBB";
const TAG = "https://www.youtube.com/watch?v=AAAAAAAAAAA";
const COMMENT = "https://vimeo.com/123456";
const HIT = "https://www.youtube.com/watch?v=stubsearch1";

function candidates(
  overrides: Partial<SongVideoCandidates> = {},
): SongVideoCandidates {
  return {
    song: 5,
    current: AUDIO,
    currentPicture: null,
    songLengthSeconds: 213.4,
    candidates: [
      {
        url: AUDIO,
        source: "audioTag",
        details: null,
        picture: { url: TAG, gapMs: 3650 },
      },
      { url: TAG, source: "videoTag", details: null, picture: null },
      { url: COMMENT, source: "comment", details: null, picture: null },
      {
        url: HIT,
        source: "search",
        details: {
          title: "First Tune (official video)",
          durationSeconds: 215,
          thumbnail: "https://i.ytimg.com/vi/stubsearch1/hqdefault.jpg",
        },
        picture: null,
      },
    ],
    searchFailure: null,
    ...overrides,
  };
}

const DETAILS: Record<string, VideoDetails> = {
  [AUDIO]: {
    title: "First Tune (audio)",
    durationSeconds: 214,
    thumbnail: null,
  },
  [TAG]: {
    title: "First Tune (music video)",
    durationSeconds: 240,
    thumbnail: "https://i.ytimg.com/vi/AAAAAAAAAAA/hqdefault.jpg",
  },
  [COMMENT]: {
    title: "A comment's video",
    durationSeconds: 213,
    thumbnail: null,
  },
};

const answer = (code: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status: code,
    headers: { "Content-Type": "application/json" },
  });

function unavailable() {
  return answer(502, {
    code: "toolFailed",
    params: { tool: "yt-dlp", exitCode: 1 },
  });
}

/** What the server was sent, by route. */
let sent: Partial<Record<string, unknown[]>> = {};

function server(
  answers: {
    candidates?: SongVideoCandidates | Response;
    details?: (url: string) => VideoDetails | Response;
    libraryReadOnly?: boolean;
  } = {},
) {
  sent = {};
  const record = (route: string) => (_url: URL, init: RequestInit) => {
    (sent[route] ??= []).push(JSON.parse(init.body as string));
    return { jobId: 9 };
  };
  return fakeLibraryServer({
    "GET /api/server-info": {
      version: "dev",
      schemaVersion: 1,
      libraryReadOnly: answers.libraryReadOnly
        ? { code: "songsFolderNotWritable", songsDir: "/songs" }
        : null,
      publicUrl: null,
    },
    "GET /api/unlock": { unlocked: true },
    "GET /api/songs/5/videos": () => answers.candidates ?? candidates(),
    "GET /api/usdb/video-details": (url: URL) => {
      const link = url.searchParams.get("url") ?? "";
      return answers.details ? answers.details(link) : DETAILS[link];
    },
    "POST /api/songs/5/video": record("video"),
    "POST /api/songs/5/picture": record("picture"),
  });
}

async function openPicker(mode: "media" | "picture" = "media") {
  window.localStorage.setItem("openstar.phoneId", "this-browser");
  await renderLive(<ChangeVideo song={SONG} jobs={[]} mode={mode} />);
  act(() => {
    fireEvent.click(
      screen.getByRole("button", {
        name:
          mode === "picture"
            ? "Change only the picture of First Tune"
            : "Change the video of First Tune",
      }),
    );
  });
  await settle();
  return screen.getByRole("dialog", {
    name:
      mode === "picture"
        ? "Choose the picture for First Tune"
        : "Choose the video for First Tune",
  });
}

const options = (dialog: HTMLElement) => within(dialog).getAllByRole("radio");
const labelOf = (radio: HTMLElement | undefined) =>
  radio?.closest("label") as HTMLElement;

async function press(dialog: HTMLElement, name: string) {
  act(() => {
    fireEvent.click(within(dialog).getByRole("button", { name }));
  });
  await settle();
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the video picker of a Song", () => {
  it("lists the media the text was timed to first, then the rest, with the current one marked", async () => {
    const calls = server();
    const dialog = await openPicker();

    const [both, tag, comment, hit] = options(dialog);
    expect(options(dialog)).toHaveLength(4);
    expect(labelOf(both)).toHaveTextContent(
      "From the text: its audio with its video",
    );
    expect(labelOf(tag)).toHaveTextContent("From the text: its video");
    expect(labelOf(comment)).toHaveTextContent("From a comment");
    expect(labelOf(hit)).toHaveTextContent("Search result");
    expect(calls.calls).toContain("GET /api/songs/5/videos");
    // The Song has the text's audio alone: the pick with its picture is
    // another one.
    expect(both).not.toBeChecked();
  });

  it("shows the text's audio with its video as one row, and sends both", async () => {
    server();
    const dialog = await openPicker();

    const row = labelOf(options(dialog)[0]);
    expect(row).toHaveTextContent("First Tune (music video)");
    expect(row).toHaveTextContent("Sound from: First Tune (audio)");
    expect(row).toHaveTextContent("3:34");
    expect(row.querySelector("img")).toHaveAttribute(
      "src",
      DETAILS[TAG]?.thumbnail,
    );

    act(() => {
      fireEvent.click(options(dialog)[0] as HTMLElement);
    });
    await press(dialog, "Use this video");
    expect(sent.video).toEqual([
      {
        videoUrl: AUDIO,
        picture: { url: TAG, gapMs: 3650 },
        browser: "this-browser",
      },
    ]);
  });

  it("shows each candidate's thumbnail, title and duration beside the Song's length", async () => {
    const calls = server();
    const dialog = await openPicker();

    expect(within(dialog).getByText("Song length 3:33")).toBeVisible();
    const hit = labelOf(options(dialog)[3]);
    expect(hit).toHaveTextContent("First Tune (official video)");
    expect(hit).toHaveTextContent("3:35");
    // A search hit's details came with it; the others are looked up.
    expect(
      calls.calls.filter((call) =>
        call.startsWith("GET /api/usdb/video-details"),
      ),
    ).not.toContain(
      `GET /api/usdb/video-details?url=${encodeURIComponent(HIT)}`,
    );
  });

  it("shows a candidate yt-dlp cannot read as unavailable, and the rest as usual", async () => {
    server({
      details: (url) =>
        url === COMMENT ? unavailable() : (DETAILS[url] ?? unavailable()),
    });
    const dialog = await openPicker();

    const comment = labelOf(options(dialog)[2]);
    expect(comment).toHaveTextContent("Unavailable");
    expect(comment).toHaveTextContent(COMMENT);
    expect(labelOf(options(dialog)[1])).toHaveTextContent(
      "First Tune (music video)",
    );
  });

  it("says when the search failed and still offers USDB's own links", async () => {
    server({
      candidates: candidates({
        candidates: [
          { url: TAG, source: "videoTag", details: null, picture: null },
        ],
        searchFailure: {
          code: "toolFailed",
          params: { tool: "yt-dlp", exitCode: 1 },
        },
      }),
    });
    const dialog = await openPicker();

    expect(within(dialog).getByText(/The video search failed/)).toBeVisible();
    expect(options(dialog)).toHaveLength(1);
  });

  it("says when the Song's length is unknown and when no video was found", async () => {
    server({
      candidates: candidates({ songLengthSeconds: null, candidates: [] }),
    });
    const dialog = await openPicker();

    expect(within(dialog).getByText("Song length unknown")).toBeVisible();
    expect(within(dialog).getByText("No videos found")).toBeVisible();
  });

  it("says why the picker could not open", async () => {
    server({ candidates: answer(502, { code: "usdbUnreachable" }) });
    const dialog = await openPicker();

    expect(within(dialog).getByRole("alert")).toHaveTextContent(/USDB/);
  });

  it("takes a pasted link instead of the listed videos once it is a web link", async () => {
    server();
    const dialog = await openPicker();
    const field = within(dialog).getByRole("textbox", {
      name: "Or paste a video link",
    });
    const use = within(dialog).getByRole("button", { name: "Use this video" });

    act(() => {
      fireEvent.change(field, { target: { value: "not a link" } });
    });
    expect(use).toHaveAttribute("aria-disabled", "true");
    expect(
      options(dialog).some((radio) => (radio as HTMLInputElement).checked),
    ).toBe(false);

    act(() => {
      fireEvent.change(field, {
        target: { value: " https://example.com/watch/42 " },
      });
    });
    await press(dialog, "Use this video");
    expect(sent.video).toEqual([
      {
        videoUrl: "https://example.com/watch/42",
        picture: null,
        browser: "this-browser",
      },
    ]);
  });

  it("is disabled on a read-only Library, with a notice that says why", async () => {
    server({ libraryReadOnly: true });
    const dialog = await openPicker();

    act(() => {
      fireEvent.click(options(dialog)[3] as HTMLElement);
    });
    expect(
      within(dialog).getByRole("button", { name: "Use this video" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(within(dialog).getByText(/\/songs/)).toBeVisible();
  });
});

describe("the picture picker of a Song", () => {
  it("offers each candidate as the video it shows, once, with the one the Song has marked", async () => {
    server({
      candidates: candidates({ current: AUDIO, currentPicture: TAG }),
    });
    const dialog = await openPicker("picture");

    expect(within(dialog).getByText(/The Song keeps its audio/)).toBeVisible();
    // The text's audio with its video shows as that video, the text's own.
    const [tag, comment, hit] = options(dialog);
    expect(options(dialog)).toHaveLength(3);
    expect(labelOf(tag)).toHaveTextContent("First Tune (music video)");
    expect(labelOf(tag)).toHaveTextContent("From the text: its video");
    expect(labelOf(tag)).toHaveTextContent("Now");
    expect(tag).toBeChecked();
    expect(labelOf(comment)).toHaveTextContent("From a comment");
    expect(labelOf(hit)).toHaveTextContent("Search result");
  });

  it("sends the chosen video alone to change the picture", async () => {
    server();
    const dialog = await openPicker("picture");

    act(() => {
      fireEvent.click(options(dialog)[0] as HTMLElement);
    });
    await press(dialog, "Use this picture");
    expect(sent.picture).toEqual([{ videoUrl: TAG, browser: "this-browser" }]);
    expect(sent.video).toBeUndefined();
  });
});

describe("a USDB result", () => {
  const RESULT: UsdbSong = {
    usdbId: 11,
    artist: "Placeholder Band",
    title: "First Tune",
    genre: "Pop",
    year: 1999,
    edition: "",
    golden: false,
    language: "English",
    creator: "someone",
    rating: 4.5,
    views: 1234,
    inLibrary: false,
    cover: "/api/usdb/songs/11/cover",
    tileColour: "sky",
  };
  const MIRROR = {
    state: { type: "fresh" },
    songs: 1,
    lastRefreshedMs: null,
    lastFullMs: null,
    nextFullMs: null,
    usdbSongs: null,
    newestChangeMs: null,
    lastFailure: null,
  };

  function usdbServer(download: () => unknown = () => ({ jobId: 7 })) {
    sent = {};
    return fakeLibraryServer({
      "GET /api/unlock": { unlocked: true },
      "POST /api/downloads": (_url: URL, init: RequestInit) => {
        (sent.download ??= []).push(JSON.parse(init.body as string));
        return download();
      },
      "GET /api/usdb/status": { state: "loggedIn" },
      "GET /api/usdb/mirror": MIRROR,
      "POST /api/usdb/mirror/refresh": MIRROR,
      "GET /api/usdb/songs": { songs: [RESULT], total: 1, offset: 0 },
      "GET /api/usdb/facets": { languages: [], genres: [], decades: [] },
    });
  }

  it("downloads at a tap with no choice of video: the server takes the text's own", async () => {
    window.localStorage.setItem("openstar.phoneId", "this-browser");
    usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    expect(screen.queryByRole("button", { name: /Choose/ })).toBeNull();
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Download First Tune" }),
      );
    });
    await settle();
    expect(sent.download).toEqual([{ usdbId: 11, browser: "this-browser" }]);
    expect(screen.getByText("Download started")).toBeVisible();
  });

  it("says why under the row when the server refuses", async () => {
    usdbServer(() => answer(409, { code: "usdbSongDownloading" }));
    await renderLive((store) => <Downloads store={store} />);
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Download First Tune" }),
      );
    });
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This song is already downloading",
    );
  });
});
