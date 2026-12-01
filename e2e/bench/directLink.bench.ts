import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

import {
  chromium,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import {
  FIXTURE_SONGS,
  PHONE_DEVICE,
  STAGE_VIEWPORT,
  expect,
  newParty,
  trustStageBrowser,
} from "../fixtures";
import { writeSungWav } from "../wav";

// How late a Phone's Pitch readings reach the Stage, over the WebSocket
// relay alone and over a Direct link (ADR 0010), on a Phone link with loss
// and jitter. Run by scripts/bench-direct-link.sh, never by `just e2e`: the
// Phone's browser is in a network namespace of its own behind a veth pair
// with `tc netem` on both ends (the Phone's Wi-Fi hop, both ways); the server
// and the Stage share the other namespace, unimpaired. The real app runs in
// Chromium on both sides; the Stage page records when each reading reaches
// its JavaScript, by either way, and keeps those the Stage's reading gate
// would take (newer than every one taken before).

const PORT = Number(process.env.OPENSTAR_BENCH_PORT);
/** The Phone's way to the server (`phoneBrowser.ts` forwards it across the veth). */
const PHONE_ORIGIN = `http://localhost:${String(PORT)}`;
const PHONE_BROWSER_PORT = 9555;
/** The commands that run `ip` and `tc` here (the host's, through its loader). */
const IP = (process.env.OPENSTAR_BENCH_IP ?? "ip").split(" ");
const TC = (process.env.OPENSTAR_BENCH_TC ?? "tc").split(" ");
const SECONDS = Number(process.env.OPENSTAR_BENCH_SECONDS ?? "20");

/** Each Phone link condition: `tc netem` arguments on both ends of the veth. */
const CONDITIONS: { name: string; netem: string[] | null }[] = [
  { name: "clean", netem: null },
  {
    name: "jitter 3±2 ms, 1 % loss",
    netem: ["delay", "3ms", "2ms", "loss", "1%"],
  },
  {
    name: "jitter 5±4 ms, 3 % loss",
    netem: ["delay", "5ms", "4ms", "loss", "3%"],
  },
  {
    // Gilbert-Elliott: into a bad state 1 % of packets, out 30 %; 70 % lost
    // in it, 0.1 % outside: about 2.3 % lost, in bursts of about 3.
    name: "jitter 5±3 ms, bursty loss (Gilbert-Elliott)",
    netem: [
      "delay",
      "5ms",
      "3ms",
      "loss",
      "gemodel",
      "1%",
      "30%",
      "70%",
      "0.1%",
    ],
  },
];

function run(command: string[]) {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("no command");
  const result = spawnSync(program, args, { encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`${command.join(" ")}: ${result.stderr}`);
}

/** `tc` with `args`, in the server's namespace or the Phone's. */
function tc(where: "lan" | "phone", args: string[]): string[] {
  return where === "lan"
    ? [...TC, ...args]
    : [...IP, "netns", "exec", "phone", ...TC, ...args];
}

/** Sets `netem` on both ends of the Phone's veth, or clears it. */
function setNetem(netem: string[] | null) {
  for (const [where, device] of [
    ["lan", "vlan"],
    ["phone", "vphone"],
  ] as const) {
    const [program, ...args] = tc(where, [
      "qdisc",
      "del",
      "dev",
      device,
      "root",
    ]);
    // Fails when there is none: nothing to clear.
    spawnSync(program ?? "tc", args);
    if (netem)
      run(
        tc(where, ["qdisc", "add", "dev", device, "root", "netem", ...netem]),
      );
  }
}

/** Launches the Phone's browser in its namespace; returns its endpoint. */
async function launchPhoneBrowser(wav: string): Promise<string> {
  const [program, ...args] = IP;
  const child = spawn(
    program ?? "ip",
    [
      ...args,
      "netns",
      "exec",
      "phone",
      process.execPath,
      "bench/phoneBrowser.ts",
      wav,
      String(PORT),
      String(PHONE_BROWSER_PORT),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (line.startsWith("ws://"))
      return line.replace(/\/\/[^/:]+:/, "//10.9.0.2:");
  }
  throw new Error("the Phone's browser did not start");
}

/** What the Stage page records (see `recordArrivals`). */
interface Recorded {
  /** [capture time, arrival − capture] of every reading the gate would take. */
  taken: [number, number][];
  webSocket: number;
  directLink: number;
}

/** Runs on the Stage page before its scripts: records each reading's arrival. */
function recordArrivals() {
  const bench = {
    newest: Number.NEGATIVE_INFINITY,
    taken: [] as [number, number][],
    webSocket: 0,
    directLink: 0,
  };
  (window as unknown as { bench: typeof bench }).bench = bench;
  const take = (captureMs: number, path: "webSocket" | "directLink") => {
    if (!(captureMs > bench.newest)) return;
    bench.newest = captureMs;
    bench[path] += 1;
    bench.taken.push([captureMs, performance.now() - captureMs]);
  };
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener("message", (event: MessageEvent) => {
        if (
          typeof event.data === "string" &&
          event.data.startsWith('{"type":"pitchReading"')
        ) {
          const message = JSON.parse(event.data) as {
            reading: { captureMs: number };
          };
          take(message.reading.captureMs, "webSocket");
        }
      });
    }
  };
  const handler = Object.getOwnPropertyDescriptor(
    RTCDataChannel.prototype,
    "onmessage",
  );
  const benched = new WeakSet<RTCDataChannel>();
  Object.defineProperty(RTCDataChannel.prototype, "onmessage", {
    configurable: true,
    get(this: RTCDataChannel) {
      return handler?.get?.call(this) as unknown;
    },
    set(this: RTCDataChannel, value: unknown) {
      if (!benched.has(this)) {
        benched.add(this);
        this.addEventListener("message", (event: MessageEvent) => {
          const data: unknown = event.data;
          if (!(data instanceof ArrayBuffer)) return;
          const view = new DataView(data);
          if (view.getUint8(0) !== 1) return;
          for (let at = 9; at + 32 <= data.byteLength; at += 32)
            take(view.getFloat64(at, true), "directLink");
        });
      }
      handler?.set?.call(this, value);
    },
  });
}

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

async function steadyTone(request: APIRequestContext): Promise<number> {
  const { songs } = (await (await request.get("/api/songs")).json()) as {
    songs: { id: number; path: string }[];
  };
  const song = songs.find((s) => s.path === FIXTURE_SONGS.steadyTone);
  if (!song) throw new Error("the fixture Library has no steady tone");
  return song.id;
}

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ??
  Number.NaN;

/** The figures of one run. */
function summarise(recorded: Recorded) {
  const taken = recorded.taken;
  const lateness = taken.map(([, late]) => late).sort((a, b) => a - b);
  const captures = taken.map(([capture]) => capture);
  const gaps = captures
    .slice(1)
    .map((capture, i) => capture - (captures[i] ?? 0))
    .sort((a, b) => a - b);
  // One reading every hop: the readings that never got through are the
  // hops with none.
  const hop = percentile(gaps, 50);
  const span = (captures.at(-1) ?? 0) - (captures[0] ?? 0);
  const expected = Math.round(span / hop) + 1;
  // The judged point's display delay is about the worst lateness of the
  // last 2 s: the mean and the largest of the 2 s windows' worst.
  const windows = new Map<number, number>();
  for (const [capture, late] of taken) {
    const window = Math.floor((capture - (captures[0] ?? 0)) / 2000);
    windows.set(window, Math.max(windows.get(window) ?? 0, late));
  }
  const worst = [...windows.values()];
  const round = (ms: number) => Math.round(ms * 10) / 10;
  return {
    readings: taken.length,
    p50: round(percentile(lateness, 50)),
    p95: round(percentile(lateness, 95)),
    p99: round(percentile(lateness, 99)),
    max: round(lateness.at(-1) ?? Number.NaN),
    delayMean: round(worst.reduce((a, b) => a + b, 0) / worst.length),
    delayMax: round(Math.max(...worst)),
    notTaken: `${(Math.max(0, 1 - taken.length / expected) * 100).toFixed(2)} %`,
    byLink: `${((recorded.directLink / Math.max(1, taken.length)) * 100).toFixed(1)} %`,
  };
}

test("reading lateness at the Stage, WebSocket alone and with a Direct link", async ({
  baseURL,
}, testInfo) => {
  test.setTimeout((CONDITIONS.length * 2 * (SECONDS + 45) + 120) * 1000);
  const wav = await writeSungWav(testInfo.outputPath("sung-440.wav"), 440, 6);
  const phoneBrowser = await chromium.connect(await launchPhoneBrowser(wav));
  const stageBrowser = await chromium.launch();
  const stageContext = await stageBrowser.newContext({
    viewport: STAGE_VIEWPORT,
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  await trustStageBrowser(stageContext);
  await stageContext.addInitScript(recordArrivals);
  const stage = await stageContext.newPage();
  const songId = await steadyTone(stage.request);

  const rows: Record<string, string | number>[] = [];
  let colour = 0;
  for (const condition of CONDITIONS) {
    for (const way of ["webSocket", "directLink"] as const) {
      setNetem(null);
      const code = await newParty(stage);
      const name = `Bench ${String(Date.now() % 100000)}`;
      const colours = ["teal", "sky", "mint", "berry", "bubblegum"];
      const profile = await stage.request.post("/api/profiles", {
        data: {
          name,
          avatar: { kind: "builtIn", key: "star" },
          favouriteColour: colours[colour++ % colours.length],
        },
      });
      expect(profile.ok()).toBe(true);
      setNetem(condition.netem);

      const phoneContext = await phoneBrowser.newContext({
        ...PHONE_DEVICE,
        permissions: ["microphone"],
        baseURL: PHONE_ORIGIN,
      });
      if (way === "webSocket")
        await phoneContext.addInitScript(() => {
          Reflect.deleteProperty(window, "RTCPeerConnection");
        });
      const phone = await phoneContext.newPage();
      await phone.goto(`/?join=${code}&perf`);
      // The mic needs a secure context: `localhost` is one.
      expect(await phone.evaluate(() => window.isSecureContext)).toBe(true);
      await phone.getByRole("button", { name, exact: true }).click();
      await expect(phone.getByRole("tab", { name: "Songs" })).toBeVisible();
      await sendFromPhone(phone, {
        type: "addRequest",
        songId,
        requestedPlayers: null,
      });
      await phone
        .getByRole("button", { name: "Turn on my mic" })
        .click({ force: true });
      const rate = phone.locator("[data-readings-per-second]");
      await expect
        .poll(
          async () =>
            Number(await rate.getAttribute("data-readings-per-second")),
          { timeout: 30_000 },
        )
        .toBeGreaterThan(60);
      if (way === "directLink")
        await expect
          .poll(
            () =>
              stage.evaluate(
                () =>
                  (window as unknown as { bench: Recorded }).bench.directLink,
              ),
            { timeout: 30_000 },
          )
          .toBeGreaterThan(0);
      // Let clock sync settle, then record.
      await stage.waitForTimeout(3000);
      await stage.evaluate(() => {
        const bench = (window as unknown as { bench: Recorded }).bench;
        bench.taken = [];
        bench.webSocket = 0;
        bench.directLink = 0;
      });
      await stage.waitForTimeout(SECONDS * 1000);
      const recorded = await stage.evaluate(
        () => (window as unknown as { bench: Recorded }).bench,
      );
      rows.push({ condition: condition.name, way, ...summarise(recorded) });
      console.log(JSON.stringify(rows.at(-1)));
      setNetem(null);
      await phoneContext.close();
    }
  }
  setNetem(null);
  console.table(rows);
  await testInfo.attach("lateness.json", {
    body: JSON.stringify(rows, null, 2),
    contentType: "application/json",
  });
  await stageBrowser.close();
  await phoneBrowser.close();
});
