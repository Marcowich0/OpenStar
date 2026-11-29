// USDB covers, loaded a few at a time. The server fetches a cover it has
// not cached through USDB's paced queue (one request a second), so a page of
// fresh results holds each cover request open for seconds. A browser opens
// only six connections to one server: left alone, the covers take all six
// and every search waits behind them. Here at most `MAX_LOADING` covers load
// at once, only for rows on screen, and a row that leaves the screen or the
// results gives its place up.

import { useEffect, useState, type RefObject } from "react";

/** Covers loading at once: the rest of the browser's connections stay free. */
export const MAX_LOADING = 2;

let loading = 0;
const waiting: (() => void)[] = [];

function next() {
  while (loading < MAX_LOADING) {
    const start = waiting.shift();
    if (start === undefined) return;
    start();
  }
}

/**
 * Loads the image `src` when a place is free, then calls `done` with
 * whether it loaded. Answers a function that gives the place up: it drops
 * a waiting load and stops one under way.
 */
export function loadCover(
  src: string,
  done: (loaded: boolean) => void,
): () => void {
  let image: HTMLImageElement | null = null;
  let over = false;
  const finish = (loaded: boolean) => {
    if (over) return;
    over = true;
    image = null;
    loading -= 1;
    next();
    done(loaded);
  };
  const start = () => {
    loading += 1;
    image = new Image();
    image.onload = () => {
      finish(true);
    };
    image.onerror = () => {
      finish(false);
    };
    image.src = src;
  };
  if (loading < MAX_LOADING) start();
  else waiting.push(start);
  return () => {
    const at = waiting.indexOf(start);
    if (at >= 0) {
      waiting.splice(at, 1);
      over = true;
      return;
    }
    if (over || image === null) return;
    image.onload = null;
    image.onerror = null;
    // An empty `src` stops the download.
    image.src = "";
    over = true;
    image = null;
    loading -= 1;
    next();
  };
}

/**
 * The cover to show for a row: `null` (the tile) until the row is on
 * screen and its cover has loaded through the queue, and for good when the
 * song has none. Without `IntersectionObserver` (tests) it is `src` at once.
 */
export function useQueuedCover(
  src: string,
  row: RefObject<HTMLElement | null>,
): string | null {
  const direct = typeof IntersectionObserver === "undefined";
  const [shown, setShown] = useState<{ src: string; loaded: boolean } | null>(
    null,
  );
  useEffect(() => {
    const element = row.current;
    if (direct || element === null) return;
    let cancel: (() => void) | null = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting === true && cancel === null) {
          cancel = loadCover(src, (loaded) => {
            setShown({ src, loaded });
          });
        } else if (entry?.isIntersecting === false && cancel !== null) {
          cancel();
          cancel = null;
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancel?.();
    };
  }, [direct, row, src]);
  if (direct) return src;
  return shown?.src === src && shown.loaded ? src : null;
}
