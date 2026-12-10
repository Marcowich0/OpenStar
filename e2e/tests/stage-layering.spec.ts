import type { Locator, Page } from "@playwright/test";

import {
  expect,
  newParty,
  openBackstage,
  showJoinCard,
  test,
} from "../fixtures";

// The Stage's stacking order (#245, `web/src/theme/layers.ts`): a pick list
// lies over the join card, and an open overlay's veil covers the whole scene,
// the join card's Hide pill and every Stage menu pill included, so none of
// them can be hit.

/** The centre of `locator`, in page px. */
async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not laid out");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** What `elementFromPoint` hits at `point`, as the selector it matches. */
async function hitAt(
  stage: Page,
  point: { x: number; y: number },
  selector: string,
): Promise<boolean> {
  return stage.evaluate(
    ({ x, y, selector }) =>
      document.elementFromPoint(x, y)?.closest(selector) != null,
    { ...point, selector },
  );
}

/** Waits until `locator`'s own animations (its pop-in) have finished. */
async function settled(locator: Locator): Promise<void> {
  await locator.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
}

/** The join card's Hide pill, not its "For the owner" fold (#254). */
function hidePill(stage: Page): Locator {
  return stage
    .locator("aside[data-layout]")
    .getByRole("button", { name: "Hide" });
}
const PILLS =
  "[data-testid=pill-row] > button, [data-testid=pill-row] > span > button";

/** The centres of the Hide pill and of every Stage menu pill. */
async function sceneTargets(stage: Page) {
  const hide = hidePill(stage);
  await expect(hide).toBeVisible();
  const pills = await stage.locator(PILLS).all();
  // The song browser's row: Queue, People and Backstage (no Add songs, #248).
  expect(pills.length).toBeGreaterThanOrEqual(3);
  return [
    { name: "Hide", point: await centre(hide) },
    ...(await Promise.all(
      pills.map(async (pill, index) => ({
        name: `pill ${String(index)}`,
        point: await centre(pill),
      })),
    )),
  ];
}

/** How each overlay opens from the song browser. */
const OVERLAYS: readonly {
  id: string;
  open: (stage: Page) => Promise<void>;
}[] = [
  { id: "queue", open: (stage) => stage.keyboard.press("q") },
  { id: "people", open: (stage) => stage.keyboard.press("p") },
  { id: "mics", open: (stage) => openBackstage(stage, "Sound check") },
  ...(
    [
      ["calibrateMics", "Calibrate mics"],
      ["avSync", "Check A/V sync"],
    ] as const
  ).map(([id, step]) => ({
    id,
    // Started from Backstage's Sound check, which shows again once it ends.
    open: async (stage: Page) => {
      await openBackstage(stage, "Sound check");
      await stage
        .getByRole("dialog", { name: "Sound check" })
        .getByRole("button", { name: step, exact: true })
        .click();
    },
  })),
  { id: "downloads", open: (stage) => openBackstage(stage, "Download songs") },
  { id: "options", open: (stage) => openBackstage(stage, "Options") },
  { id: "backstage", open: (stage) => openBackstage(stage, "Overview") },
];

test("an open overlay covers the join card and the Stage menu", async ({
  stage,
}) => {
  await newParty(stage);
  await showJoinCard(stage);
  const targets = await sceneTargets(stage);
  for (const { id, open } of OVERLAYS) {
    await open(stage);
    const overlay = stage.locator(`[data-overlay=${id}]`);
    await expect(overlay).toBeVisible();
    await settled(overlay.locator("[role=dialog]").first());
    for (const { name, point } of targets) {
      expect(
        await hitAt(stage, point, `[data-overlay=${id}]`),
        `${name} under ${id}`,
      ).toBe(true);
    }
    await stage.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    // A check or a run started from Backstage ends back on its Sound check.
    if (await stage.locator("[data-overlay]").count()) {
      await stage.keyboard.press("Escape");
      await expect(stage.locator("[data-overlay]")).toHaveCount(0);
    }
  }
});
