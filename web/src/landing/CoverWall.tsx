import { Cover } from "../ui/Cover";
import type { WallSong } from "./coverWall";

/**
 * Each column's own pace and starting height, so the columns never line
 * up. A pace is the seconds one copy of the column takes to scroll by.
 */
const COLUMN_LOOKS = [
  { seconds: 70, offset: "0" },
  { seconds: 58, offset: "-9vw" },
  { seconds: 80, offset: "-4vw" },
] as const;

export interface CoverWallProps {
  /** The Songs of each column, from `coverWallColumns`; none hides the wall. */
  columns: WallSong[][];
}

/**
 * The desktop landing page's wall of Library covers: tilted columns that
 * scroll up slowly and endlessly, fading out towards the text beside them
 * and at the top and bottom. Decorative: the covers are not controls, and
 * with reduced motion or Effects off the wall stands still.
 */
export function CoverWall({ columns }: CoverWallProps) {
  if (columns.length === 0) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="cover-wall"
      className="pointer-events-none absolute inset-y-0 right-0 w-[54%] overflow-hidden mask-l-from-65% mask-y-from-88%"
    >
      <div className="absolute -top-[12vw] left-[12%] flex -rotate-7 gap-[2.2vw]">
        {columns.map((songs, column) => {
          const look = COLUMN_LOOKS[column % COLUMN_LOOKS.length];
          return (
            <div
              key={column}
              data-testid="cover-wall-column"
              style={{ marginTop: look?.offset }}
            >
              {/* Two copies: the scroll moves one copy's height, then loops. */}
              <div
                className="flex animate-cover-wall flex-col"
                style={{ animationDuration: `${String(look?.seconds)}s` }}
              >
                {[...songs, ...songs].map((song, index) => (
                  <WallTile key={index} song={song} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One cover with the Song's title and artist under it. */
function WallTile({ song }: { song: WallSong }) {
  return (
    <div className="w-[clamp(9rem,13vw,16rem)] pb-[2vw]">
      <Cover src={song.cover} song={song} rim={6} className="w-full" />
      <p className="mt-3 truncate text-[clamp(1rem,1.3vw,1.4rem)] font-bold">
        {song.title}
      </p>
      <p className="truncate text-[clamp(0.875rem,1.1vw,1.2rem)] text-ink-2">
        {song.artist}
      </p>
    </div>
  );
}
