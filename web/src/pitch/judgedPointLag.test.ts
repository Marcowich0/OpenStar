/**
 * How far the judged point (ADR 0009) trails the music because of the
 * detector's window and hop (ADR 0011), end to end: a sung tone through the
 * real `detector-wasm` reading maker in 128-frame render quanta, the real
 * capture clock, a Player's `PitchBuffer` and `JudgedPoint`, with the Stage's
 * own delivery: a Local mic's ring drained every 4 ms and at each 60 Hz frame,
 * a Phone's readings over a modelled Wi-Fi trip. The Mic delay is 0, so the
 * display delay is what the window, the hop and the delivery add.
 *
 * `OPENSTAR_LAG_WASM` swaps in another build of the module (one without
 * `openstar_detector_window_len` reads every reading as 2048 frames), which is
 * how the numbers before ADR 0011 were measured; `OPENSTAR_LAG_PRINT=1`
 * prints them.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { JudgedPoint } from "../scoring/judgedPoint";
import { createCaptureClock } from "./clock/senderSession";
import { PitchBuffer } from "./pitchBuffer";

const here = (import.meta as ImportMeta & { dirname: string }).dirname;
/** `just wasm` builds it. */
const WASM_FILE = `${here}/../../wasm/openstar_detector.wasm`;
const RATE = 48_000;
const QUANTUM = 128;
const FRAME_MS = 1000 / 60;
const DRAIN_MS = 4;
const SECONDS = 6;

interface DetectorExports {
  memory: WebAssembly.Memory;
  openstar_detector_start: (sampleRate: number, localMic: number) => number;
  openstar_detector_push: (len: number) => number;
  openstar_detector_end_frame: () => number;
  openstar_detector_window_len?: () => number;
}

let env: Record<string, string | undefined> = {};
let detector: WebAssembly.Module;
let clockModule: WebAssembly.Module;

beforeAll(async () => {
  const fs = "node:fs";
  const { readFileSync } = (await import(/* @vite-ignore */ fs)) as {
    readFileSync: (path: string) => Uint8Array<ArrayBuffer>;
  };
  env = (globalThis as { process?: { env: typeof env } }).process?.env ?? {};
  clockModule = new WebAssembly.Module(readFileSync(WASM_FILE).slice());
  detector = new WebAssembly.Module(
    readFileSync(env.OPENSTAR_LAG_WASM ?? WASM_FILE).slice(),
  );
});

/** A steady sung tone at `hz`, as 128-frame render quanta. */
function tone(hz: number): Float32Array {
  return Float32Array.from(
    { length: SECONDS * RATE },
    (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / RATE),
  );
}

/** Each reading the module makes: when it was made (ms) and its window. */
function readings(samples: Float32Array, localMic: boolean) {
  const ex = new WebAssembly.Instance(detector, {})
    .exports as unknown as DetectorExports;
  const input = ex.openstar_detector_start(RATE, localMic ? 1 : 0);
  const made: { madeMs: number; endFrame: number; windowLen: number }[] = [];
  for (let at = 0; at < samples.length; at += QUANTUM) {
    new Float32Array(ex.memory.buffer, input, QUANTUM).set(
      samples.subarray(at, at + QUANTUM),
    );
    if (ex.openstar_detector_push(QUANTUM) !== 1) continue;
    const endFrame = ex.openstar_detector_end_frame();
    made.push({
      // The quantum is rendered once its last frame is in.
      madeMs: (endFrame / RATE) * 1000,
      endFrame,
      windowLen: ex.openstar_detector_window_len?.() ?? 2048,
    });
  }
  return made;
}

/** xorshift32, for a repeatable Wi-Fi trip. */
function rng(seed: number) {
  let x = seed >>> 0;
  return () => {
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    return x / 4_294_967_296;
  };
}

/** A Wi-Fi trip per ms of capture time: 20 ms plus exponential jitter (mean 8 ms). */
function wifiTrips(): Float64Array {
  const next = rng(0x5eed);
  return Float64Array.from(
    { length: SECONDS * 1000 + 1 },
    () => 20 - 8 * Math.log(1 - next()),
  );
}

/**
 * The judged point's display delay (ms) once steady, and the mean gap from
 * Song time to the judged point over the last 2 s, for a Mic singing `hz`
 * whose readings come at a Local mic's cadence or a Phone's.
 */
function displayDelay(
  hz: number,
  mic: "local" | "phone",
  localCadence: boolean,
): { delayMs: number; gapMs: number } {
  const made = readings(tone(hz), localCadence);
  // When the Stage handles each reading: a Local mic's at the next drain
  // (every 4 ms, and at each frame); a Phone's after the Wi-Fi trip of the
  // ms it was made in, in order.
  const trips = wifiTrips();
  let last = 0;
  const handled = made.map(({ madeMs }) => {
    if (mic === "local") {
      const drain = Math.ceil(madeMs / DRAIN_MS) * DRAIN_MS;
      const frame = Math.ceil(madeMs / FRAME_MS) * FRAME_MS;
      return Math.min(drain, frame);
    }
    last = Math.max(last, madeMs + (trips[Math.floor(madeMs)] ?? 20));
    return last;
  });
  // A local session stamps on the page clock; for a Phone the Stage's clock
  // is the device's (offset 0 by construction), so a local session serves.
  const session = createCaptureClock(clockModule).local();
  session.startCapture(0);
  const buffer = new PitchBuffer(4096);
  const judged = new JudgedPoint({
    grid: { gapSeconds: 0, beatsPerMinute: 480 },
    range: { firstBeat: 0, lastBeat: SECONDS * 8 },
    micThresholdDbfs: -120,
    micDelayMs: 0,
  });
  let i = 0;
  const gaps: number[] = [];
  for (let t = FRAME_MS; t < SECONDS * 1000; t += FRAME_MS) {
    for (; i < made.length && (handled[i] ?? Infinity) <= t; i++) {
      const r = made[i];
      if (!r) break;
      const captureMs = session.stamp(
        r.endFrame,
        r.windowLen,
        RATE,
        handled[i] ?? NaN,
      );
      if (captureMs === null) continue;
      buffer.push(
        { captureMs, pitch: 69, clarity: 0.95, loudness: -20 },
        captureMs / 1000,
      );
    }
    judged.advance(t / 1000, buffer);
    if (t > (SECONDS - 2) * 1000) gaps.push(t - judged.at * 1000);
  }
  session.dispose();
  const gapMs = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  return { delayMs: judged.delay * 1000, gapMs };
}

describe("the judged point's display delay from the window and hop", () => {
  const measure = (
    hz: number,
    mic: "local" | "phone",
    localCadence: boolean,
  ) => {
    const measured = displayDelay(hz, mic, localCadence);
    if (env.OPENSTAR_LAG_PRINT === "1")
      console.log(
        `${mic} mic, ${String(hz)} Hz, ${localCadence ? "5" : "10"} ms hop: delay ${measured.delayMs.toFixed(1)} ms, mean gap ${measured.gapMs.toFixed(1)} ms`,
      );
    return measured.delayMs;
  };
  /** Another build measures its own numbers; only this one's are pinned. */
  const pinned = () => env.OPENSTAR_LAG_WASM === undefined;

  it("trails a Local mic by half the short window, a hop, the drain and the margin", () => {
    // 10.7 + 5.3 + up to 4 + 5 ms (2048 frames and a 10 ms hop: 39.7 ms).
    const high = measure(440, "local", true);
    // Half the long window: 16 + 5.3 + 4 + 5 ms.
    const low = measure(98, "local", true);
    if (!pinned()) return;
    expect(high).toBeLessThan(25);
    expect(low).toBeLessThan(31);
    expect(low - high).toBeCloseTo(256 / 48, 0);
  });

  it("is 5 ms shorter for a Local mic at a 5 ms hop than at 10 ms", () => {
    const fast = measure(440, "local", true);
    const slow = measure(440, "local", false);
    if (!pinned()) return;
    expect(slow - fast).toBeGreaterThan(4);
  });

  it("trails a Phone by its trip as well, the window's half the same", () => {
    const high = measure(440, "phone", false);
    const low = measure(98, "phone", false);
    if (!pinned()) return;
    expect(high).toBeLessThan(75);
    expect(low - high).toBeCloseTo(256 / 48, 0);
  });
});
