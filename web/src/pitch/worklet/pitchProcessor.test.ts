// The pitch-detection worklet's real processor (`pitchProcessor.ts`), run
// with the real `detector-wasm` module (`just wasm` builds it into web/wasm/)
// in a stand-in `AudioWorkletGlobalScope`: the same detector cases as the
// native build (`fixtures/detector/`), fed in 128-frame blocks, held to the
// same limits; and, for the same input, the same readings as the native build
// (`fixtures/detector/native/readings.json`).

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  generate,
  percentile,
  pitchErrors,
  readingFailures,
  samplesDigest,
  type CaseFile,
} from "./detectorCases";
import nativeReadingsText from "../../../../fixtures/detector/native/readings.json?raw";
import {
  PITCH_PROCESSOR_NAME,
  type PitchNodeCommand,
  type PitchNodeMessage,
  type PitchProcessorOptions,
  type PitchWorkletMessage,
  type PitchWorkletReading,
} from "./pitchMessages";
import { createReadingRing, RingReader, WAKE_AFTER } from "./readingRing";

/** `just wasm` builds it. */
const WASM_FILE = `${(import.meta as ImportMeta & { dirname: string }).dirname}/../../../wasm/openstar_detector.wasm`;

const caseTexts = import.meta.glob<string>(
  "../../../../fixtures/detector/*.json",
  { query: "?raw", import: "default", eager: true },
);

const cases = Object.entries(caseTexts)
  .map(([file, text]) => ({
    name: (file.split("/").pop() ?? file).replace(/\.json$/, ""),
    file: JSON.parse(text) as CaseFile,
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

interface NativeRun {
  case: string;
  signal: number;
  sampleRate: number;
  /** 10: a Phone's cadence; 5: a Local mic's. */
  hopMs: number;
  samplesDigest: number;
  /** `[pitch, clarity, loudness, endFrame, windowLen]`. */
  readings: [number | null, number, number, number, number][];
}

/** A Phone's cadence and a Local mic's (ms), as `ReadingMaker` takes them. */
const HOPS_MS = [10, 5];

const nativeRuns = (JSON.parse(nativeReadingsText) as { runs: NativeRun[] })
  .runs;

type ProcessorClass = new (options: {
  processorOptions: PitchProcessorOptions;
}) => {
  process: (inputs: Float32Array[][]) => boolean;
  port: { onmessage: ((event: { data: PitchNodeCommand }) => void) | null };
};

let wasm: ArrayBuffer;
let Processor: ProcessorClass;

/** The stand-in for the worklet scope's globals while a processor runs. */
const scope = { sampleRate: 48_000, currentFrame: 0 };
let posted: PitchWorkletMessage[] = [];
/** The `wake` messages a node with a reading ring posted. */
let wakes = 0;

beforeAll(async () => {
  // Read from disk: Vite has no `?inline` for WASM, and src/ has no Node
  // types, so the one call this needs is typed here.
  const fs = "node:fs";
  const { readFileSync } = (await import(/* @vite-ignore */ fs)) as {
    readFileSync: (path: string) => Uint8Array<ArrayBuffer>;
  };
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = readFileSync(WASM_FILE);
  } catch {
    throw new Error(`${WASM_FILE} is missing: run \`just wasm\``);
  }
  wasm = bytes.slice().buffer;

  const registered = new Map<string, ProcessorClass>();
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      readonly port = {
        onmessage: null,
        postMessage: (message: PitchNodeMessage) => {
          if (message.type === "wake") wakes++;
          else posted.push(message);
        },
      };
    },
  );
  vi.stubGlobal("registerProcessor", (name: string, ctor: ProcessorClass) => {
    registered.set(name, ctor);
  });
  Object.defineProperty(globalThis, "sampleRate", {
    get: () => scope.sampleRate,
    configurable: true,
  });
  Object.defineProperty(globalThis, "currentFrame", {
    get: () => scope.currentFrame,
    configurable: true,
  });
  await import("./pitchProcessor");
  const registeredProcessor = registered.get(PITCH_PROCESSOR_NAME);
  if (!registeredProcessor) throw new Error("the processor did not register");
  Processor = registeredProcessor;
});

afterEach(() => {
  posted = [];
  wakes = 0;
});

/** Runs `samples` through a fresh processor, `blockLen` frames per `process` call. */
function run(
  samples: Float32Array,
  sampleRate: number,
  { blockLen = 128, firstFrame = 0, input = true, localMic = false } = {},
): PitchWorkletReading[] {
  scope.sampleRate = sampleRate;
  scope.currentFrame = firstFrame;
  posted = [];
  const processor = new Processor({ processorOptions: { wasm, localMic } });
  for (let at = 0; at < samples.length; at += blockLen) {
    const block = samples.subarray(at, Math.min(samples.length, at + blockLen));
    expect(processor.process(input ? [[block]] : [[]])).toBe(true);
    scope.currentFrame += block.length;
  }
  return posted.filter((m): m is PitchWorkletReading => m.type === "reading");
}

describe("the pitch worklet", () => {
  it("posts every reading as it is made, silent ones too, with endFrame and the sample rate", () => {
    const messages = run(new Float32Array(4096), 48_000);
    // The first reading once the long window (1536 frames) has filled, then
    // one every 512 frames (10 ms at 48 kHz, checked at the end of each
    // 128-frame block).
    expect(messages.map((m) => m.endFrame)).toEqual([
      1536, 2048, 2560, 3072, 3584, 4096,
    ]);
    expect(messages[1]).toEqual({
      type: "reading",
      pitch: null,
      clarity: expect.any(Number) as number,
      loudness: -120,
      zero: true,
      endFrame: 2048,
      windowLen: 1024,
      sampleRate: 48_000,
    });
  });

  it("reads a Local mic every 256 frames (5 ms at 48 kHz)", () => {
    const messages = run(new Float32Array(3072), 48_000, { localMic: true });
    expect(messages.map((m) => m.endFrame)).toEqual([
      1536, 1792, 2048, 2304, 2560, 2816, 3072,
    ]);
  });

  it("reads a low voice from the long window, stamped at its own centre", () => {
    // 98 Hz, then 330 Hz: the long window takes over for the first, the
    // short one again 50 ms into the second.
    const tone = (hz: number, from: number, frames: number) =>
      Float32Array.from(
        { length: frames },
        (_, i) => Math.sin((2 * Math.PI * hz * (from + i)) / 48_000) * 0.3,
      );
    const samples = new Float32Array(19_200);
    samples.set(tone(98, 0, 9600));
    samples.set(tone(330, 9600, 9600), 9600);
    const messages = run(samples, 48_000);
    const low = messages.filter((m) => m.endFrame <= 9600);
    const high = messages.filter((m) => m.endFrame >= 9600 + 4096);
    expect(low.every((m) => m.windowLen === 1536)).toBe(true);
    expect(low.every((m) => Math.abs((m.pitch ?? 0) - 43.0) < 0.1)).toBe(true);
    expect(high.every((m) => m.windowLen === 1024)).toBe(true);
  });

  it("posts a reading in the very process call that made it", () => {
    scope.sampleRate = 44_100;
    scope.currentFrame = 0;
    posted = [];
    const processor = new Processor({ processorOptions: { wasm } });
    const counts: number[] = [];
    for (let block = 0; block < 20; block++) {
      processor.process([[new Float32Array(128)]]);
      scope.currentFrame += 128;
      counts.push(posted.length);
    }
    // Block 12 fills the long window (12 × 128 = 1536); 441 more frames are
    // due after it, so block 16 is the next, and block 20 the one after.
    expect(counts.indexOf(1)).toBe(11);
    expect(counts.indexOf(2)).toBe(15);
    expect(counts.at(-1)).toBe(3);
  });

  it("stamps endFrame on the audio frame clock: currentFrame plus the block", () => {
    const messages = run(new Float32Array(1536), 48_000, {
      firstFrame: 1_000_000,
    });
    expect(messages.map((m) => m.endFrame)).toEqual([1_001_536]);
  });

  it("reads an input with no channels as silence", () => {
    const messages = run(new Float32Array(2048), 48_000, { input: false });
    expect(messages.map((m) => [m.endFrame, m.pitch, m.loudness])).toEqual([
      [1536, null, -120],
      [2048, null, -120],
    ]);
  });

  it("finds every case file", () => {
    expect(cases.map((c) => c.name)).toEqual([
      "noise",
      "onset",
      "sawtooth",
      "sawtooth-vibrato",
      "silence",
      "sine",
      "sine-vibrato",
    ]);
  });
});

describe("a pitch node with its detector off", () => {
  /** A 440 Hz sine at amplitude 0.5: −9.03 dBFS RMS. */
  const sine = (frames: number) =>
    Float32Array.from(
      { length: frames },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48_000),
    );

  function feed(
    processor: InstanceType<ProcessorClass>,
    samples: Float32Array,
  ) {
    for (let at = 0; at < samples.length; at += 128) {
      processor.process([[samples.subarray(at, at + 128)]]);
      scope.currentFrame += 128;
    }
  }

  function offProcessor() {
    scope.sampleRate = 48_000;
    scope.currentFrame = 0;
    posted = [];
    return new Processor({ processorOptions: { wasm, detect: false } });
  }

  it("posts only levels, every 10 ms, with the detector's loudness", () => {
    const processor = offProcessor();
    feed(processor, sine(4096));
    expect(posted.map((m) => m.type)).toEqual(Array(5).fill("level"));
    expect(posted.map((m) => m.endFrame)).toEqual([
      2048, 2560, 3072, 3584, 4096,
    ]);
    // The same input through a detecting node: the same loudness of a
    // steady tone, though the meter's window is longer than the reading's.
    const levels = [...posted];
    const detecting = run(sine(4096), 48_000);
    for (const level of levels) {
      const reading = detecting.find((r) => r.endFrame === level.endFrame);
      expect(level.loudness).toBeCloseTo(reading?.loudness ?? NaN, 1);
    }
    expect(levels[0]?.loudness).toBeCloseTo(-9.03, 2);
  });

  it("gives digital silence the detector's floor", () => {
    const processor = offProcessor();
    feed(processor, new Float32Array(2048));
    expect(posted).toEqual([
      { type: "level", loudness: -120, zero: true, endFrame: 2048 },
    ]);
  });

  it("flags a window of exact zeros, and never one of quiet noise", () => {
    const processor = offProcessor();
    // Quiet noise below the detector's floor (about −130 dBFS) reads as
    // −120 but is not digital silence.
    const quiet = new Float32Array(2048).map((_, i) => (i % 2 ? 3e-7 : -3e-7));
    feed(processor, quiet);
    expect(posted.map((m) => [m.loudness, m.zero])).toEqual([[-120, false]]);
    // One non-zero sample keeps the window from being silence until 2048
    // zeros have followed it.
    posted = [];
    feed(processor, new Float32Array(2048 - 512));
    expect(posted.every((m) => !m.zero)).toBe(true);
    posted = [];
    feed(processor, new Float32Array(512));
    expect(posted.map((m) => m.zero)).toEqual([true]);
  });

  it("flags exact zeros on readings too, while the detector runs", () => {
    // The meter's 2048 frames decide, so not on the very first reading.
    run(new Float32Array(2048), 48_000);
    expect(posted.map((m) => m.zero)).toEqual([false, true]);
    const quiet = new Float32Array(2048).fill(1e-7);
    run(quiet, 48_000);
    expect(posted.map((m) => m.zero)).toEqual([false, false]);
  });

  it("makes readings once switched on, from a fresh window, and only levels again once off", () => {
    const processor = offProcessor();
    feed(processor, sine(2048));
    processor.port.onmessage?.({ data: { type: "detect", on: true } });
    posted = [];
    feed(processor, sine(2560));
    // A fresh detector: its first reading once 1536 new frames are in.
    expect(posted.map((m) => [m.type, m.endFrame])).toEqual([
      ["reading", 3584],
      ["reading", 4096],
      ["reading", 4608],
    ]);
    const [first] = posted;
    expect(first?.type === "reading" ? first.pitch : null).toBeCloseTo(69, 1);
    processor.port.onmessage?.({ data: { type: "detect", on: false } });
    posted = [];
    feed(processor, sine(512));
    expect(posted.map((m) => m.type)).toEqual(["level"]);
  });

  it("detects by default", () => {
    const messages = run(sine(1536), 48_000);
    expect(messages.map((m) => m.type)).toEqual(["reading"]);
  });
});

describe("a pitch node with a reading ring", () => {
  /** A 440 Hz sine that stops halfway: voiced, then unvoiced readings. */
  const input = Float32Array.from({ length: 48_000 }, (_, i) =>
    i < 24_000 ? 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48_000) : 0,
  );

  /** Feeds `input` to `processor`, switching its detector off and on again. */
  function play(processor: InstanceType<ProcessorClass>, take: () => void) {
    scope.sampleRate = 48_000;
    scope.currentFrame = 0;
    for (let at = 0; at < input.length; at += 128) {
      if (at === 12_800 || at === 30_720)
        processor.port.onmessage?.({
          data: { type: "detect", on: at !== 12_800 },
        });
      processor.process([[input.subarray(at, at + 128)]]);
      scope.currentFrame += 128;
      // The main thread drains every few blocks, as its timer would.
      if (at % 640 === 0) take();
    }
    take();
  }

  it("hands over exactly the messages a posting node posts, in the same order", () => {
    posted = [];
    play(new Processor({ processorOptions: { wasm } }), () => {});
    const viaPost = posted;
    expect(viaPost.filter((m) => m.type === "reading").length).toBeGreaterThan(
      40,
    );
    expect(viaPost.filter((m) => m.type === "level").length).toBeGreaterThan(
      10,
    );

    posted = [];
    const ring = createReadingRing();
    const reader = new RingReader(ring);
    const viaRing: PitchWorkletMessage[] = [];
    play(new Processor({ processorOptions: { wasm, ring } }), () => {
      reader.drain((message) => viaRing.push(message));
    });
    expect(viaRing).toStrictEqual(viaPost);
    // Drained in time, it never posts anything.
    expect(posted).toEqual([]);
    expect(wakes).toBe(0);
  });

  it("posts one wake once readings pile up unread, and another only after a drain", () => {
    posted = [];
    const ring = createReadingRing();
    scope.sampleRate = 48_000;
    scope.currentFrame = 0;
    const processor = new Processor({ processorOptions: { wasm, ring } });
    const feedReadings = (count: number) => {
      // 1536 frames for the first reading, then 512 per reading.
      for (let made = 0; made < count;) {
        processor.process([[input.subarray(0, 128)]]);
        scope.currentFrame += 128;
        if (
          scope.currentFrame >= 1536 &&
          (scope.currentFrame - 1536) % 512 === 0
        )
          made++;
      }
    };
    feedReadings(WAKE_AFTER - 1);
    expect(wakes).toBe(0);
    feedReadings(1);
    expect(wakes).toBe(1);
    feedReadings(WAKE_AFTER);
    expect(wakes).toBe(1);
    expect(new RingReader(ring).drain(() => {})).toBe(2 * WAKE_AFTER);
    feedReadings(WAKE_AFTER);
    expect(wakes).toBe(2);
    expect(posted).toEqual([]);
  });
});

describe.each(cases)("detector case $name", ({ name, file }) => {
  it.each(file.sampleRates)("meets its limits at %d Hz", (sampleRate) => {
    expect(file.blockLen).toBe(128);
    for (const localMic of [false, true]) {
      const errors: number[] = [];
      for (const signal of file.signals) {
        const generated = generate(file, signal, sampleRate);
        const readings = run(generated.samples, sampleRate, {
          blockLen: file.blockLen,
          localMic,
        });
        expect(
          readingFailures(file, signal, generated, readings),
          `${name} @ ${String(sampleRate)} Hz, localMic ${String(localMic)}, ${JSON.stringify(signal)}`,
        ).toEqual([]);
        expect(readings.every((r) => r.sampleRate === sampleRate)).toBe(true);
        if (signal.midi !== undefined)
          errors.push(
            ...pitchErrors(file, signal, generated, readings, sampleRate),
          );
      }
      const { medianCentsMax, p99CentsMax } = file.limits;
      if (medianCentsMax !== undefined && p99CentsMax !== undefined) {
        expect(errors.length).toBeGreaterThan(0);
        errors.sort((a, b) => a - b);
        expect(percentile(errors, 50)).toBeLessThan(medianCentsMax);
        expect(percentile(errors, 99)).toBeLessThanOrEqual(p99CentsMax);
      }
    }
  });
});

describe("the WASM build against the native build", () => {
  // The two builds run the same Rust, but the WASM build's `sin`, `cos`,
  // `log2` and `log10` come from Rust's own maths library, not the system's,
  // and can differ in the last bit: about 1e-14 at most. Anything beyond this
  // tolerance is a real difference.
  const TOLERANCE = 1e-9;

  it("has native readings for every case file at every rate and cadence", () => {
    const key = (name: string, rate: number, hop: number) =>
      `${name}@${String(rate)}/${String(hop)}ms`;
    expect(nativeRuns.map((r) => key(r.case, r.sampleRate, r.hopMs))).toEqual(
      cases.flatMap((c) =>
        c.file.sampleRates.flatMap((rate) =>
          HOPS_MS.map((hop) => key(c.name, rate, hop)),
        ),
      ),
    );
  });

  it.each(nativeRuns)(
    "makes the native readings of $case at $sampleRate Hz every $hopMs ms",
    (native) => {
      const found = cases.find((c) => c.name === native.case);
      if (!found) throw new Error(`no case file ${native.case}`);
      const signal = found.file.signals[native.signal];
      if (!signal) throw new Error(`no signal ${String(native.signal)}`);
      const generated = generate(found.file, signal, native.sampleRate);
      // The very same input: this generator made the native run's samples.
      expect(samplesDigest(generated.samples)).toBe(native.samplesDigest);

      const readings = run(generated.samples, native.sampleRate, {
        blockLen: found.file.blockLen,
        localMic: native.hopMs === 5,
      });
      expect(readings).toHaveLength(native.readings.length);
      readings.forEach((r, i) => {
        const [pitch, clarity, loudness, endFrame, windowLen] =
          native.readings[i] ?? [];
        const at = `reading ${String(i)}`;
        expect(r.endFrame, at).toBe(endFrame);
        expect(r.windowLen, at).toBe(windowLen);
        if (pitch === null || pitch === undefined)
          expect(r.pitch, at).toBeNull();
        else
          expect(Math.abs((r.pitch ?? NaN) - pitch), at).toBeLessThan(
            TOLERANCE,
          );
        expect(Math.abs(r.clarity - (clarity ?? NaN)), at).toBeLessThan(
          TOLERANCE,
        );
        expect(Math.abs(r.loudness - (loudness ?? NaN)), at).toBeLessThan(
          TOLERANCE,
        );
      });
    },
  );
});
