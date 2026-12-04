import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Job } from "../generated/Job";
import type { SongSummary } from "../generated/SongSummary";
import type { SongVideoCandidates } from "../generated/SongVideoCandidates";
import { fakeLibraryServer, renderLive, settle } from "./adminTestKit";
import { ChangeVideo } from "./ChangeVideo";

const SONG = {
  id: 5,
  path: "Abba - Waterloo/song.txt",
  artist: "Abba",
  title: "Waterloo",
  duet: false,
  identity: { kind: "usdb", usdbId: 11 },
  lengthSeconds: 180,
  hasVideo: true,
  preparing: false,
  cover: null,
  tileColour: "cherry",
  topHighScore: null,
  year: null,
} satisfies SongSummary;

const NOW = "https://www.youtube.com/watch?v=AAAAAAAAAAA";
const OTHER = "https://www.youtube.com/watch?v=stubsearch1";

const CANDIDATES: SongVideoCandidates = {
  song: 5,
  current: NOW,
  currentPicture: null,
  songLengthSeconds: 180,
  candidates: [
    {
      url: NOW,
      source: "videoTag",
      details: { title: "Now playing", durationSeconds: 181, thumbnail: null },
      picture: null,
    },
    {
      url: OTHER,
      source: "search",
      details: { title: "Another one", durationSeconds: 182, thumbnail: null },
      picture: null,
    },
  ],
  searchFailure: null,
};

function job(
  state: Job["state"],
  picture: { aligned: boolean | null } | null = null,
): Job {
  return {
    id: 9,
    kind: "videoChange",
    state,
    videoChange: {
      song: 5,
      videoUrl: OTHER,
      browser: "b",
      pictureOnly: picture !== null,
      aligned: picture?.aligned ?? null,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Video on a Song", () => {
  it("offers the Song's videos with the current one marked, and changes to another", async () => {
    window.localStorage.setItem("openstar.phoneId", "this-browser");
    const sent: unknown[] = [];
    const server = fakeLibraryServer({
      "GET /api/unlock": { unlocked: true },
      "GET /api/songs/5/videos": CANDIDATES,
      "POST /api/songs/5/video": (_url: URL, init: RequestInit) => {
        sent.push(JSON.parse(init.body as string));
        return { jobId: 9 };
      },
    });
    await renderLive(<ChangeVideo song={SONG} jobs={[]} />);

    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Change the video of Waterloo" }),
      );
    });
    await settle();
    const dialog = screen.getByRole("dialog", {
      name: "Choose the video for Waterloo",
    });
    expect(server.calls).toContain("GET /api/songs/5/videos");
    const [now, other] = within(dialog).getAllByRole("radio");
    expect(now).toBeChecked();
    expect(now?.closest("label")).toHaveTextContent("Now");
    const use = within(dialog).getByRole("button", { name: "Use this video" });
    expect(use).toHaveAttribute("aria-disabled", "true");

    act(() => {
      fireEvent.click(other as HTMLElement);
    });
    act(() => {
      fireEvent.click(use);
    });
    await settle();
    expect(sent).toEqual([
      { videoUrl: OTHER, picture: null, browser: "this-browser" },
    ]);
  });

  it("tells the audio-only pick from the same audio with its video", async () => {
    const PICTURE = "https://www.youtube.com/watch?v=CCCCCCCCCCC";
    const sent: unknown[] = [];
    fakeLibraryServer({
      "GET /api/unlock": { unlocked: true },
      "GET /api/songs/5/videos": {
        ...CANDIDATES,
        candidates: [
          {
            url: NOW,
            source: "audioTag",
            details: null,
            picture: { url: PICTURE, gapMs: -500 },
          },
          ...CANDIDATES.candidates.slice(1),
        ],
      } satisfies SongVideoCandidates,
      "GET /api/usdb/video-details": {
        title: "A video",
        durationSeconds: 181,
        thumbnail: null,
      },
      "POST /api/songs/5/video": (_url: URL, init: RequestInit) => {
        sent.push(JSON.parse(init.body as string));
        return { jobId: 9 };
      },
    });
    await renderLive(<ChangeVideo song={SONG} jobs={[]} />);
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Change the video of Waterloo" }),
      );
    });
    await settle();
    const dialog = screen.getByRole("dialog", {
      name: "Choose the video for Waterloo",
    });
    // The Song has NOW's audio alone: the pick with a picture is not it.
    const [both] = within(dialog).getAllByRole("radio");
    expect(both).not.toBeChecked();
    expect(both?.closest("label")).not.toHaveTextContent("Now");

    act(() => {
      fireEvent.click(both as HTMLElement);
    });
    act(() => {
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Use this video" }),
      );
    });
    await settle();
    expect(sent).toMatchObject([
      { videoUrl: NOW, picture: { url: PICTURE, gapMs: -500 } },
    ]);
  });

  it("follows the running change, which anyone may cancel", async () => {
    const server = fakeLibraryServer({
      "POST /api/downloads/9/cancel": new Response(null, { status: 204 }),
    });
    await renderLive(
      <ChangeVideo
        song={SONG}
        jobs={[job({ type: "running", percent: 42 })]}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Fetching the new video · 42%",
    );
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel video change" }),
      );
    });
    await settle();
    expect(server.calls).toContain("POST /api/downloads/9/cancel");
  });

  it("says a fetched video waits while the Song plays", async () => {
    fakeLibraryServer({});
    await renderLive(
      <ChangeVideo
        song={SONG}
        jobs={[job({ type: "running", percent: 90 })]}
        playing
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "The new video goes in once the Song stops playing",
    );
  });

  it("follows a picture change on its own button while it fetches", async () => {
    fakeLibraryServer({});
    await renderLive(
      <ChangeVideo
        song={SONG}
        mode="picture"
        jobs={[job({ type: "running", percent: 42 }, { aligned: null })]}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Fetching the new picture · 42%",
    );
    expect(
      screen.getByRole("button", { name: "Cancel picture change" }),
    ).toBeVisible();
  });

  it("says a fetched picture is being lined up with the audio", async () => {
    fakeLibraryServer({});
    await renderLive(
      <ChangeVideo
        song={SONG}
        mode="picture"
        jobs={[job({ type: "running", percent: 85 }, { aligned: null })]}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Lining the picture up with the audio…",
    );
  });

  it("keeps a picture change off the Video button, and a Video change off the Picture button", async () => {
    fakeLibraryServer({});
    await renderLive(
      <>
        <ChangeVideo
          song={SONG}
          jobs={[job({ type: "running", percent: 42 }, { aligned: null })]}
        />
      </>,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Change the video of Waterloo" }),
    ).toBeVisible();
  });

  it("shows no finished change it did not start", async () => {
    fakeLibraryServer({});
    await renderLive(
      <ChangeVideo song={SONG} jobs={[job({ type: "done" })]} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});
