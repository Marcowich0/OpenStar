import { expect, newParty, openBackstage, test } from "../fixtures";
import { createProfile, joinByPad } from "../flows";
import { writeSungWav } from "../wav";

// Check my mic: a Phone that is no seat's Mic turns its mic on from the
// Stage tab, sees its level against its Mic threshold, and the Stage's Mics
// screen meters it at the same time in the Phones group, where the line
// moves with ←/→ and the Phone shows the hand setting. Its Mic delay is set
// by hand from either. Back on the Phone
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
  const threshold = check.getByTestId("threshold-meter");
  await expect(threshold.getByText("Default: not calibrated")).toBeVisible();

  // The Stage meters this Phone while its mic is on.
  await openBackstage(stage, "Sound check");
  const phones = stage
    .getByRole("dialog", { name: "Sound check" })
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
  await expect(threshold.getByText("Set by hand")).toBeVisible();

  // The Mic delay by hand, from the Stage and from the Phone.
  const delay = check.getByRole("slider", { name: /Mic delay/ });
  await expect(delay).toHaveValue("300");
  const onStage = row.getByRole("group", { name: /^Mic delay/ });
  await onStage.getByRole("button", { name: /^More/ }).click();
  await expect(delay).toHaveValue("310");
  await delay.fill("250");
  await expect(onStage).toHaveAttribute("data-phone-delay", "250");
  await stage.screenshot({ path: testInfo.outputPath("stage-delay.png") });
  await delay.scrollIntoViewIfNeeded();
  await phone.screenshot({ path: testInfo.outputPath("phone-delay.png") });
  await check.getByRole("button", { name: "Undo hand setting" }).click();
  await expect(onStage).toHaveAttribute("data-phone-delay", "300");

  // Back on the Phone turns its mic off; the Stage stops metering it.
  await check.getByRole("button", { name: "Back" }).click();
  await expect(row.getByText("Mic off")).toBeVisible();
});
