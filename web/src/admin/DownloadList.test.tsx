import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Job } from "../generated/Job";
import type { JobState } from "../generated/JobState";
import type { PartySnapshot } from "../generated/PartySnapshot";
import { fakeLibraryServer, renderLive, settle } from "./adminTestKit";
import { DownloadList } from "./DownloadList";

/** As the server does: only an ended job says when it ended. */
const ended = (state: JobState, endedMs: number) =>
  state.type === "queued" || state.type === "running" ? {} : { endedMs };

function download(
  id: number,
  state: JobState,
  {
    title = `Tune ${String(id)}`,
    rate = null,
    browser = "some-phone",
    song = null,
    endedMs = Date.now(),
  }: {
    title?: string | null;
    rate?: { bytesPerSecond: number | null; etaSeconds: number | null } | null;
    browser?: string;
    song?: number | null;
    /** For one that ended: when. */
    endedMs?: number;
  } = {},
): Job {
  return {
    id,
    kind: "download",
    state,
    ...ended(state, endedMs),
    download: {
      usdbId: 100 + id,
      artist: title === null ? null : "Placeholder Band",
      title,
      browser,
      rate,
      song,
    },
  };
}

const MIB = 1024 * 1024;

const rows = (list?: string) =>
  screen
    .getAllByRole("list", list === undefined ? {} : { name: list })
    .flatMap((element) => within(element).getAllByRole("listitem"));
const titles = (list: string) =>
  rows(list).map((item) => item.querySelector("h4")?.textContent);
const row = (text: string) =>
  rows().find((item) => item.textContent.includes(text)) ??
  expect.unreachable(`no row with ${text}`);

/** The Phone id of the browser under test. */
const THIS_BROWSER = "this-browser";

const finishedHere = (id: number, song: number | null = 40) =>
  download(id, { type: "done" }, { browser: THIS_BROWSER, song });

const addToQueue = (item: HTMLElement) =>
  within(item).queryByRole("button", { name: "Add to Queue" });

/** The Party with Bo (member 1, on this browser) and `queue`. */
function partyWith(queue: PartySnapshot["queue"]): PartySnapshot {
  return {
    partyId: "p1",
    stageId: "main",
    joinCode: "4821",
    startedAtMs: 1,
    members: [
      {
        memberId: 1,
        identity: {
          kind: "guest",
          name: "Bo",
          avatar: { kind: "builtIn", key: "flame" },
          difficulty: "medium",
        },
        colour: "sky",
        favouriteTaken: false,
        onPhone: true,
        singing: false,
      },
    ],
    phones: [{ phoneId: THIS_BROWSER, memberId: 1 }],
    queue,
    head: queue[0]?.requestId ?? null,
    lineUp: null,
    playing: null,
    results: null,
    localMics: [],
  };
}

describe("DownloadList", () => {
  beforeEach(() => {
    window.localStorage.setItem("openstar.phoneId", THIS_BROWSER);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("lists what runs and waits, and apart from it what ended in the last day, the newest first", async () => {
    const ago = (minutes: number) => Date.now() - minutes * 60_000;
    fakeLibraryServer({
      "GET /api/jobs": {
        jobs: [
          download(9, { type: "done" }, { endedMs: ago(25 * 60) }),
          download(1, { type: "done" }, { endedMs: ago(3 * 60) }),
          download(
            2,
            { type: "failed", reason: { code: "videoDownloadFailed" } },
            { endedMs: ago(10) },
          ),
          download(
            3,
            { type: "failed", reason: { code: "jobCancelled" } },
            { endedMs: ago(5) },
          ),
          { id: 4, kind: "loudness", state: { type: "done" } },
          download(
            5,
            { type: "running", percent: 50 },
            { rate: { bytesPerSecond: 2.5 * MIB, etaSeconds: 75 } },
          ),
          download(6, { type: "queued" }, { title: null }),
        ],
      },
    });
    await renderLive((store) => <DownloadList store={store} />);

    expect(titles("Downloading now")).toEqual(["Tune 5", "USDB song 106"]);
    // Tune 9 ended more than a day ago.
    expect(titles("Last 24 hours")).toEqual(["Tune 3", "Tune 2", "Tune 1"]);
    expect(row("USDB song 106")).toHaveTextContent("Waiting for a free slot");
    const running = row("Tune 5");
    expect(running).toHaveTextContent("50%");
    expect(running).toHaveTextContent("2.5 MiB/s");
    expect(running).toHaveTextContent("1:15 left");
    expect(within(running).getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "50",
    );
    expect(row("Tune 3")).toHaveTextContent("Cancelled · 5 minutes ago");
    expect(row("Tune 2")).toHaveTextContent(
      "Failed: The video couldn't be downloaded",
    );
    expect(row("Tune 1")).toHaveTextContent("In the Library · 3 hours ago");
    // Only waiting and running Downloads can be cancelled.
    expect(
      within(row("USDB song 106")).getByRole("button", { name: "Cancel" }),
    ).toBeVisible();
    expect(
      within(running).getByRole("button", { name: "Cancel" }),
    ).toBeVisible();
    for (const ended of ["Tune 1", "Tune 2", "Tune 3"])
      expect(within(row(ended)).queryByRole("button")).toBeNull();
  });

  it("follows every Download live over the WebSocket", async () => {
    fakeLibraryServer({
      "GET /api/jobs": { jobs: [download(1, { type: "queued" })] },
    });
    const live = await renderLive((store) => <DownloadList store={store} />);
    expect(row("Tune 1")).toHaveTextContent("Waiting for a free slot");

    await live.receive({
      type: "jobChanged",
      job: download(
        1,
        { type: "running", percent: 42 },
        { rate: { bytesPerSecond: 512 * 1024, etaSeconds: null } },
      ),
    });
    expect(row("Tune 1")).toHaveTextContent("42%");
    expect(row("Tune 1")).toHaveTextContent("512 KiB/s");

    // A Download another browser started appears at once.
    await live.receive({
      type: "jobChanged",
      job: download(2, { type: "queued" }),
    });
    expect(rows()).toHaveLength(2);

    await live.receive({
      type: "jobChanged",
      job: download(1, { type: "done" }),
    });
    expect(row("Tune 1")).toHaveTextContent("In the Library");
    expect(row("Tune 1")).not.toHaveTextContent("KiB/s");
  });

  it("cancels a Download without asking for the PIN", async () => {
    const server = fakeLibraryServer({
      "GET /api/jobs": {
        jobs: [download(7, { type: "running", percent: null })],
      },
      "POST /api/downloads/7/cancel": () => new Response(null, { status: 204 }),
    });
    await renderLive((store) => <DownloadList store={store} />);
    expect(row("Tune 7")).toHaveTextContent("Starting…");

    act(() => {
      fireEvent.click(
        within(row("Tune 7")).getByRole("button", { name: "Cancel" }),
      );
    });
    await settle();
    expect(server.count("POST /api/downloads/7/cancel")).toBe(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says when a cancel did not reach the server", async () => {
    fakeLibraryServer({
      "GET /api/jobs": { jobs: [download(8, { type: "queued" })] },
      "POST /api/downloads/8/cancel": () => new Response(null, { status: 404 }),
    });
    await renderLive((store) => <DownloadList store={store} />);
    act(() => {
      fireEvent.click(
        within(row("Tune 8")).getByRole("button", { name: "Cancel" }),
      );
    });
    await settle();
    expect(within(row("Tune 8")).getByRole("alert")).toHaveTextContent(
      "The Download could not be cancelled",
    );
  });

  it("says so when nothing downloads, and keeps no list of the old ones", async () => {
    fakeLibraryServer({
      "GET /api/jobs": {
        jobs: [download(1, { type: "done" }, { endedMs: 1 })],
      },
    });
    await renderLive((store) => <DownloadList store={store} />);
    expect(screen.getByText("Nothing is downloading")).toBeVisible();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("shows the newest eight of the last day, and all of them when asked", async () => {
    fakeLibraryServer({
      "GET /api/jobs": {
        jobs: Array.from({ length: 11 }, (_, id) =>
          download(id, { type: "done" }, { endedMs: Date.now() - 1000 + id }),
        ),
      },
    });
    await renderLive((store) => <DownloadList store={store} />);
    expect(rows("Last 24 hours")).toHaveLength(8);
    expect(titles("Last 24 hours")[0]).toBe("Tune 10");

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show all 11" }));
    });
    expect(rows("Last 24 hours")).toHaveLength(11);
  });

  it("offers Add to Queue only on the browser that started a finished Download, once its Song is in the Library", async () => {
    fakeLibraryServer({
      "GET /api/jobs": {
        jobs: [
          finishedHere(1),
          download(2, { type: "done" }, { song: 41 }),
          finishedHere(3, null),
          download(
            4,
            { type: "failed", reason: { code: "videoDownloadFailed" } },
            { browser: THIS_BROWSER },
          ),
          download(
            5,
            { type: "failed", reason: { code: "jobCancelled" } },
            { browser: THIS_BROWSER },
          ),
          download(
            6,
            { type: "running", percent: 50 },
            { browser: THIS_BROWSER },
          ),
        ],
      },
    });
    await renderLive((store) => <DownloadList store={store} />);

    expect(addToQueue(row("Tune 1"))).toBeVisible();
    // Another browser's Download, one whose Song is not in the Library
    // index yet, a failed, a cancelled and a running one: no button.
    for (const other of ["Tune 2", "Tune 3", "Tune 4", "Tune 5", "Tune 6"])
      expect(addToQueue(row(other))).toBeNull();
  });

  it("shows the button once the finished Download names its Song", async () => {
    fakeLibraryServer({
      "GET /api/jobs": {
        jobs: [
          download(
            1,
            { type: "running", percent: 90 },
            { browser: THIS_BROWSER },
          ),
        ],
      },
    });
    const live = await renderLive((store) => <DownloadList store={store} />);
    expect(addToQueue(row("Tune 1"))).toBeNull();

    await live.receive({ type: "jobChanged", job: finishedHere(1) });
    expect(addToQueue(row("Tune 1"))).toBeVisible();
  });

  it("adds a Request for the new Song without asking for the PIN", async () => {
    fakeLibraryServer({ "GET /api/jobs": { jobs: [finishedHere(1)] } });
    const live = await renderLive((store) => <DownloadList store={store} />);
    await live.receive({
      type: "liveState",
      stageId: "main",
      party: partyWith([]),
      isStage: false,
    });

    act(() => {
      fireEvent.click(addToQueue(row("Tune 1")) ?? expect.unreachable());
    });
    await settle();
    expect(live.sent()).toContainEqual({
      type: "addRequest",
      songId: 40,
      requestedPlayers: null,
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    const request = {
      requestId: 9,
      kind: "song" as const,
      songId: 40,
      requestedPlayers: [1],
      adder: 1,
    };
    await live.receive({
      type: "partyChanged",
      party: partyWith([request]),
      change: {
        actor: { kind: "member", memberId: 1 },
        event: {
          code: "requestAdded",
          params: { requestId: 9, songId: 40, title: "Tune 1" },
        },
      },
    });
    expect(row("Tune 1")).toHaveTextContent("Added to the Queue");
    expect(addToQueue(row("Tune 1"))).toBeNull();
  });

  it("says why the Request was refused", async () => {
    fakeLibraryServer({ "GET /api/jobs": { jobs: [finishedHere(1)] } });
    const live = await renderLive((store) => <DownloadList store={store} />);

    act(() => {
      fireEvent.click(addToQueue(row("Tune 1")) ?? expect.unreachable());
    });
    await settle();
    await live.receive({ type: "rejected", reason: { code: "notInParty" } });
    expect(within(row("Tune 1")).getByRole("alert")).toHaveTextContent(
      "Join the Party first",
    );
    expect(addToQueue(row("Tune 1"))).toBeVisible();
  });

  it("shows a Song being made from a video with its step, and queues it when done", async () => {
    const made = (state: JobState, song: number | null = null): Job => ({
      id: 9,
      kind: "makeSong",
      state,
      ...ended(state, Date.now()),
      makeSong: {
        artist: "Placeholder Band",
        title: "Made Tune",
        videoUrl: "https://example.com/v",
        browser: THIS_BROWSER,
        step: state.type === "running" ? "listening" : null,
        song,
      },
    });
    fakeLibraryServer({
      "GET /api/jobs": { jobs: [made({ type: "running", percent: 41 })] },
    });
    const live = await renderLive((store) => <DownloadList store={store} />);
    expect(row("Made Tune")).toHaveTextContent(
      "41% · Listening to the singing",
    );
    expect(
      within(row("Made Tune")).getByRole("button", { name: "Cancel" }),
    ).toBeInTheDocument();

    await live.receive({ type: "jobChanged", job: made({ type: "done" }, 40) });
    expect(row("Made Tune")).toHaveTextContent("In the Library");
    expect(addToQueue(row("Made Tune"))).toBeInTheDocument();
  });
});
