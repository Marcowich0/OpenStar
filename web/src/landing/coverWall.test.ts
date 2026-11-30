import { describe, expect, it } from "vitest";

import {
  coverWallColumns,
  WALL_COLUMNS,
  WALL_MIN_SONGS,
  WALL_PER_COLUMN,
  type WallSong,
} from "./coverWall";

function song(id: number, cover: boolean): WallSong {
  return {
    id,
    title: `Song ${String(id)}`,
    artist: "Placeholder Artist",
    cover: cover ? `/api/songs/${String(id)}/media/cover` : null,
    tileColour: "sky",
  };
}

function songs(count: number, cover = true, from = 1): WallSong[] {
  return Array.from({ length: count }, (_, i) => song(from + i, cover));
}

/** A fixed, uneven random source, so a test does not depend on its order. */
function seeded(seed = 7): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

const ids = (column: WallSong[]) => column.map((s) => s.id);

describe("the cover wall's columns", () => {
  it("stays empty for a Library too small to fill a column with different Songs", () => {
    expect(coverWallColumns([], seeded())).toEqual([]);
    expect(coverWallColumns(songs(WALL_MIN_SONGS - 1), seeded())).toEqual([]);
  });

  it("fills every column, each Song once, when the Library is big enough", () => {
    const columns = coverWallColumns(songs(40), seeded());
    expect(columns).toHaveLength(WALL_COLUMNS);
    for (const column of columns) expect(column).toHaveLength(WALL_PER_COLUMN);
    const all = columns.flatMap(ids);
    expect(new Set(all).size).toBe(WALL_COLUMNS * WALL_PER_COLUMN);
  });

  it("shows Songs with a cover image before generated tiles", () => {
    const withCovers = songs(WALL_COLUMNS * WALL_PER_COLUMN, true);
    const without = songs(10, false, 100);
    const columns = coverWallColumns([...without, ...withCovers], seeded());
    expect(columns.flat().every((s) => s.cover !== null)).toBe(true);
  });

  it("uses generated tiles once the covers run out", () => {
    const columns = coverWallColumns(
      [...songs(4, true), ...songs(20, false, 100)],
      seeded(),
    );
    const shown = columns.flat();
    expect(shown.filter((s) => s.cover !== null)).toHaveLength(4);
  });

  it("repeats a small Library across the columns, never twice in one column", () => {
    const columns = coverWallColumns(songs(WALL_MIN_SONGS + 2), seeded());
    expect(columns).toHaveLength(WALL_COLUMNS);
    for (const column of columns) {
      expect(column).toHaveLength(WALL_PER_COLUMN);
      expect(new Set(ids(column)).size).toBe(WALL_PER_COLUMN);
    }
  });

  it("orders the Songs by the random source", () => {
    const library = songs(30);
    expect(coverWallColumns(library, seeded(1))).toEqual(
      coverWallColumns(library, seeded(1)),
    );
    expect(coverWallColumns(library, seeded(1))).not.toEqual(
      coverWallColumns(library, seeded(2)),
    );
  });
});
