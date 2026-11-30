// The Stage's way into the Admin area, and the Admin area's way back (Marc
// asked for it, 2026-11-30: everything must be reachable from the Stage
// computer with buttons, never by typing an address). The Stage opens the
// Admin area in its own tab, with a whole page load: the Stage's live
// socket closes, the Party carries on without it on the server, and the
// Admin area's Back to the Stage loads `/stage` again, which takes the Stage
// back at once in a remembered Stage browser. A Song that was playing stops
// (the server aborts it) and its Request waits at the head again, so a Song
// whose timing was fixed can be sung again straight away.
//
// This is the one module the Stage reaches the Admin area through, and the
// only one that names its paths for it
// (`admin/noStageEntry.test.ts`). The Stage offers it from the Menu (the
// Admin area), the pause menu and the results screen (a Song's Timing
// editor).

import { useCallback } from "react";

import { useFullTimingEditor } from "./admin/timing/useFullTimingEditor";
import type { SongId } from "./generated/SongId";

/** The `sessionStorage` key that says this tab came from the Stage. */
export const FROM_STAGE_KEY = "openstar.fromStage";

/** Where on the Stage computer the Admin area opens. */
export type AdminPlace =
  | { kind: "home" }
  /** A Song's timing: its Timing editor, or its row in the Songs section. */
  | { kind: "timing"; song: { id: SongId; title: string } };

/**
 * The path of `place`. A Song's Timing editor needs a fine pointer and room
 * (`useFullTimingEditor`); without them (a TV and its remote) the Songs
 * section opens on the Song, where Fit to the singing is.
 */
export function adminPath(place: AdminPlace, fullEditor: boolean): string {
  if (place.kind === "home") return "/admin";
  if (fullEditor) return `/admin/songs/${String(place.song.id)}/timing`;
  return `/admin/songs?${new URLSearchParams({ search: place.song.title }).toString()}`;
}

type Session = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function session(): Session | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Opens the Admin area at `path` in this tab, remembering it came from the Stage. */
export function openAdminFromStage(
  path: string,
  go: (path: string) => void = (to) => {
    window.location.assign(to);
  },
  storage: Session | null = session(),
): void {
  try {
    storage?.setItem(FROM_STAGE_KEY, "true");
  } catch {
    // Storage blocked: the Admin area still has its Stage button.
  }
  go(path);
}

/** Whether this tab came to the Admin area from the Stage. */
export function cameFromStage(storage: Session | null = session()): boolean {
  try {
    return storage?.getItem(FROM_STAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/** Forgets it, once the tab goes back to the Stage or on to the Phone. */
export function forgetFromStage(storage: Session | null = session()): void {
  try {
    storage?.removeItem(FROM_STAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}

/** For the Stage's buttons: opens `place` the way this browser can use it. */
export function useOpenAdmin(): (place: AdminPlace) => void {
  const fullEditor = useFullTimingEditor();
  return useCallback(
    (place: AdminPlace) => {
      openAdminFromStage(adminPath(place, fullEditor));
    },
    [fullEditor],
  );
}
