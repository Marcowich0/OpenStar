import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../api/queryClient";
import type { SongSummary } from "../generated/SongSummary";
import { Landing } from "./Landing";

function song(id: number, duet: boolean, cover: boolean): SongSummary {
  return {
    id,
    path: `Placeholder Artist - Song ${String(id)}/song.txt`,
    artist: "Placeholder Artist",
    title: `Song ${String(id)}`,
    duet,
    identity: {
      kind: "artistTitle",
      artist: "placeholder artist",
      title: `song ${String(id)}`,
      duet,
    },
    lengthSeconds: 180,
    hasVideo: false,
    preparing: false,
    cover: cover ? `/api/songs/${String(id)}/media/cover` : null,
    tileColour: "sky",
    topHighScore: null,
    year: null,
  };
}

const NO_FILTERS = {
  languages: [],
  genres: [],
  years: [],
  editions: [],
  creators: [],
  duet: [],
  hasVideo: [],
  length: null,
};

const PROFILE = {
  id: 1,
  name: "Placeholder",
  avatar: { kind: "builtIn", key: "star" },
  favouriteColour: "sky",
  lastSungAt: null,
};

/** The server answers with `library` and `profiles`. */
function serve(library: SongSummary[], profiles: unknown[] = [PROFILE]) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL) =>
      Promise.resolve(
        new URL(input, "http://openstar.test").pathname === "/api/songs"
          ? Response.json({ songs: library, filters: NO_FILTERS })
          : Response.json(profiles),
      ),
    ),
  );
}

function renderLanding() {
  const onStartStage = vi.fn();
  const onJoin = vi.fn();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <Landing onStartStage={onStartStage} onJoin={onJoin} />
    </QueryClientProvider>,
  );
  return { onStartStage, onJoin };
}

beforeEach(() => {
  serve([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the desktop landing page", () => {
  it("says what OpenStar is and offers both ways in", () => {
    const { onStartStage, onJoin } = renderLanding();
    expect(
      screen.getByRole("heading", { name: "Your karaoke night, ready to go." }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start the Stage" }));
    expect(onStartStage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Join a Party" }));
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Admin area" })).toHaveAttribute(
      "href",
      "/admin",
    );
  });

  it("counts the Library's Songs and duets and the Profiles", async () => {
    serve([...Array.from({ length: 20 }, (_, i) => song(i + 1, i < 3, true))]);
    renderLanding();
    const list = await screen.findByRole("list");
    await within(list).findByText("1 Profile");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["20 songs", "3 duets", "1 Profile"]);
  });

  it("leaves out a count of nothing", async () => {
    serve([song(1, false, true)], []);
    renderLanding();
    const list = await screen.findByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText("1 song")).toBeInTheDocument();
  });

  it("shows the Library's covers on the wall, each column drawn twice for the loop", async () => {
    serve(
      Array.from({ length: 30 }, (_, i) => song(i + 1, false, i % 2 === 0)),
    );
    renderLanding();
    const wall = await screen.findByTestId("cover-wall");
    expect(wall).toHaveAttribute("aria-hidden", "true");
    const columns = within(wall).getAllByTestId("cover-wall-column");
    expect(columns).toHaveLength(3);
    for (const column of columns)
      expect(within(column).getAllByTestId("cover")).toHaveLength(12);
  });

  it("shows no wall for a Library of a few Songs", async () => {
    serve([song(1, false, true), song(2, false, true)]);
    renderLanding();
    await screen.findByText("2 songs");
    expect(screen.queryByTestId("cover-wall")).toBeNull();
  });
});
