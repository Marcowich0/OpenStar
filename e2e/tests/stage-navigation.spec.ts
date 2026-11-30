import type { Locator } from "@playwright/test";

import { expect, newParty, test } from "../fixtures";

// The Stage computer reaches everything with buttons (Marc asked,
// 2026-11-30): the Menu's Admin area opens in the Stage's own tab, the Admin
// area leads back with Back to the Stage, and the song browser's Download
// songs pill sits clear of the search row.

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  expect(found).not.toBeNull();
  return found ?? { x: 0, y: 0, width: 0, height: 0 };
}

test("the Menu opens the Admin area, and Back to the Stage comes back", async ({
  stage,
}) => {
  await newParty(stage);
  const frame = stage.locator("[data-stage-frame]");
  await expect(frame).toHaveAttribute("data-scene", "songBrowser");

  await stage.getByRole("button", { name: "Menu", exact: true }).click();
  await stage.getByRole("menuitem", { name: "Admin area" }).click();
  await expect(stage).toHaveURL(/\/admin$/);
  const sections = stage.getByRole("navigation", { name: "Admin sections" });
  for (const name of ["Downloads", "Songs", "Library problems", "Profiles"]) {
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

test("the Download songs pill sits clear of the open search row", async ({
  stage,
}) => {
  await newParty(stage);
  const pill = stage
    .getByTestId("pill-row")
    .getByRole("button", { name: "Download songs" });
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
