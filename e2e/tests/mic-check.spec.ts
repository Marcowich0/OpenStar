import { expect, newParty, test } from "../fixtures";
import { createProfile, joinByPad } from "../flows";
import { writeSungWav } from "../wav";

// Check my mic: a Phone that is no seat's Mic turns its mic on from the
// Stage tab, sees its level against its Mic threshold, and the Stage's Mics
// screen meters it at the same time in the Phones group, where the line
// moves with ←/→ and the Phone shows the hand setting. Back on the Phone
// turns its mic off again, and the Stage says so.

test("Check my mic: a Phone's level and Mic threshold on the Phone and on the Stage's Mics screen", async ({
  stage,
  openPhone,
  request,
}, testInfo) => {
  test.setTimeout(60_000);
  const code = await newParty(stage);
  const name = await createProfile(request, "Check", "teal");
  const wav = await writeSungWav(testInfo.outputPath("sung-440.wav"), 440, 6);
  const phone = await openPhone({ wav });
  await joinByPad(phone, code, name);

  await phone.getByRole("tab", { name: "Stage" }).click();
  await phone.getByRole("button", { name: "Check my mic" }).click();
  const check = phone.getByTestId("phone-mic-check");
  await expect(
    check.getByText("Turn on your mic to see how loud it hears you."),
  ).toBeVisible();
  await check.getByRole("button", { name: "Turn on my mic" }).click();
  await expect(check.getByRole("heading", { name: "Mic is on" })).toBeVisible();
  const slider = check.getByRole("slider", { name: /Mic threshold/ });
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue("-30");
  await expect(check.getByText("Default: not calibrated")).toBeVisible();

  // The Stage meters this Phone while its mic is on.
  await stage.getByRole("button", { name: "Menu", exact: true }).click();
  await stage.getByRole("menuitem", { name: "Mics", exact: true }).click();
  const phones = stage
    .getByRole("dialog", { name: "Mics" })
    .getByRole("group", { name: "Phones" });
  const row = phones.locator("li", { hasText: `${name}'s phone` });
  await expect(row.getByText("Mic on")).toBeVisible();

  // ←/→ on the Stage move this Phone's line; the Phone shows it.
  const line = row.getByRole("slider", { name: `${name}'s phone threshold` });
  await expect(line).not.toHaveAttribute("aria-disabled", "true");
  await line.focus();
  for (let step = 0; step < 4; step += 1)
    await stage.keyboard.press("ArrowLeft");
  await expect(line).toHaveAttribute("aria-valuenow", "-34");
  await expect(row.getByText("set by hand")).toBeVisible();
  await expect(slider).toHaveValue("-34");
  await expect(check.getByText("Set by hand")).toBeVisible();

  // Back on the Phone turns its mic off; the Stage stops metering it.
  await check.getByRole("button", { name: "Back" }).click();
  await expect(row.getByText("Mic off")).toBeVisible();
});
