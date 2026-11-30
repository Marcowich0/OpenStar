import type { SongSummary } from "../generated/SongSummary";

/** The cover wall's columns. */
export const WALL_COLUMNS = 3;

/** The covers in one column, before the column repeats for the endless scroll. */
export const WALL_PER_COLUMN = 6;

/**
 * With fewer Songs than this the wall stays empty: a handful of covers
 * repeated down every column looks broken rather than full.
 */
export const WALL_MIN_SONGS = WALL_PER_COLUMN;

/** What a tile on the wall shows of a Song. */
export type WallSong = Pick<
  SongSummary,
  "id" | "title" | "artist" | "cover" | "tileColour"
>;

/**
 * The cover wall's columns, top to bottom: Songs with a cover image first,
 * in random order, then those without, so a Library with enough covers
 * shows no generated tiles. A Library too small to fill every column with
 * different Songs gives each column its own order, so no Song shows twice
 * in one column. No columns below `WALL_MIN_SONGS`.
 */
export function coverWallColumns<S extends WallSong>(
  songs: readonly S[],
  random: () => number,
): S[][] {
  if (songs.length < WALL_MIN_SONGS) return [];
  const ordered = () => [
    ...shuffle(
      songs.filter((song) => song.cover !== null),
      random,
    ),
    ...shuffle(
      songs.filter((song) => song.cover === null),
      random,
    ),
  ];
  const columns = Array.from({ length: WALL_COLUMNS }, (_, column) => column);
  if (songs.length >= WALL_COLUMNS * WALL_PER_COLUMN) {
    const all = ordered();
    return columns.map((column) =>
      all.slice(column * WALL_PER_COLUMN, (column + 1) * WALL_PER_COLUMN),
    );
  }
  return columns.map(() => ordered().slice(0, WALL_PER_COLUMN));
}

/** A copy of `items` in random order (Fisher–Yates). */
function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
