import { describe, expect, it } from "vitest";

import {
  adminPath,
  cameFromStage,
  forgetFromStage,
  openAdminFromStage,
} from "./adminEntry";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}

const song = { id: 7, title: "Rock & Roll" };

describe("adminPath", () => {
  it("opens the Admin area's home", () => {
    expect(adminPath({ kind: "home" }, true)).toBe("/admin");
    expect(adminPath({ kind: "home" }, false)).toBe("/admin");
  });

  it("opens a Song's Timing editor with a fine pointer", () => {
    expect(adminPath({ kind: "timing", song }, true)).toBe(
      "/admin/songs/7/timing",
    );
  });

  it("opens the Songs section on the Song without one", () => {
    expect(adminPath({ kind: "timing", song }, false)).toBe(
      "/admin/songs?search=Rock+%26+Roll",
    );
  });
});

describe("the way from the Stage", () => {
  it("remembers the tab came from the Stage, and forgets it", () => {
    const storage = memoryStorage();
    const went: string[] = [];
    expect(cameFromStage(storage)).toBe(false);
    openAdminFromStage("/admin", (path) => went.push(path), storage);
    expect(went).toEqual(["/admin"]);
    expect(cameFromStage(storage)).toBe(true);
    forgetFromStage(storage);
    expect(cameFromStage(storage)).toBe(false);
  });

  it("still goes with storage blocked", () => {
    const went: string[] = [];
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    openAdminFromStage("/admin", (path) => went.push(path), blocked);
    expect(went).toEqual(["/admin"]);
    expect(cameFromStage(blocked)).toBe(false);
    expect(cameFromStage(null)).toBe(false);
  });
});
