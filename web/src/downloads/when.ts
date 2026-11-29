// "5 minutes ago", "in 6 days": the Downloads page's times, and a clock that
// ticks so they stay true while the page is open.

import { useEffect, useState } from "react";

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const DAY_FORMAT = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const FULL_FORMAT = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `atMs` from `nowMs`, in the largest unit that fits: "now", "3 hours ago". */
export function relativeTime(atMs: number, nowMs: number): string {
  const diff = atMs - nowMs;
  const size = Math.abs(diff);
  if (size < 45 * SECOND) return RELATIVE.format(0, "second");
  if (size < 45 * MINUTE)
    return RELATIVE.format(Math.round(diff / MINUTE), "minute");
  if (size < 22 * HOUR) return RELATIVE.format(Math.round(diff / HOUR), "hour");
  if (size < 30 * DAY) return RELATIVE.format(Math.round(diff / DAY), "day");
  return DAY_FORMAT.format(atMs);
}

/** A day, as "Nov 28, 2026". */
export function dayText(atMs: number): string {
  return DAY_FORMAT.format(atMs);
}

/** A moment, as "Nov 28, 2026, 7:04 PM": for a time's tooltip. */
export function momentText(atMs: number): string {
  return FULL_FORMAT.format(atMs);
}

/** The time now, updated every `everyMs`. */
export function useNow(everyMs = 30 * SECOND): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, everyMs);
    return () => {
      clearInterval(timer);
    };
  }, [everyMs]);
  return now;
}
