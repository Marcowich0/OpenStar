import { useSyncExternalStore } from "react";

/**
 * A screen wide enough for the desktop landing page: a computer, a TV's
 * browser or a tablet held sideways, never a Phone held upright.
 */
export const WIDE_SCREEN_QUERY = "(min-width: 1024px)";

function media(): MediaQueryList | null {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(WIDE_SCREEN_QUERY)
    : null;
}

function subscribe(onChange: () => void): () => void {
  const list = media();
  list?.addEventListener("change", onChange);
  return () => {
    list?.removeEventListener("change", onChange);
  };
}

/** Whether the window is a wide screen now; `false` with no `matchMedia`. */
export function useWideScreen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => media()?.matches ?? false,
    () => false,
  );
}
