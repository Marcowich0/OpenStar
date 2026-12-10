import {
  expect,
  FIXTURE_SONGS,
  newParty,
  openBackstage,
  test,
} from "../fixtures";

// Backstage in real Chromium: the Stage's one place for everything that is
// not singing (Marc asked, 2026-12-10). Its rail switches the sections in
// place, so `/stage` is never left; the song browser's Fix opens its Songs
// section on the selected Song; and the Library problems are a filter there.

test("Backstage shows every section in place, and Esc comes back to the song browser", async ({
  stage,
}) => {
  await newParty(stage);
  const frame = stage.locator("[data-stage-frame]");

  await openBackstage(stage, "Overview");
  const overview = stage.getByRole("dialog", { name: "Overview" });
  // One tile a section, saying what it holds: the fixture Library's Songs.
  await expect(overview.getByTestId("backstage-tile-songs")).toContainText(
    /\d+ Songs/,
  );
  await overview.getByTestId("backstage-tile-options").click();
  await expect(stage.getByRole("dialog", { name: "Options" })).toBeVisible();

  for (const section of [
    "Songs",
    "Download songs",
    "Sound check",
    "Profiles",
  ] as const) {
    await openBackstage(stage, section);
    await expect(stage).toHaveURL(/\/stage$/);
  }
  // Sound check: the three steps, above the Mics screen.
  await openBackstage(stage, "Sound check");
  const steps = stage
    .getByRole("dialog", { name: "Sound check" })
    .getByRole("list", { name: "Sound check steps" });
  await expect(steps.getByRole("listitem")).toHaveCount(3);

  await stage.keyboard.press("Escape");
  await expect(stage.locator("[data-overlay]")).toHaveCount(0);
  await expect(frame).toHaveAttribute("data-scene", "songBrowser");
});

test("Fix on the song browser opens the selected Song's panel, and the Library problems are a filter of Songs", async ({
  stage,
}) => {
  await newParty(stage);
  const title =
    (await stage.getByTestId("song-info").getByRole("heading").textContent()) ??
    "";
  expect(title).not.toBe("");

  await stage.keyboard.press("f");
  const songs = stage.getByRole("dialog", { name: "Songs" });
  const panel = songs.getByRole("region", { name: `Fix ${title}` });
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole("button", { name: `Delete ${title}` }),
  ).toBeVisible();
  // Another Song's panel takes its place.
  const other = title === "Steady Tone" ? "Sine Melody" : "Steady Tone";
  await songs
    .getByRole("list", { name: "Songs in the Library" })
    .getByRole("button", { name: new RegExp(other) })
    .click();
  await expect(
    songs.getByRole("region", { name: `Fix ${other}` }),
  ).toBeVisible();
  await expect(panel).toHaveCount(0);

  await songs
    .getByRole("group", { name: "Show" })
    .getByRole("button", { name: /^Library problems/ })
    .click();
  await expect(
    songs
      .getByRole("list", { name: "Library problems" })
      .getByRole("listitem")
      .filter({ hasText: FIXTURE_SONGS.rejected }),
  ).toHaveCount(1);
  await expect(stage).toHaveURL(/\/stage$/);
});
