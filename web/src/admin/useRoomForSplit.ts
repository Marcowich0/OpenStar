// Whether a list of the Admin area (Songs, Profiles) shows the chosen row's
// panel beside itself rather than under the row: only on a wide window.

import { useSyncExternalStore } from "react";

/** Room for the panel beside the list. */
const SPLIT_QUERY = "(min-width: 1100px)";

function splitMedia(): MediaQueryList | null {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(SPLIT_QUERY)
    : null;
}

function subscribeSplit(onChange: () => void): () => void {
  const list = splitMedia();
  list?.addEventListener("change", onChange);
  return () => {
    list?.removeEventListener("change", onChange);
  };
}

export function useRoomForSplit(): boolean {
  return useSyncExternalStore(
    subscribeSplit,
    () => splitMedia()?.matches ?? false,
  );
}
