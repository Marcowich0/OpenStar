import { describe, expect, it } from "vitest";

// The Stage never names an Admin area path itself and imports no Admin area
// code, with one exception. Marc asked (2026-11-30) that everything be
// reachable from the Stage computer with buttons, so the Stage opens the
// Admin area (its Menu's Admin area, and Fix the timing on the pause menu and
// the results screen), but only through `adminEntry.ts`: one module knows the
// paths, opens them in the Stage's tab with a whole page load, and marks the
// tab, so the Admin area shows Back to the Stage.
//
// The exception: Marc asked for Downloads on the Stage (2026-11-27), because
// the Stage computer is sometimes a TV with no second tab at hand. The Menu's
// Download songs overlay (`stage/overlays/DownloadsOverlay.tsx`) shows the
// Admin area's Downloads page in place (full screen since 2026-11-29), still
// without navigating, and starting a Download there stays guarded by the
// Admin PIN. That file may import `admin/Downloads`, and nothing else from
// `admin/`; and the Downloads page, with the Admin area modules and the
// `downloads/` parts it pulls in, never navigates either.
const stageSources = import.meta.glob<string>(
  ["../stage/**/*.{ts,tsx}", "!../stage/**/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true },
);

const DOWNLOADS_OVERLAY = "../stage/overlays/DownloadsOverlay.tsx";

/** The Admin area modules the Downloads page brings onto the Stage. */
const downloadsSources = import.meta.glob<string>(
  [
    "./Downloads.tsx",
    "./DownloadList.tsx",
    "./VideoPicker.tsx",
    "./useLiveJobs.ts",
  ],
  { query: "?raw", import: "default", eager: true },
);

/** The Downloads page's own parts, on the Stage with it. */
const pageParts = import.meta.glob<string>(
  ["../downloads/*.{ts,tsx}", "!../downloads/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true },
);

const ADMIN_IMPORT = /from\s+["'](?:\.\.\/)+admin\/([^"']+)["']/g;

function adminImports(source: string): string[] {
  return [...source.matchAll(ADMIN_IMPORT)].map((match) => match[1] ?? "");
}

describe("the Stage", () => {
  it("has Stage code to look at", () => {
    expect(Object.keys(stageSources).length).toBeGreaterThan(10);
    expect(DOWNLOADS_OVERLAY in stageSources).toBe(true);
  });

  it.each(Object.entries(stageSources))(
    "%s names no Admin area path and imports no Admin area code",
    (file, source) => {
      expect(source).not.toMatch(/["'`]\/admin\b/);
      expect(adminImports(source)).toEqual(
        file === DOWNLOADS_OVERLAY ? ["Downloads"] : [],
      );
    },
  );

  it("opens the Admin area through adminEntry.ts", () => {
    const users = Object.entries(stageSources)
      .filter(([, source]) =>
        /from\s+["'](?:\.\.\/)+adminEntry["']/.test(source),
      )
      .map(([file]) => file)
      .sort();
    expect(users).toEqual([
      "../stage/frame/PillRow.tsx",
      "../stage/scenes/results/ResultsScene.tsx",
      "../stage/scenes/sing/SingScene.tsx",
    ]);
  });

  it("would see an import of Admin area code", () => {
    expect(adminImports('import { Songs } from "../../admin/Songs";')).toEqual([
      "Songs",
    ]);
  });

  it.each(Object.entries({ ...downloadsSources, ...pageParts }))(
    "%s, which the Stage's Downloads overlay shows, navigates nowhere",
    (file, source) => {
      expect(file).toBeTruthy();
      expect(source).not.toMatch(/["'`]\/admin\b/);
      expect(source).not.toMatch(/@tanstack\/react-router/);
    },
  );

  it("checks every Admin area module the Downloads page imports", () => {
    expect(Object.keys(pageParts).length).toBeGreaterThan(3);
    const checked = new Set(
      Object.keys(downloadsSources).map((file) =>
        file.slice(2).replace(/\.tsx?$/, ""),
      ),
    );
    for (const source of Object.values(downloadsSources)) {
      for (const match of source.matchAll(/from\s+["']\.\/([^"']+)["']/g)) {
        expect(checked).toContain(match[1]);
      }
    }
    for (const source of Object.values(pageParts)) {
      for (const match of source.matchAll(
        /from\s+["']\.\.\/admin\/([^"']+)["']/g,
      )) {
        expect(checked).toContain(match[1]);
      }
    }
  });
});
