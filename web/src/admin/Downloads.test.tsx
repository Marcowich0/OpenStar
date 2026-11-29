import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UsdbFacets } from "../generated/UsdbFacets";
import type { UsdbMirrorStatus } from "../generated/UsdbMirrorStatus";
import type { UsdbSearchResults } from "../generated/UsdbSearchResults";
import type { UsdbSong } from "../generated/UsdbSong";
import type { UsdbState } from "../generated/UsdbState";
import { fakeLibraryServer, renderLive, settle } from "./adminTestKit";
import { Downloads } from "./Downloads";

function usdbSong(
  usdbId: number,
  artist: string,
  title: string,
  inLibrary = false,
): UsdbSong {
  return {
    usdbId,
    artist,
    title,
    genre: "Pop",
    year: 1999,
    edition: "",
    golden: false,
    language: "English",
    creator: "someone",
    rating: 4.5,
    views: 1234,
    inLibrary,
    cover: `/api/usdb/songs/${String(usdbId)}/cover`,
    tileColour: "sky",
  };
}

const SONGS = [
  usdbSong(11, "Placeholder Band", "First Tune", true),
  usdbSong(12, "Other Artist", "Second Tune"),
];

function results(
  songs: UsdbSong[],
  total = songs.length,
  offset = 0,
): UsdbSearchResults {
  return { songs, total, offset };
}

function mirror(
  state: UsdbMirrorStatus["state"],
  songs = 2,
  lastFailure: UsdbMirrorStatus["lastFailure"] = null,
  more: Partial<UsdbMirrorStatus> = {},
): UsdbMirrorStatus {
  return {
    state,
    songs,
    lastRefreshedMs: null,
    lastFullMs: null,
    nextFullMs: null,
    usdbSongs: null,
    newestChangeMs: null,
    lastFailure,
    ...more,
  };
}

const FACETS: UsdbFacets = {
  languages: [
    { name: "English", count: 2 },
    { name: "German", count: 1 },
  ],
  genres: [{ name: "Pop", count: 2 }],
  decades: [
    { decade: 1990, count: 2 },
    { decade: 1980, count: 1 },
  ],
};

function usdbServer(
  answers: {
    status?: UsdbState;
    mirror?: UsdbMirrorStatus | (() => UsdbMirrorStatus);
    songs?: UsdbSearchResults | ((url: URL) => UsdbSearchResults);
  } = {},
) {
  const status = { state: answers.status ?? "loggedIn" };
  const mirrorStatus = answers.mirror ?? mirror({ type: "fresh" });
  return fakeLibraryServer({
    "GET /api/usdb/status": status,
    "GET /api/usdb/mirror": mirrorStatus,
    "POST /api/usdb/mirror/refresh": mirrorStatus,
    "POST /api/usdb/mirror/update": () =>
      mirror({ type: "refreshing", full: false, percent: null }),
    "POST /api/usdb/mirror/refetch": () =>
      mirror({ type: "refreshing", full: true, percent: null }),
    "GET /api/usdb/songs": answers.songs ?? results(SONGS),
    "GET /api/usdb/facets": FACETS,
  });
}

const list = () => screen.getByRole("list", { name: "USDB songs" });
const rows = () => within(list()).getAllByRole("listitem");
const notices = () => {
  const box = document.querySelector("[data-section-notices]");
  if (!(box instanceof HTMLElement)) throw new Error("no notices");
  return box;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

const click = async (element: HTMLElement) => {
  act(() => {
    fireEvent.click(element);
  });
  await settle();
};

const songCalls = (server: { calls: string[] }) =>
  server.calls.filter((call) => call.startsWith("GET /api/usdb/songs"));

describe("the Downloads page", () => {
  it("lists the mirror's songs with cover, title, artist, facts, rating and views", async () => {
    usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    const [first, second] = rows();
    expect(first).toHaveTextContent("First Tune");
    expect(first).toHaveTextContent("Placeholder Band");
    expect(first).toHaveTextContent("4.5");
    expect(first).toHaveTextContent("1,234 views");
    expect(first).toHaveTextContent("English · 1999 · Pop");
    expect(first?.querySelector("img")).toHaveAttribute(
      "src",
      "/api/usdb/songs/11/cover",
    );
    expect(second).toHaveTextContent("Second Tune");
  });

  it("marks only the songs already in the Library", async () => {
    usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    const [first, second] = rows();
    expect(within(first as HTMLElement).getByText("In Library")).toBeVisible();
    expect(within(second as HTMLElement).queryByText("In Library")).toBeNull();
  });

  it("searches the mirror as you type", async () => {
    const server = usdbServer({
      songs: (url) =>
        results(
          url.searchParams.get("search") === "other" ? SONGS.slice(1) : SONGS,
        ),
    });
    await renderLive((store) => <Downloads store={store} />);

    act(() => {
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "other" },
      });
    });
    await settle();

    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("Second Tune");
    expect(server.calls).toContain(
      "GET /api/usdb/songs?search=other&sort=views",
    );
  });

  it("searches only the field asked for once there are words", async () => {
    const server = usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    await click(screen.getByRole("radio", { name: "Edition or album" }));
    expect(songCalls(server)).toEqual(["GET /api/usdb/songs?sort=views"]);
    expect(screen.getByRole("searchbox")).toHaveAttribute(
      "placeholder",
      "Search editions",
    );

    act(() => {
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "singstar" },
      });
    });
    await settle();

    expect(server.calls).toContain(
      "GET /api/usdb/songs?search=singstar&field=edition&sort=views",
    );
    expect(server.calls).toContain(
      "GET /api/usdb/facets?search=singstar&field=edition",
    );
  });

  it("sorts by views first, and by another order when asked", async () => {
    const server = usdbServer();
    await renderLive((store) => <Downloads store={store} />);
    expect(server.calls).toContain("GET /api/usdb/songs?sort=views");

    await click(screen.getByRole("radio", { name: "Best rated" }));
    expect(server.calls).toContain("GET /api/usdb/songs?sort=rating");
    expect(screen.getByRole("radio", { name: "Best rated" })).toBeChecked();

    await click(screen.getByRole("radio", { name: "Artist A–Z" }));
    expect(server.calls).toContain("GET /api/usdb/songs?sort=artist");
  });

  it("filters by a language with its count, and lets the filter go again", async () => {
    const server = usdbServer();
    await renderLive((store) => <Downloads store={store} />);
    const languages = screen.getByRole("radiogroup", { name: "Language" });
    expect(
      within(languages).getByRole("radio", { name: "German 1" }),
    ).toBeVisible();

    await click(within(languages).getByRole("radio", { name: "German 1" }));

    expect(server.calls).toContain(
      "GET /api/usdb/songs?language=German&sort=views",
    );
    expect(server.calls).toContain("GET /api/usdb/facets?language=German");
    expect(
      screen.getByRole("button", { name: "Sort and filter (1 on)" }),
    ).toBeInTheDocument();

    // The filter shows as a chip above the results; pressing it removes it.
    await click(
      screen.getByRole("button", { name: "Remove the filter German" }),
    );
    expect(
      within(languages).getByRole("radio", { name: "German 1" }),
    ).not.toBeChecked();
    expect(
      screen.queryByRole("button", { name: "Remove the filter German" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sort and filter" }),
    ).toBeInTheDocument();
  });

  it("combines a decade, Golden Notes only and hiding songs in the Library", async () => {
    const server = usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    await click(screen.getByRole("radio", { name: "1980s 1" }));
    await click(screen.getByRole("button", { name: "Golden Notes only" }));
    await click(
      screen.getByRole("button", { name: "Hide songs in the Library" }),
    );

    expect(songCalls(server).at(-1)).toBe(
      "GET /api/usdb/songs?decade=1980&golden=true&notInLibrary=true&sort=views",
    );

    const [clear] = screen.getAllByRole("button", { name: "Clear filters" });
    if (clear === undefined) throw new Error("no Clear filters");
    await click(clear);
    expect(
      screen.getByRole("button", { name: "Golden Notes only" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("radio", { name: "1980s 1" })).not.toBeChecked();
    expect(
      screen.queryByRole("button", { name: /Remove the filter/ }),
    ).toBeNull();
  });

  it("says how many match, and shows more a page at a time", async () => {
    const server = usdbServer({
      songs: (url) =>
        url.searchParams.get("offset") === "2"
          ? results([usdbSong(13, "Third Band", "Third Tune")], 3, 2)
          : results(SONGS, 3),
    });
    await renderLive((store) => <Downloads store={store} />);

    expect(screen.getByText("All 3 USDB songs")).toBeVisible();
    expect(screen.getByText("Showing 2 of 3 songs")).toBeVisible();

    await click(screen.getByRole("button", { name: "Show more songs" }));

    expect(server.calls).toContain("GET /api/usdb/songs?sort=views&offset=2");
    expect(rows()).toHaveLength(3);
    expect(rows()[2]).toHaveTextContent("Third Tune");
    expect(
      screen.queryByRole("button", { name: "Show more songs" }),
    ).toBeNull();
  });

  it("says so when nothing matches, and when nothing is mirrored", async () => {
    usdbServer({ songs: results([]) });
    await renderLive((store) => <Downloads store={store} />);
    expect(screen.getByText("No USDB songs are here yet")).toBeVisible();

    act(() => {
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "nobody" },
      });
    });
    await settle();

    expect(screen.getByText("No USDB songs match")).toBeVisible();
    expect(screen.getByText("0 songs match")).toBeVisible();
  });

  it("asks for a fresh mirror once when it opens", async () => {
    const server = usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    expect(server.count("POST /api/usdb/mirror/refresh")).toBe(1);
  });

  it("checks for new songs by hand without the Admin PIN", async () => {
    const server = usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    await click(screen.getByRole("button", { name: "Check for new songs" }));

    expect(server.count("POST /api/usdb/mirror/update")).toBe(1);
    expect(screen.queryByText("Admin PIN")).toBeNull();
    expect(screen.getByText("Updating the USDB list…")).toBeVisible();
    // A run goes: neither button starts another.
    expect(
      screen.getByRole("button", { name: "Check for new songs" }),
    ).toBeDisabled();
  });

  it("says how many songs are here of USDB's, when it was updated and when the next full refetch is due", async () => {
    const now = Date.now();
    usdbServer({
      mirror: mirror({ type: "fresh" }, 48_000, null, {
        usdbSongs: 48_213,
        lastRefreshedMs: now - 5 * 60_000,
        lastFullMs: now - 24 * 60 * 60_000,
        nextFullMs: now + 6 * 24 * 60 * 60_000,
        newestChangeMs: Date.UTC(2026, 10, 28, 12),
      }),
    });
    await renderLive((store) => <Downloads store={store} />);

    const stats = screen.getByRole("region", { name: "USDB song list" });
    expect(stats).toHaveTextContent("48,000 USDB songs, up to date");
    expect(stats).toHaveTextContent("Songs here48,000of 48,213 on USDB");
    expect(stats).toHaveTextContent("Last updated5 minutes ago");
    expect(stats).toHaveTextContent("Newest change on USDBNov 28, 2026");
    expect(stats).toHaveTextContent("Next full refetchin 6 days");
  });

  it("starts a full refetch by hand without the Admin PIN", async () => {
    const server = usdbServer();
    await renderLive((store) => <Downloads store={store} />);

    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Fetch the whole list again" }),
      );
    });
    await settle();

    expect(server.count("POST /api/usdb/mirror/refetch")).toBe(1);
    expect(screen.queryByText("Admin PIN")).toBeNull();
    expect(
      screen.getByText("Fetching the whole USDB list again…"),
    ).toBeVisible();
  });

  it("says how to set the credentials when they are missing", async () => {
    usdbServer({
      status: "credentialsMissing",
      mirror: mirror(
        { type: "unavailable", reason: { code: "usdbCredentialsMissing" } },
        0,
      ),
      songs: results([]),
    });
    await renderLive((store) => <Downloads store={store} />);

    const text = notices().textContent;
    expect(text).toContain("OPENSTAR_USDB_USERNAME");
    expect(text).toContain("OPENSTAR_USDB_PASSWORD");
    expect(text).toContain("_FILE");
    // The Admin area is the owner's: the full text, shown, with no fold.
    expect(notices().querySelector("p")).toBeVisible();
    expect(screen.queryByRole("button", { name: "For the owner" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Fetch the whole list again" }),
    ).toBeDisabled();
  });

  it("shows “USDB login failed” after a failed login", async () => {
    usdbServer({ status: "loginFailed" });
    await renderLive((store) => <Downloads store={store} />);

    expect(notices()).toHaveTextContent(
      "USDB login failed. Check OPENSTAR_USDB_USERNAME and OPENSTAR_USDB_PASSWORD, then restart OpenStar.",
    );
    expect(screen.queryByRole("button", { name: "For the owner" })).toBeNull();
  });

  it("shows the fill's progress and the songs mirrored so far, and follows the mirror's notices", async () => {
    let status = mirror({ type: "filling", percent: 10 }, 300);
    const server = usdbServer({ mirror: () => status });
    const live = await renderLive((store) => <Downloads store={store} />);
    const panel = () => screen.getByRole("region", { name: "USDB song list" });

    expect(panel()).toHaveTextContent(
      "Fetching USDB's song list: 10% (300 songs so far)",
    );
    expect(
      screen.getByRole("progressbar", { name: "Progress of the USDB list" }),
    ).toHaveAttribute("aria-valuenow", "10");
    expect(rows()).toHaveLength(2);
    const searches = server.calls.filter((c) =>
      c.startsWith("GET /api/usdb/songs"),
    );

    status = mirror({ type: "filling", percent: 40 }, 1200);
    await live.changed("usdbMirror");

    expect(panel()).toHaveTextContent(
      "Fetching USDB's song list: 40% (1,200 songs so far)",
    );
    expect(
      server.calls.filter((c) => c.startsWith("GET /api/usdb/songs")).length,
    ).toBeGreaterThan(searches.length);
  });

  it("says why the last mirror run failed", async () => {
    usdbServer({
      mirror: mirror({ type: "stale" }, 2, {
        code: "usdbGaveUp",
        params: { status: 503 },
      }),
    });
    await renderLive((store) => <Downloads store={store} />);

    expect(notices()).toHaveTextContent(
      "The last update of the USDB list failed",
    );
    expect(notices()).toHaveTextContent("503");
  });
});
