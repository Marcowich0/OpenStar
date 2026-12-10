import type { Locator } from "@playwright/test";

import { expect, newParty, openBackstage, test } from "../fixtures";

// The Stage computer reaches everything with buttons (Marc asked,
// 2026-11-30): Backstage holds it in place on the Stage; a Song's Timing
// editor, a desktop page of the Admin area, opens in the Stage's own tab and
// leads back with Back to the Stage; and the Backstage pill sits clear of the
// search row.

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  expect(found).not.toBeNull();
  return found ?? { x: 0, y: 0, width: 0, height: 0 };
}

test("Backstage's Songs opens a Song's Timing editor, and Back to the Stage comes back", async ({
  stage,
}) => {
  await newParty(stage);
  const frame = stage.locator("[data-stage-frame]");
  await expect(frame).toHaveAttribute("data-scene", "songBrowser");

  await openBackstage(stage, "Songs");
  await expect(stage).toHaveURL(/\/stage$/);
  const songs = stage.getByRole("dialog", { name: "Songs" });
  await songs
    .getByRole("list", { name: "Songs in the Library" })
    .getByRole("button", { name: /Steady Tone/ })
    .click();
  await songs
    .getByRole("region", { name: "Fix Steady Tone" })
    .getByRole("button", { name: "Timing of Steady Tone" })
    .click();
  await expect(stage).toHaveURL(/\/admin\/songs\/\d+\/timing$/);
  const sections = stage.getByRole("navigation", { name: "Admin sections" });
  for (const name of ["Songs", "Downloads", "Profiles"]) {
    await expect(sections.getByRole("link", { name })).toBeVisible();
  }

  // Within the Admin area the way back stays.
  await sections.getByRole("link", { name: "Profiles" }).click();
  await expect(stage).toHaveURL(/\/admin\/profiles$/);
  const back = stage
    .getByRole("navigation", { name: "Leave the Admin area" })
    .getByRole("link", { name: "Back to the Stage" });
  await expect(back).toBeVisible();

  await back.click();
  await expect(stage).toHaveURL(/\/stage$/);
  await expect(frame).toHaveAttribute("data-scene", "songBrowser");
  await expect(stage.getByTestId("pill-row")).toBeVisible();
});

test("the Backstage pill's row sits clear of the open search row", async ({
  stage,
}) => {
  await newParty(stage);
  const pill = stage
    .getByTestId("pill-row")
    .getByRole("button", { name: /^Queue/ });
  await expect(pill).toBeVisible();

  await stage.keyboard.press("/");
  const search = stage.getByRole("searchbox", {
    name: "Search songs or artists",
  });
  await expect(search).toBeFocused();
  const mute = stage.getByRole("button", { name: "Mute preview" });
  const rowEnd = await box(mute);
  const pillBox = await box(pill);
  expect(rowEnd.x + rowEnd.width).toBeLessThan(pillBox.x);
});
