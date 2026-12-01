import type { APIRequestContext, Page, WebSocket } from "@playwright/test";

import { expect, FIXTURE_SONGS, newParty, test } from "../fixtures";
import { writeSungWav } from "../wav";

// A Phone's Direct link (ADR 0010): once its mic is on, the Phone offers the
// Stage a WebRTC data channel through the server, and its Pitch readings go
// over it, past the server: the Phone's WebSocket stops carrying them and
// the Stage's stops receiving them, while the Stage still scores the
// Phone's singing. On the cross-origin-isolated Stage page, with host
// candidates only. Where the Phone has no WebRTC, readings go through the
// server as before.

/** Sends `message` as the Phone, over a second socket of its page. */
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

async function createProfile(request: APIRequestContext, colour: string) {
  const name = `Link ${String(Date.now() % 100000)}`;
  const response = await request.post("/api/profiles", {
    data: {
      name,
      avatar: { kind: "builtIn", key: "star" },
      favouriteColour: colour,
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as { id: number; name: string };
}

async function songId(request: APIRequestContext, path: string) {
  const { songs } = (await (await request.get("/api/songs")).json()) as {
    songs: { id: number; path: string }[];
  };
  const song = songs.find((s) => s.path === path);
  if (!song) throw new Error(`the fixture Library has no ${path}`);
  return song.id;
}

/** Counts the WebSocket messages of each `type` a page sends and receives. */
function countFrames(page: Page) {
  const sent = new Map<string, number>();
  const received = new Map<string, number>();
  const count = (into: Map<string, number>, payload: string | Buffer) => {
    if (typeof payload !== "string") return;
    const type = /"type":"(\w+)"/.exec(payload)?.[1];
    if (type) into.set(type, (into.get(type) ?? 0) + 1);
  };
  page.on("websocket", (socket: WebSocket) => {
    socket.on("framesent", ({ payload }) => {
      count(sent, payload);
    });
    socket.on("framereceived", ({ payload }) => {
      count(received, payload);
    });
  });
  return {
    sent: (type: string) => sent.get(type) ?? 0,
    received: (type: string) => received.get(type) ?? 0,
  };
}

/** Joins as a new Profile, asks for the Steady Tone Song and turns the mic on. */
async function singingPhone(
  phone: Page,
  request: APIRequestContext,
  code: string,
  colour: string,
) {
  const profile = await createProfile(request, colour);
  // `?perf`: the takeover's readout, to see readings leave.
  await phone.goto(`/?join=${code}&perf`);
  await phone.getByRole("button", { name: profile.name, exact: true }).click();
  await expect(phone.getByRole("tab", { name: "Songs" })).toBeVisible();
  const party = (await sendFromPhone(phone, {
    type: "addRequest",
    songId: await songId(request, FIXTURE_SONGS.steadyTone),
    requestedPlayers: null,
  })) as { queue: { requestId: number }[] };
  const turnOn = phone.getByRole("button", { name: "Turn on my mic" });
  await expect(turnOn).toBeVisible();
  await turnOn.click({ force: true });
  await expect(phone.getByText("Mic is on")).toBeVisible();
  const rate = phone.locator("[data-readings-per-second]");
  await expect
    .poll(
      async () => Number(await rate.getAttribute("data-readings-per-second")),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(60);
  return party.queue[0]?.requestId ?? -1;
}

test("a Phone's readings reach the isolated Stage over a Direct link, past the server, and score", async ({
  stage,
  openPhone,
  request,
}, testInfo) => {
  test.setTimeout(90_000);
  const stageFrames = countFrames(stage);
  const code = await newParty(stage);
  expect(await stage.evaluate(() => window.crossOriginIsolated)).toBe(true);
  const wav = await writeSungWav(testInfo.outputPath("sung-440.wav"), 440, 6);
  const phone = await openPhone({ wav });
  const phoneFrames = countFrames(phone);
  const requestId = await singingPhone(phone, request, code, "sky");

  // The Phone offered a link through the server, and the Stage answered.
  expect(phoneFrames.sent("rtcSignal")).toBeGreaterThan(0);
  expect(phoneFrames.received("rtcSignal")).toBeGreaterThan(0);
  // Once it is open, no reading goes through the server: the Phone's
  // WebSocket sends none, and the Stage's receives none.
  await expect
    .poll(
      async () => {
        const phoneBefore = phoneFrames.sent("pitchReading");
        const stageBefore = stageFrames.received("pitchReading");
        await phone.waitForTimeout(1000);
        return (
          phoneFrames.sent("pitchReading") -
          phoneBefore +
          stageFrames.received("pitchReading") -
          stageBefore
        );
      },
      { timeout: 20_000 },
    )
    .toBe(0);
  // Clock pings go over the link too.
  const pings = phoneFrames.sent("clockPing");
  await phone.waitForTimeout(1500);
  expect(phoneFrames.sent("clockPing")).toBe(pings);

  const frame = stage.locator("[data-stage-frame]");
  await expect(frame).toHaveAttribute("data-scene", "lineUp");
  let playing = false;
  try {
    await stage.keyboard.press(" ");
    playing = true;
    await expect(frame).toHaveAttribute("data-scene", "sing");
    // The Stage scores what came over the link.
    await expect
      .poll(
        async () =>
          Number(await phone.getByTestId("takeover-score").textContent()),
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
    await expect(stage.locator("[data-lane-header][data-lost]")).toHaveCount(0);
  } finally {
    if (playing)
      await sendFromPhone(phone, {
        type: "controlSong",
        requestId,
        control: "skip",
      }).catch(() => undefined);
  }
});

test("a Phone without WebRTC sends its readings through the server as before", async ({
  stage,
  openPhone,
  request,
}, testInfo) => {
  test.setTimeout(60_000);
  const stageFrames = countFrames(stage);
  const code = await newParty(stage);
  const wav = await writeSungWav(testInfo.outputPath("sung-440.wav"), 440, 6);
  const phone = await openPhone({ wav });
  await phone.addInitScript(() => {
    Reflect.deleteProperty(window, "RTCPeerConnection");
  });
  const phoneFrames = countFrames(phone);
  await singingPhone(phone, request, code, "mint");

  const phoneBefore = phoneFrames.sent("pitchReading");
  const stageBefore = stageFrames.received("pitchReading");
  await phone.waitForTimeout(1000);
  expect(phoneFrames.sent("pitchReading") - phoneBefore).toBeGreaterThan(60);
  expect(stageFrames.received("pitchReading") - stageBefore).toBeGreaterThan(
    60,
  );
  expect(phoneFrames.sent("rtcSignal")).toBe(0);
});
