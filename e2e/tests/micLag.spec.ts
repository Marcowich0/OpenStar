import type { APIRequestContext, Page } from "@playwright/test";

import { expect, FIXTURE_SONGS, newParty, test } from "../fixtures";

// Show mic lag (the Stage option, switched from Menu › Mics): while a Song
// plays, the sing screen shows each seated Player's lag. A Local mic of the
// shared `--wav` Mic bridge (`scripts/e2e.sh`, the tone on channel 0) sings,
// so the readout has real readings: the pitch line's delay, how late the
// readings arrive, the Mic delay, about 200 readings a second and the
// longest gap. The options are the server's, so the test leaves the
// defaults behind, and channel 0 switched off.

test.afterEach(async ({ request }) => {
  await request.put("/api/stage-options", { data: {} });
});

/** Sends `message` as the Phone over a second socket of its own page. */
async function sendFromPhone(phone: Page, message: object): Promise<unknown> {
  return phone.evaluate(
    (message) =>
      new Promise((resolve, reject) => {
        const phoneId = localStorage.getItem("openstar.phoneId");
        const socket = new WebSocket(`ws://${location.host}/ws`);
        socket.onopen = () => {
          socket.send(JSON.stringify({ type: "hello", phoneId }));
        };
        socket.onmessage = (event) => {
          const reply = JSON.parse(String(event.data)) as {
            type: string;
            party?: unknown;
          };
          if (reply.type === "phoneStatus")
            socket.send(JSON.stringify(message));
          if (reply.type === "rejected") reject(new Error(String(event.data)));
          if (reply.type === "partyChanged" && reply.party) {
            socket.close();
            resolve(reply.party);
          }
        };
      }),
    message,
  );
}

async function songId(request: APIRequestContext, path: string) {
  const { songs } = (await (await request.get("/api/songs")).json()) as {
    songs: { id: number; path: string }[];
  };
  const song = songs.find((s) => s.path === path);
  if (!song) throw new Error(`the fixture Library has no ${path}`);
  return song.id;
}

/** Opens Menu › Mics, with the bridge approved if it was waiting. */
async function openMics(stage: Page) {
  await stage.getByRole("button", { name: "Menu", exact: true }).click();
  await stage.getByRole("menuitem", { name: "Mics", exact: true }).click();
  const mics = stage.getByRole("dialog", { name: "Mics" });
  const waiting = mics.getByRole("group", { name: "New bridges" });
  const bridge = mics.getByTestId("mics-bridge");
  await expect(waiting.or(bridge).first()).toBeVisible({ timeout: 15_000 });
  if (await waiting.isVisible()) {
    await waiting
      .getByRole("button", { name: /^Approve mic bridge .*, code \d{4}$/ })
      .click();
  }
  await expect(bridge.getByText("Open", { exact: true })).toBeVisible();
  return { mics, bridge };
}

/** Switches the bridge's channel 0 on or off, and Show mic lag if given. */
async function setMics(stage: Page, input1On: boolean, showMicLag?: boolean) {
  const { mics, bridge } = await openMics(stage);
  const input1 = bridge.getByRole("switch", {
    name: /· Input 1 switched on$/,
  });
  if ((await input1.getAttribute("aria-checked")) !== String(input1On))
    await input1.click();
  await expect(input1).toHaveAttribute("aria-checked", String(input1On));
  if (showMicLag !== undefined) {
    const lag = mics.getByRole("switch", { name: "Show mic lag" });
    if ((await lag.getAttribute("aria-checked")) !== String(showMicLag)) {
      const saved = stage.waitForResponse(
        (response) =>
          response.url().endsWith("/api/stage-options") &&
          response.request().method() === "PUT",
      );
      await lag.click();
      await saved;
    }
    await expect(lag).toHaveAttribute("aria-checked", String(showMicLag));
  }
  await stage.keyboard.press("Escape");
  await expect(stage.getByRole("dialog", { name: "Mics" })).toHaveCount(0);
}

test("Show mic lag, switched on from Menu › Mics, shows a Mic bridge Player's live lag on the sing screen", async ({
  stage,
  openPhone,
  request,
}) => {
  test.setTimeout(90_000);
  const code = await newParty(stage);
  await setMics(stage, true, true);
  let requestId: number | null = null;
  let phone: Page | null = null;
  try {
    const name = `Lag ${String(Date.now() % 100000)}`;
    const made = await request.post("/api/profiles", {
      data: {
        name,
        avatar: { kind: "builtIn", key: "star" },
        favouriteColour: "teal",
      },
    });
    expect(made.ok()).toBe(true);
    phone = await openPhone();
    await phone.goto(`/?join=${code}`);
    await phone.getByRole("button", { name, exact: true }).click();
    await expect(phone.getByRole("tab", { name: "Songs" })).toBeVisible();
    const party = (await sendFromPhone(phone, {
      type: "addRequest",
      songId: await songId(request, FIXTURE_SONGS.steadyTone),
      requestedPlayers: null,
    })) as { queue: { requestId: number }[] };
    requestId = party.queue[0]?.requestId ?? null;

    // The bridge's free Local mic is prefilled on the seat.
    const frame = stage.locator("[data-stage-frame]");
    await expect(frame).toHaveAttribute("data-scene", "lineUp");
    await expect(
      stage.getByRole("group", { name }).getByRole("button", { name: /Mic/ }),
    ).toContainText("multichannel.wav · Input 1");
    // Nothing shows before a Song plays.
    await expect(stage.getByTestId("mic-lag-readout")).toHaveCount(0);

    await stage.keyboard.press(" ");
    await expect(frame).toHaveAttribute("data-scene", "sing");
    const readout = stage.getByRole("complementary", { name: "Mic lag" });
    await expect(readout).toBeVisible();
    const row = readout.locator('[data-lag-seat="0"]');
    await expect(row).toContainText(name);
    await expect(row).toContainText("Mic bridge");
    // A Mic bridge reads its tone every 5 ms: about 200 readings a second.
    const perSecond = row.locator('[data-lag="perSecond"]');
    await expect
      .poll(async () => Number(await perSecond.textContent()), {
        timeout: 10_000,
      })
      .toBeGreaterThan(50);
    await expect(row.locator('[data-lag="lineDelay"]')).toHaveText(/^\d+ ms$/);
    await expect(row.locator('[data-lag="late"]')).toHaveText(
      /^\d+ \/ \d+ \/ \d+ ms$/,
    );
    await expect(row.locator('[data-lag="micDelay"]')).toHaveText(/^-?\d+ ms$/);
    await expect(row.locator('[data-lag="gap"]')).toHaveText(/^\d+ ms$/);
  } finally {
    if (phone && requestId !== null)
      await sendFromPhone(phone, {
        type: "controlSong",
        requestId,
        control: "skip",
      }).catch(() => undefined);
    await expect(stage.locator("[data-stage-frame]")).toHaveAttribute(
      "data-scene",
      /songBrowser|lineUp|results/,
    );
    await setMics(stage, false);
  }
});
