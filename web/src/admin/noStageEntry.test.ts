import { describe, expect, it } from "vitest";

// The Stage never names an Admin area path itself, with one way out. Marc
// asked (2026-11-30) that everything be reachable from the Stage computer
// with buttons, so the Stage opens a Song's Timing editor, a desktop page of
// the Admin area (Backstage's Songs section, and Fix the timing on the pause
// menu and the results screen), but only through `adminEntry.ts`: one module
// knows the paths, opens them in the Stage's tab with a whole page load, and
// marks the tab, so the Admin area shows Back to the Stage.
//
// Everything else of the Admin area the Stage shows in place, never
// navigating, and its guarded actions stay guarded by the Admin PIN:
// Downloads (Marc asked for it on the Stage, 2026-11-27) through
// `stage/overlays/DownloadsOverlay.tsx`, and Songs and Profiles through
// Backstage (`backstage/`, 2026-12-10). Only those files may import Admin
// area code. The Downloads page, with the Admin area modules and the
// `downloads/` parts it pulls in, never navigates either; the Songs section
// holds the link to the Timing editor, which Backstage replaces with a
// button that leaves through `adminEntry.ts` (`Songs.test.tsx`).
const stageSources = import.meta.glob<string>(
  ["../stage/**/*.{ts,tsx}", "!../stage/**/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true },
);

const DOWNLOADS_OVERLAY = "../stage/overlays/DownloadsOverlay.tsx";

/** Backstage: on the Stage, outside `stage/`, and held to the same rules. */
const backstageSources = import.meta.glob<string>(
  ["../backstage/**/*.{ts,tsx}", "!../backstage/**/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true },
);

/** The Admin area code Backstage shows in place. */
const BACKSTAGE_ADMIN: Record<string, string[]> = {
  "../backstage/BackstageSongs.tsx": ["Profiles", "Songs"],
  "../backstage/BackstageShell.tsx": ["useLiveJobs"],
};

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

  it.each(Object.entries(backstageSources))(
    "%s names no Admin area path and imports only the Admin area code it shows",
    (file, source) => {
      expect(source).not.toMatch(/["'`]\/admin\b/);
      expect(source).not.toMatch(/@tanstack\/react-router/);
      expect(adminImports(source).sort()).toEqual(BACKSTAGE_ADMIN[file] ?? []);
    },
  );

  it("opens the Admin area through adminEntry.ts", () => {
    const users = Object.entries({ ...stageSources, ...backstageSources })
      .filter(([, source]) =>
        /from\s+["'](?:\.\.\/)+adminEntry["']/.test(source),
      )
      .map(([file]) => file)
      .sort();
    expect(users).toEqual([
      "../backstage/BackstageSongs.tsx",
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
