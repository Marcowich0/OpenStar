/**
 * The Stage's overlays: Queue and People (`Q`, `P` and the pill row), the screens the Setup menu opens, and the Song detail (the
 * best-score chip, `openSongDetail`). Add one here and in `OVERLAYS`
 * (`overlays.tsx`).
 */
export type OverlayId =
  | "queue"
  | "people"
  | "mics"
  | "calibrateMics"
  | "avSync"
  | "downloads"
  | "options"
  | "songDetail";

/** The overlay each letter key toggles. */
export const OVERLAY_KEYS: Readonly<Record<string, OverlayId>> = {
  q: "queue",
  p: "people",
};
