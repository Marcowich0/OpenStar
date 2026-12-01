import { FAKE_USDB_URL, expect, test } from "../fixtures";

// The Stage's documents are cross-origin isolated (COOP same-origin, COEP
// credentialless; docs/cross-origin-isolation.md), so its Local mics hand
// their readings to the page through a reading ring in shared memory
// (web/src/pitch/worklet/readingRing.ts) rather than a message each. Only
// the Stage: a Phone's page is not isolated. Isolation must break nothing the
// Stage loads from another origin, such as a video's thumbnail in the video
// picker, which COEP `require-corp` would block.

/** A 1×1 PNG. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("the Stage's page is cross-origin isolated, and a Phone's is not", async ({
  stage,
}) => {
  await stage.goto("/stage");
  await expect(stage.locator("[data-stage-frame]")).toBeVisible();
  expect(await stage.evaluate(() => window.crossOriginIsolated)).toBe(true);
  expect(
    await stage.evaluate(() => typeof SharedArrayBuffer === "function"),
  ).toBe(true);

  await stage.goto("/");
  expect(await stage.evaluate(() => window.crossOriginIsolated)).toBe(false);
});

test("an image of another origin, sent with no Cross-Origin-Resource-Policy, still shows on the isolated Stage", async ({
  stage,
}) => {
  // The fake USDB is another origin (another port) and sends no CORP header,
  // like a video site's thumbnail server.
  const put = await stage.request.put(`${FAKE_USDB_URL}/__fake/covers/900777`, {
    data: PIXEL,
  });
  expect(put.ok()).toBe(true);
  await stage.goto("/stage");
  await expect(stage.locator("[data-stage-frame]")).toBeVisible();
  expect(await stage.evaluate(() => window.crossOriginIsolated)).toBe(true);
  const src = `${FAKE_USDB_URL}/data/cover/900777.jpg`;
  expect(new URL(src).origin).not.toBe(new URL(stage.url()).origin);
  const width = await stage.evaluate(
    (url) =>
      new Promise<number>((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
          resolve(image.naturalWidth);
        };
        image.onerror = () => {
          reject(new Error(`${url} did not load`));
        };
        image.src = url;
      }),
    src,
  );
  expect(width).toBe(1);
});

test("the Stage's Local mics hand their readings over through a reading ring, and their meters move", async ({
  micStage: stage,
}) => {
  // Records whether each pitch node the page makes was given a ring.
  await stage.addInitScript(() => {
    const Original = window.AudioWorkletNode;
    const rings: boolean[] = [];
    (window as unknown as { pitchNodeRings: boolean[] }).pitchNodeRings = rings;
    window.AudioWorkletNode = class extends Original {
      constructor(
        context: BaseAudioContext,
        name: string,
        options?: AudioWorkletNodeOptions,
      ) {
        super(context, name, options);
        if (name === "openstar-pitch") {
          const processorOptions = options?.processorOptions as
            { ring?: unknown } | undefined;
          rings.push(processorOptions?.ring instanceof SharedArrayBuffer);
        }
      }
    };
  });
  await stage.goto("/stage");
  await expect(stage.locator("[data-stage-frame]")).toHaveAttribute(
    "data-scene",
    "songBrowser",
  );
  expect(await stage.evaluate(() => window.crossOriginIsolated)).toBe(true);

  await stage.getByRole("button", { name: "Menu", exact: true }).click();
  await stage.getByRole("menuitem", { name: "Mics", exact: true }).click();
  const group = stage
    .getByRole("dialog", { name: "Mics" })
    .getByRole("group", { name: "This browser" });
  await expect(group.getByRole("switch").first()).toBeVisible();

  // Chromium's fake microphone beeps: the meters, fed only from the rings,
  // move off the floor.
  await expect
    .poll(
      async () =>
        Math.max(
          ...(await group
            .getByRole("meter")
            .evaluateAll((all) =>
              all.map((m) => Number(m.getAttribute("aria-valuenow"))),
            )),
        ),
      { timeout: 15_000, intervals: [50] },
    )
    .toBeGreaterThan(-60);
  const rings = await stage.evaluate(
    () => (window as unknown as { pitchNodeRings: boolean[] }).pitchNodeRings,
  );
  expect(rings.length).toBeGreaterThan(0);
  expect(rings.every(Boolean)).toBe(true);
});
