import { expect, newParty, test } from "../fixtures";

// The song browser (#177): with an empty Queue the Stage rests on the cover
// carousel; ← and → step the selected Song. + Queue (`A`) adds it at the end
// of the Queue and stays on the song browser; Sing now (here Enter on the
// selected cover) puts it first, and its Line-up shows.

test("the Stage queues a Song with + Queue, then sings another now", async ({
  stage,
}) => {
  await newParty(stage);
  // A fresh Stage: New party's People overlay gives the focus back to its opener.
  await stage.reload();
  const frame = stage.locator("[data-stage-frame]");
  const title = () => stage.getByTestId("song-info").getByRole("heading");

  await expect(stage.getByTestId("stage-logo")).toHaveText("OpenStar");
  await expect(stage.getByRole("button", { name: "Sing now" })).toBeVisible();
  await expect(
    stage.getByRole("button", { name: "Add to the Queue" }),
  ).toBeVisible();
  await expect(title()).not.toBeEmpty();
  const first = (await title().textContent()) ?? "";

  // The selected cover holds the focus; → steps to the next Song.
  await expect(stage.getByTestId("carousel-selected")).toBeFocused();
  await stage.keyboard.press("ArrowRight");
  await expect(title()).not.toHaveText(first);
  const picked = (await title().textContent()) ?? "";
  await stage.keyboard.press("ArrowLeft");
  await expect(title()).toHaveText(first);
  await stage.keyboard.press("ArrowRight");
  await expect(title()).toHaveText(picked);

  // + Queue: the first Song queued is the head, but the Stage stays here,
  // with the Up next banner leading to its Line-up.
  await stage.keyboard.press("a");
  await expect(stage.getByTestId("song-queued")).toHaveText("Number 1");
  await expect(frame).toHaveAttribute("data-scene", "songBrowser");
  await expect(stage.getByTestId("browse-up-next")).toHaveAccessibleName(
    `Up next: ${picked}. Back to Line-up`,
  );

  // Sing now goes ahead of it: its Line-up shows at once.
  await stage.keyboard.press("ArrowLeft");
  await expect(title()).toHaveText(first);
  // The focus follows the selection a render later; Enter needs it there.
  await expect(stage.getByTestId("carousel-selected")).toBeFocused();
  await stage.keyboard.press("Enter");
  await expect(frame).toHaveAttribute("data-scene", "lineUp");
  await expect(stage.getByRole("heading", { level: 1 })).toHaveText(first);

  // Start holds the focus, so Enter would start the Line-up as it stands;
  // Esc goes back to the song browser, the Line-up behind Up next.
  await expect(
    stage.getByRole("button", { name: "Start", exact: true }),
  ).toBeFocused();
  await stage.keyboard.press("Escape");
  await expect(frame).toHaveAttribute("data-scene", "songBrowser");
  await expect(stage.getByTestId("browse-up-next")).toHaveAccessibleName(
    `Up next: ${first}. Back to Line-up`,
  );

  // Leave the Stage on an empty Queue for the next test.
  await newParty(stage);
});
