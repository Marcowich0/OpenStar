/**
 * The Stage's overlays: Queue and People (`Q`, `P` and the pill row),
 * Backstage and its sections (`BACKSTAGE_SECTIONS`, the pill row's Backstage),
 * Calibrate mics and Check A/V sync (Backstage's Sound check starts them),
 * and the Song detail (the best-score chip, `openSongDetail`). Add one here
 * and in `OVERLAYS` (`overlays.tsx`).
 */
export type OverlayId =
  | "queue"
  | "people"
  | "backstage"
  | "songs"
  | "downloads"
  | "mics"
  | "profiles"
  | "options"
  | "calibrateMics"
  | "avSync"
  | "songDetail";

/**
 * Backstage's sections, in the order of its rail: each is an overlay id, so
 * `openOverlay("mics")` opens Backstage on Sound check. `backstage` itself
 * is the Overview.
 */
export const BACKSTAGE_SECTIONS = [
  "backstage",
  "songs",
  "downloads",
  "mics",
  "profiles",
  "options",
] as const satisfies readonly OverlayId[];

export type BackstageSection = (typeof BACKSTAGE_SECTIONS)[number];

export function isBackstage(id: OverlayId | null): id is BackstageSection {
  return id !== null && (BACKSTAGE_SECTIONS as readonly string[]).includes(id);
}

/** The overlay each letter key toggles. */
export const OVERLAY_KEYS: Readonly<Record<string, OverlayId>> = {
  q: "queue",
  p: "people",
};
