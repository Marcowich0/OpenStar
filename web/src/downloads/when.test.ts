import { describe, expect, it } from "vitest";

import { relativeTime } from "./when";

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const MINUTE = 60_000;

describe("relativeTime", () => {
  it("says now for under 45 seconds either way", () => {
    expect(relativeTime(NOW - 30_000, NOW)).toBe("now");
    expect(relativeTime(NOW + 10_000, NOW)).toBe("now");
  });

  it("counts minutes, hours and days, past and future", () => {
    expect(relativeTime(NOW - 5 * MINUTE, NOW)).toBe("5 minutes ago");
    expect(relativeTime(NOW - 3 * 60 * MINUTE, NOW)).toBe("3 hours ago");
    expect(relativeTime(NOW - 24 * 60 * MINUTE, NOW)).toBe("yesterday");
    expect(relativeTime(NOW + 6 * 24 * 60 * MINUTE, NOW)).toBe("in 6 days");
  });

  it("gives the day beyond a month", () => {
    expect(relativeTime(Date.UTC(2026, 0, 2, 12), NOW)).toBe("Jan 2, 2026");
  });
});
