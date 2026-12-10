import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fakeLibraryServer,
  renderLive,
  settle,
} from "../../admin/adminTestKit";
import type { PartySnapshot } from "../../generated/PartySnapshot";
import type { UsdbMirrorStatus } from "../../generated/UsdbMirrorStatus";
import type { UsdbSong } from "../../generated/UsdbSong";
import type { UsdbState } from "../../generated/UsdbState";
import { Button } from "../../ui/Button";
import { SCENES } from "../frame/sceneComponents";
import { StageFrame } from "../frame/StageFrame";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const party: PartySnapshot = {
  partyId: "p",
  stageId: "main",
  joinCode: "4821",
  startedAtMs: 1,
  members: [],
  phones: [],
  queue: [],
  head: null,
  lineUp: null,
  playing: null,
  results: null,
  localMics: [],
};

const song = (usdbId: number, title: string): UsdbSong => ({
  usdbId,
  artist: "Placeholder Band",
  title,
  genre: "Pop",
  year: 1999,
  edition: "",
  golden: false,
  language: "English",
  creator: "someone",
  rating: 4.5,
  views: 1234,
  inLibrary: false,
  cover: `/api/usdb/songs/${String(usdbId)}/cover`,
  tileColour: "sky",
});

const FRESH: UsdbMirrorStatus = {
  state: { type: "fresh" },
  songs: 2,
  lastRefreshedMs: null,
  lastFullMs: null,
  nextFullMs: null,
  usdbSongs: null,
  newestChangeMs: null,
  lastFailure: null,
};

const answer = (code: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status: code,
    headers: { "Content-Type": "application/json" },
  });

function usdbServer(state: UsdbState = "loggedIn") {
  return fakeLibraryServer({
    "GET /api/usdb/status": { state },
    "GET /api/usdb/mirror": FRESH,
    "POST /api/usdb/mirror/refresh": FRESH,
    "GET /api/usdb/songs": {
      songs: [song(11, "First Tune"), song(12, "Second Tune")],
      total: 2,
      offset: 0,
    },
    "GET /api/usdb/facets": { languages: [], genres: [], decades: [] },
    "GET /api/jobs": { jobs: [] },
    "GET /api/usdb/songs/11/videos": {
      usdbId: 11,
      songLengthSeconds: 213,
      candidates: [
        {
          url: "https://www.youtube.com/watch?v=stubsearch1",
          source: "search",
          details: { title: "First Tune", durationSeconds: 215, thumbnail: "" },
        },
      ],
      searchFailure: null,
    },
    "POST /api/downloads": () => answer(401, { code: "unlockRequired" }),
  });
}

/** The song browser as a stand-in with one default button (see `StageFrame.test.tsx`). */
function BrowserStandIn() {
  return (
    <span data-stage-default>
      <Button onPress={() => {}}>Browse</Button>
    </span>
  );
}

async function setup(state: UsdbState = "loggedIn") {
  const server = usdbServer(state);
  const view = await renderLive((store) => (
    <StageFrame
      store={store}
      scenes={{ ...SCENES, songBrowser: { component: BrowserStandIn } }}
    />
  ));
  await view.receive({
    type: "liveState",
    stageId: "main",
    party,
    isStage: true,
  });
  return { server, ...view };
}

function key(key: string) {
  act(() => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
  });
}

/**
 * jsdom lays nothing out: gives every focusable in the open overlay a row of
 * its own, in document order, so ↓ and ↑ walk them in that order.
 */
function stackFocusables(dialog: HTMLElement) {
  dialog
    .querySelectorAll<HTMLElement>("button, [data-stage-focus]")
    .forEach((element, index) => {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
        new DOMRect(100, 100 + index * 100, 200, 60),
      );
    });
}

const overlay = () => screen.getByRole("dialog", { name: "Download songs" });
/** The overlay, also while a dialog above it hides it from the accessibility tree. */
const overlayOpen = () =>
  document.querySelector('[data-overlay="downloads"]') !== null;
const searchBox = () =>
  within(overlay()).getByRole("searchbox", {
    name: "Search USDB",
  });

async function openDownloads() {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Backstage" }));
  });
  const rail = screen.getByRole("navigation", { name: "Backstage sections" });
  act(() => {
    fireEvent.click(
      within(rail).getByRole("button", { name: "Download songs" }),
    );
  });
  await settle();
  return overlay();
}

describe("the Stage's Downloads overlay", () => {
  it("opens from Backstage with the Admin area's Downloads section", async () => {
    await setup();
    const dialog = await openDownloads();

    // One heading: the overlay's; the section's own is left out.
    expect(within(dialog).getAllByRole("heading", { level: 2 })).toHaveLength(
      1,
    );
    const rows = within(
      within(dialog).getByRole("list", { name: "USDB songs" }),
    ).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("First Tune") as string,
      expect.stringContaining("Second Tune") as string,
    ]);
    // It stays on the Stage: the frame is still there, under the overlay.
    expect(document.querySelector("[data-stage-frame]")).not.toBeNull();
    expect(dialog.closest("[data-overlay]")).toHaveAttribute(
      "data-overlay",
      "downloads",
    );
  });

  it("says Downloads aren't set up yet, with the USDB variables in a closed For the owner fold", async () => {
    await setup("credentialsMissing");
    const dialog = await openDownloads();

    expect(
      within(dialog).getByText("Downloads aren't set up yet."),
    ).toBeVisible();
    const fold = within(dialog).getByRole("button", { name: "For the owner" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    const detail = within(dialog).getByText(/OPENSTAR_USDB_USERNAME/);
    expect(detail).not.toBeVisible();
    expect(detail).toHaveTextContent(
      "USDB is not set up. Set OPENSTAR_USDB_USERNAME and OPENSTAR_USDB_PASSWORD to a USDB account (or OPENSTAR_USDB_USERNAME_FILE and OPENSTAR_USDB_PASSWORD_FILE for Docker secrets), then restart OpenStar.",
    );

    // The Stage's keys reach the fold: Enter on the focused trigger opens it.
    act(() => {
      fold.focus();
    });
    act(() => {
      fireEvent.keyDown(fold, { key: "Enter" });
      fireEvent.keyUp(fold, { key: "Enter" });
    });
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(detail).toBeVisible();
  });

  it("folds the USDB login's variables away too when the login failed", async () => {
    await setup("loginFailed");
    const dialog = await openDownloads();

    expect(
      within(dialog).getByText(
        "Downloads can't log in to USDB. Ask the owner.",
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText(/OPENSTAR_USDB_PASSWORD/),
    ).not.toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "For the owner" }),
    ).toBeVisible();
  });

  it("takes typing in the search box without the Stage's letter keys", async () => {
    const { server } = await setup();
    const dialog = await openDownloads();
    stackFocusables(dialog);

    // ↓ walks from the rail's last button to the search box, the section's
    // first control (the list's upkeep is below the results).
    act(() => {
      screen.getByRole("button", { name: "Back to the Stage" }).focus();
    });
    key("ArrowDown");
    expect(document.activeElement).toBe(searchBox());

    // S, Q and P are letters here, not the Songs, Queue and People overlays.
    for (const letter of ["s", "q", "p"]) key(letter);
    act(() => {
      fireEvent.change(searchBox(), { target: { value: "sqp" } });
    });
    await settle();
    expect(overlay()).toBeInTheDocument();
    expect(searchBox()).toHaveValue("sqp");
    expect(server.calls).toContain("GET /api/usdb/songs?search=sqp&sort=views");
    // The box's clear button came with the words: lay it out too.
    stackFocusables(dialog);

    // ↓ leaves the box, past its own clear button, for where to search; ↑
    // comes back (over the clear button, stacked here between them) and
    // goes on up.
    key("ArrowDown");
    expect(document.activeElement).toHaveTextContent("Everything");
    key("ArrowUp");
    expect(document.activeElement).toHaveAccessibleName("Clear the search");
    key("ArrowUp");
    expect(document.activeElement).toBe(searchBox());
    key("ArrowUp");
    expect(document.activeElement).toHaveAccessibleName("Back to the Stage");
  });

  it("closes on Esc and gives the focus back to Backstage", async () => {
    await setup();
    const setupPill = screen.getByRole("button", { name: "Backstage" });
    act(() => {
      setupPill.focus();
    });
    await openDownloads();

    key("Escape");
    expect(screen.queryByRole("dialog", { name: "Download songs" })).toBeNull();
    expect(document.activeElement).toBe(setupPill);
  });

  it("asks for the Admin PIN to download a tapped result, and leaves the pad's keys to it", async () => {
    const { server } = await setup();
    const dialog = await openDownloads();
    const [first] = within(dialog).getAllByRole("listitem");
    // No video to choose: the row downloads the text's own media.
    expect(
      within(first as HTMLElement).queryByRole("button", { name: /Choose/ }),
    ).toBeNull();
    act(() => {
      fireEvent.click(
        within(first as HTMLElement).getByRole("button", {
          name: "Download First Tune",
        }),
      );
    });
    await settle();

    // Starting the Download is guarded: without an Unlock the PIN pad opens.
    expect(server.count("POST /api/downloads")).toBe(1);
    const pad = screen.getByRole("dialog", { name: "Admin PIN" });
    expect(pad.closest("[data-stage-frame]")).toBeNull();

    // In the pad, digits are the PIN's, and arrows leave its focus alone.
    const one = within(pad).getByRole("button", { name: "1" });
    act(() => {
      one.focus();
    });
    key("ArrowDown");
    key("s");
    expect(document.activeElement).toBe(one);
    expect(screen.queryByRole("dialog", { name: "Songs" })).toBeNull();

    // Esc closes the pad, and only then the overlay.
    key("Escape");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Admin PIN" })).toBeNull();
    });
    expect(overlayOpen()).toBe(true);
    expect(overlay()).toBeInTheDocument();
  });
});
