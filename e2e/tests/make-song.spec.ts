import type { APIRequestContext } from "@playwright/test";

import { ADMIN_PIN, expect, newParty, openBackstage, test } from "../fixtures";
import { openDownloadsView } from "../flows";

// Making a Song from a video on the Stage, from the search words to the
// Library, against the yt-dlp stub and a fake Song maker (`just e2e`): never
// a video site or UltraSinger. The stub's hits carry the search words, so
// the artist and title are guessed from them.
//
// The suite shares one Library: the test deletes the Song it made.

const ARTIST = "Placeholder Singer";
const TITLE = "Tune From A Video";

/** Generous: the machine is shared with other builds. */
const SLOW = { timeout: 60_000 };

async function deleteOurSong(request: APIRequestContext): Promise<void> {
  const unlock = await request.post("/api/unlock", {
    data: { pin: ADMIN_PIN },
  });
  expect(unlock.status()).toBe(200);
  const response = await request.get("/api/songs", {
    params: { search: TITLE },
  });
  const { songs } = (await response.json()) as { songs: { id: number }[] };
  for (const { id } of songs) {
    const deleted = await request.delete(`/api/songs/${String(id)}`);
    expect(deleted.status()).toBe(204);
  }
}

test("a Song is made from a video, from Backstage", async ({ stage }) => {
  test.setTimeout(180_000);
  await newParty(stage);
  await openBackstage(stage, "Download songs");
  const page = stage.getByRole("dialog", { name: "Download songs" });
  try {
    // 1. Search, with nothing on USDB; the videos are asked for.
    await page
      .getByRole("searchbox", { name: "Search USDB" })
      .fill(`${ARTIST} - ${TITLE}`);
    await page.getByRole("button", { name: "Find videos" }).click();
    const videos = page.getByRole("list", {
      name: "Videos to make a Song from",
    });
    await expect(videos.getByRole("listitem")).toHaveCount(6, SLOW);

    // 2. Pick one; the names are guessed and can be corrected.
    await videos.getByRole("button").first().click();
    const sheet = stage.getByRole("dialog", { name: "Make a Song" });
    await expect(sheet.getByLabel("Artist")).toHaveValue(ARTIST);
    await sheet.getByLabel("Title").fill(TITLE);
    await sheet.getByRole("button", { name: "Make the Song" }).click();

    // 3. Starting asks for the PIN.
    const pad = stage.getByRole("dialog", { name: "Admin PIN" });
    await expect(pad).toBeVisible();
    for (const digit of ADMIN_PIN)
      await pad.getByRole("button", { name: digit, exact: true }).click();
    await pad.getByRole("button", { name: "OK" }).click();
    await expect(sheet).toHaveCount(0);

    // 4. The Activity view follows it into the Library, ready for the Queue.
    await openDownloadsView(page, "Activity");
    const row = page
      .getByRole("list", { name: "Last 24 hours" })
      .getByRole("listitem")
      .filter({ hasText: TITLE })
      .first();
    await expect(row).toContainText("In the Library", SLOW);
    await expect(row.getByRole("button", { name: "Add to Queue" })).toBeVisible(
      SLOW,
    );
  } finally {
    await deleteOurSong(stage.request);
  }
});
