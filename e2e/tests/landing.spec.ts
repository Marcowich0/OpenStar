import { PHONE_DEVICE, STAGE_VIEWPORT, expect, test } from "../fixtures";

// `/` on a wide screen is the desktop landing page; a Phone gets the Join
// code pad straight away.

test("a desktop browser lands on the landing page and reaches the pad by Join a Party", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    viewport: STAGE_VIEWPORT,
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  const page = await context.newPage();
  await page.goto("/");
  const landing = page.getByRole("heading", {
    name: "Your karaoke night, ready to go.",
  });
  await expect(landing).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start the Stage" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Admin area" })).toHaveAttribute(
    "href",
    "/admin",
  );

  await page.getByRole("button", { name: "Join a Party" }).click();
  await expect(
    page.getByRole("heading", { name: "Join the Party" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(landing).toBeVisible();
  await context.close();
});

test("a Phone gets the pad, not the landing page", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    ...PHONE_DEVICE,
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  const page = await context.newPage();
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Join the Party" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Your karaoke night, ready to go." }),
  ).toHaveCount(0);
  await context.close();
});
