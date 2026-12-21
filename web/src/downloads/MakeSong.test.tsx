import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FoundVideo } from "../generated/FoundVideo";
import type { SongMakerState } from "../generated/SongMakerState";
import { fakeLibraryServer, renderLive, settle } from "../admin/adminTestKit";
import { MakeSong } from "./MakeSong";

function video(id: string, more: Partial<FoundVideo> = {}): FoundVideo {
  return {
    url: `https://example.com/${id}`,
    details: {
      title: `Some Artist - Some Title (${id})`,
      durationSeconds: 213,
      thumbnail: `https://example.com/${id}.jpg`,
    },
    channel: "Some Channel",
    artist: "Some Artist",
    title: "Some Title",
    withoutSinging: false,
    ...more,
  };
}

const VIDEOS = [video("one"), video("two", { withoutSinging: true })];

function server(
  answers: Record<string, unknown> = {},
  state: SongMakerState = "ready",
) {
  return fakeLibraryServer({
    "GET /api/song-maker": { state },
    "GET /api/videos": { videos: VIDEOS },
    "POST /api/made-songs": { jobId: 7 },
    ...answers,
  });
}

const click = async (element: HTMLElement) => {
  act(() => {
    fireEvent.click(element);
  });
  await settle();
};

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const rows = () =>
  within(
    screen.getByRole("list", { name: "Videos to make a Song from" }),
  ).getAllByRole("listitem");
const row = (id: string) =>
  within(
    rows().find((item) => item.textContent.includes(`(${id})`)) ??
      expect.unreachable(`no video ${id}`),
  ).getByRole("button");

async function openSheet(id = "one") {
  await click(button("Find videos"));
  await click(row(id));
  return screen.getByRole("dialog", { name: "Make a Song" });
}

beforeEach(() => {
  window.localStorage.setItem("openstar.phoneId", "this-browser");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("MakeSong", () => {
  it("shows nothing until something is typed, and asks nothing", async () => {
    const fake = server();
    await renderLive(<MakeSong search="  " />);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(fake.calls).toEqual([]);
  });

  it("finds videos for the search words when asked, not while typing", async () => {
    const fake = server();
    await renderLive(<MakeSong search=" some artist some title " />);
    expect(fake.calls.some((c) => c.startsWith("GET /api/videos"))).toBe(false);

    await click(button("Find videos"));

    expect(fake.calls).toContain(
      "GET /api/videos?search=some+artist+some+title",
    );
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveTextContent("Some Artist - Some Title (one)");
    expect(rows()[0]).toHaveTextContent("Some Channel · 3:33");
    expect(rows()[1]).toHaveTextContent("No singing");
  });

  it("starts from the guessed names, with the corrected ones and the language", async () => {
    const bodies: unknown[] = [];
    server({
      "POST /api/made-songs": (_: URL, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return { jobId: 7 };
      },
    });
    await renderLive(<MakeSong search="some title" />);
    const sheet = within(await openSheet());
    expect(sheet.getByLabelText("Artist")).toHaveValue("Some Artist");

    fireEvent.change(sheet.getByLabelText("Title"), {
      target: { value: " Right Title " },
    });
    fireEvent.change(sheet.getByLabelText("Sung in"), {
      target: { value: "da" },
    });
    await click(sheet.getByRole("button", { name: "Make the Song" }));

    expect(bodies).toEqual([
      {
        videoUrl: "https://example.com/one",
        artist: "Some Artist",
        title: "Right Title",
        language: "da",
        browser: "this-browser",
      },
    ]);
    // Once the sheet has slid away, the list is there again.
    await screen.findByRole("list", { name: "Videos to make a Song from" });
    expect(rows()[0]).toHaveTextContent("Started");
  });

  it("asks for the Admin PIN first when there is no Unlock", async () => {
    server({
      "POST /api/made-songs": () =>
        new Response(JSON.stringify({ code: "unlockRequired" }), {
          status: 401,
        }),
    });
    await renderLive(<MakeSong search="some title" />);
    const sheet = within(await openSheet());
    await click(sheet.getByRole("button", { name: "Make the Song" }));
    expect(screen.getByRole("dialog", { name: /PIN/ })).toBeInTheDocument();
  });

  it("says why a start is refused, and warns of a video without singing", async () => {
    server({
      "POST /api/made-songs": () =>
        new Response(JSON.stringify({ code: "songInLibrary" }), {
          status: 409,
        }),
    });
    await renderLive(<MakeSong search="some title" />);
    const sheet = within(await openSheet("two"));
    expect(
      sheet.getByText(/karaoke or instrumental version/),
    ).toBeInTheDocument();
    await click(sheet.getByRole("button", { name: "Make the Song" }));
    expect(sheet.getByRole("alert")).toHaveTextContent(
      "This song is already in the Library",
    );
  });

  it("needs an artist and a title", async () => {
    const fake = server();
    await renderLive(<MakeSong search="some title" />);
    const sheet = within(await openSheet());
    fireEvent.change(sheet.getByLabelText("Artist"), {
      target: { value: "  " },
    });
    await click(sheet.getByRole("button", { name: "Make the Song" }));
    expect(fake.calls).not.toContain("POST /api/made-songs");
  });

  it("says when no Song maker is set up, folded on the Stage", async () => {
    server({}, "notSetUp");
    await renderLive(<MakeSong search="some title" foldOwnerDetail />);
    expect(screen.getByText(/isn't set up yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Find videos" })).toBeNull();
    expect(button("For the owner")).toHaveAttribute("aria-expanded", "false");
  });

  it("asks an unreachable Song maker again by hand", async () => {
    let state: SongMakerState = "unreachable";
    server({ "GET /api/song-maker": () => ({ state }) });
    await renderLive(<MakeSong search="some title" />);
    expect(screen.getByText(/doesn't answer right now/)).toBeInTheDocument();
    state = "ready";
    await click(button("Check again"));
    expect(button("Find videos")).toBeInTheDocument();
  });

  it("says when the search failed", async () => {
    server({
      "GET /api/videos": () =>
        new Response(
          JSON.stringify({ code: "videoTooLong", params: { maxMinutes: 15 } }),
          { status: 409 },
        ),
    });
    await renderLive(<MakeSong search="https://example.com/long" />);
    await click(button("Find videos"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "longer than 15 minutes",
    );
  });
});
