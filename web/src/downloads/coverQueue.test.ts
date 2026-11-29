import { afterEach, describe, expect, it, vi } from "vitest";

import { MAX_LOADING, loadCover } from "./coverQueue";

/** A stand-in `Image` whose loads the test finishes by hand. */
class FakeImage {
  static made: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = "";
  constructor() {
    FakeImage.made.push(this);
  }
}

afterEach(() => {
  FakeImage.made = [];
  vi.unstubAllGlobals();
});

describe("loadCover", () => {
  it(`loads at most ${String(MAX_LOADING)} at once and starts the next as one ends`, () => {
    vi.stubGlobal("Image", FakeImage);
    const done: string[] = [];
    for (const src of ["a", "b", "c", "d"])
      loadCover(src, (loaded) => done.push(`${src}:${String(loaded)}`));

    expect(FakeImage.made.map((image) => image.src)).toEqual(["a", "b"]);
    FakeImage.made[0]?.onload?.();
    expect(FakeImage.made.map((image) => image.src)).toEqual(["a", "b", "c"]);
    FakeImage.made[1]?.onerror?.();
    FakeImage.made[2]?.onload?.();
    FakeImage.made[3]?.onload?.();
    expect(done).toEqual(["a:true", "b:false", "c:true", "d:true"]);
  });

  it("drops a waiting load and stops one under way when its place is given up", () => {
    vi.stubGlobal("Image", FakeImage);
    const done: string[] = [];
    const giveUpA = loadCover("a", () => done.push("a"));
    loadCover("b", () => done.push("b"));
    const giveUpC = loadCover("c", () => done.push("c"));
    loadCover("d", () => done.push("d"));

    giveUpC();
    giveUpA();
    expect(FakeImage.made[0]?.src).toBe("");
    // A's place went to D (C gave its place up while it waited).
    expect(FakeImage.made.map((image) => image.src)).toEqual(["", "b", "d"]);
    FakeImage.made[1]?.onload?.();
    FakeImage.made[2]?.onload?.();
    expect(done).toEqual(["b", "d"]);
  });
});
