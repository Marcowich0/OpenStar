import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PitchWorkletReading } from "./pitchMessages";
import { RingWriter } from "./readingRing";

interface FakeNode {
  context: unknown;
  name: string;
  options: AudioWorkletNodeOptions;
  port: {
    onmessage: ((event: MessageEvent) => void) | null;
    postMessage: (message: unknown) => void;
  };
  sent: unknown[];
}

let nodes: FakeNode[];
let fetches: string[];

beforeEach(() => {
  vi.resetModules();
  nodes = [];
  fetches = [];
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      readonly sent: unknown[] = [];
      readonly port: FakeNode["port"] = {
        onmessage: null,
        postMessage: (message) => this.sent.push(message),
      };
      constructor(
        readonly context: unknown,
        readonly name: string,
        readonly options: AudioWorkletNodeOptions,
      ) {
        nodes.push(this);
      }
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(new Uint8Array([0, 97, 115, 109])));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeContext() {
  const addModule = vi.fn<(url: string) => Promise<void>>(() =>
    Promise.resolve(),
  );
  return {
    context: { audioWorklet: { addModule } } as unknown as BaseAudioContext,
    addModule,
  };
}

describe("createPitchNode", () => {
  it("adds the one shared worklet file to each context once and fetches the detector once per page", async () => {
    const { createPitchNode } = await import("./pitchWorklet");
    const a = fakeContext();
    const b = fakeContext();
    await Promise.all([
      createPitchNode(a.context, () => {}),
      createPitchNode(a.context, () => {}),
      createPitchNode(b.context, () => {}),
    ]);

    expect(a.addModule).toHaveBeenCalledTimes(1);
    expect(b.addModule).toHaveBeenCalledTimes(1);
    expect(a.addModule.mock.calls[0]?.[0]).toMatch(/pitchProcessor/);
    expect(b.addModule.mock.calls[0]?.[0]).toBe(a.addModule.mock.calls[0]?.[0]);
    expect(fetches).toHaveLength(1);
    expect(fetches[0]).toMatch(/openstar_detector.*\.wasm/);
    // Same origin: a path, never a host.
    expect(fetches[0]).not.toMatch(/^[a-z]+:\/\//);
  });

  it("makes a mono node with no outputs that carries the detector's bytes", async () => {
    const { createPitchNode } = await import("./pitchWorklet");
    const { context } = fakeContext();
    await createPitchNode(context, () => {});

    expect(nodes[0]?.name).toBe("openstar-pitch");
    expect(nodes[0]?.options).toMatchObject({
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    const wasm = (nodes[0]?.options.processorOptions as { wasm: ArrayBuffer })
      .wasm;
    expect([...new Uint8Array(wasm)]).toEqual([0, 97, 115, 109]);
  });

  it("reads a Phone's cadence unless told it reads a Local mic", async () => {
    const { createPitchNode } = await import("./pitchWorklet");
    const { context } = fakeContext();
    await createPitchNode(context, () => {});
    await createPitchNode(context, () => {}, { localMic: true });
    expect(nodes[0]?.options.processorOptions).toMatchObject({
      localMic: false,
    });
    expect(nodes[1]?.options.processorOptions).toMatchObject({
      localMic: true,
    });
  });

  it("hands every reading the worklet posts to the listener", async () => {
    const { createPitchNode } = await import("./pitchWorklet");
    const { context } = fakeContext();
    const heard: PitchWorkletReading[] = [];
    await createPitchNode(context, (reading) => heard.push(reading));
    const reading: PitchWorkletReading = {
      type: "reading",
      pitch: null,
      clarity: 0.1,
      loudness: -120,
      zero: true,
      endFrame: 2048,
      windowLen: 1024,
      sampleRate: 48_000,
    };
    nodes[0]?.port.onmessage?.(new MessageEvent("message", { data: reading }));
    expect(heard).toEqual([reading]);
  });

  it("can start with the detector off, handing its levels to `onLevel` and no readings", async () => {
    const { createPitchNode } = await import("./pitchWorklet");
    const { context } = fakeContext();
    const readings: unknown[] = [];
    const levels: number[] = [];
    await createPitchNode(context, (r) => readings.push(r), {
      detect: false,
      onLevel: (level) => levels.push(level.loudness),
    });
    expect(nodes[0]?.options.processorOptions).toMatchObject({
      detect: false,
    });
    nodes[0]?.port.onmessage?.(
      new MessageEvent("message", {
        data: { type: "level", loudness: -40, endFrame: 2048 },
      }),
    );
    expect(levels).toEqual([-40]);
    expect(readings).toEqual([]);
  });

  it("switches a node's detector on and off", async () => {
    const { createPitchNode, setDetecting } = await import("./pitchWorklet");
    const { context } = fakeContext();
    const node = await createPitchNode(context, () => {}, { detect: false });
    setDetecting(node, true);
    setDetecting(node, false);
    expect(nodes[0]?.sent).toEqual([
      { type: "detect", on: true },
      { type: "detect", on: false },
    ]);
  });

  it("fetches the detector again after a failed fetch", async () => {
    const { createPitchNode } = await import("./pitchWorklet");
    const { context } = fakeContext();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(createPitchNode(context, () => {})).rejects.toThrow();
    await createPitchNode(context, () => {});
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });
});

describe("a node that shares its readings", () => {
  const reading = (endFrame: number): PitchWorkletReading => ({
    type: "reading",
    pitch: 64.5,
    clarity: 0.9,
    loudness: -20,
    zero: false,
    endFrame,
    windowLen: 1024,
    sampleRate: 48_000,
  });

  function isolated(value: boolean) {
    vi.stubGlobal("crossOriginIsolated", value);
  }

  it("gets a reading ring on a cross-origin-isolated page, and hands what it holds over at each drain with the drain's time", async () => {
    isolated(true);
    const { createPitchNode, drainPitchNode, sharesReadings } =
      await import("./pitchWorklet");
    const { context } = fakeContext();
    const heard: [number, number][] = [];
    const levels: number[] = [];
    let clock = 100;
    const node = await createPitchNode(
      context,
      (r, handledMs) => heard.push([r.endFrame, handledMs]),
      {
        share: true,
        now: () => clock,
        onLevel: (level) => levels.push(level.endFrame),
      },
    );
    expect(sharesReadings(node)).toBe(true);
    const { ring } = nodes[0]?.options.processorOptions as {
      ring: SharedArrayBuffer;
    };
    expect(ring).toBeInstanceOf(SharedArrayBuffer);
    // The worklet's side, as `pitchProcessor.ts` writes it.
    const writer = new RingWriter(ring);
    writer.write(reading(2048));
    writer.write({ type: "level", loudness: -50, zero: false, endFrame: 2560 });
    writer.write(reading(3072));
    expect(heard).toEqual([]);
    clock = 120;
    expect(drainPitchNode(node)).toBe(3);
    expect(heard).toEqual([
      [2048, 120],
      [3072, 120],
    ]);
    expect(levels).toEqual([2560]);
    expect(drainPitchNode(node)).toBe(0);
  });

  it("drains when the worklet posts a wake, and takes no reading from a post", async () => {
    isolated(true);
    const { createPitchNode } = await import("./pitchWorklet");
    const { context } = fakeContext();
    const heard: number[] = [];
    await createPitchNode(context, (r) => heard.push(r.endFrame), {
      share: true,
    });
    const { ring } = nodes[0]?.options.processorOptions as {
      ring: SharedArrayBuffer;
    };
    new RingWriter(ring).write(reading(2048));
    nodes[0]?.port.onmessage?.(
      new MessageEvent("message", { data: reading(9999) }),
    );
    expect(heard).toEqual([]);
    nodes[0]?.port.onmessage?.(
      new MessageEvent("message", { data: { type: "wake" } }),
    );
    expect(heard).toEqual([2048]);
  });

  it("posts its readings on a page that is not cross-origin isolated, and when not asked to share", async () => {
    const { createPitchNode, drainPitchNode, sharesReadings } =
      await import("./pitchWorklet");
    const { context } = fakeContext();
    isolated(false);
    const a = await createPitchNode(context, () => {}, { share: true });
    isolated(true);
    const b = await createPitchNode(context, () => {});
    for (const [i, node] of [a, b].entries()) {
      expect(sharesReadings(node)).toBe(false);
      expect(drainPitchNode(node)).toBe(0);
      expect(nodes[i]?.options.processorOptions).not.toHaveProperty("ring");
    }
    const heard: [number, number][] = [];
    await createPitchNode(context, (r, at) => heard.push([r.endFrame, at]), {
      now: () => 42,
    });
    nodes[2]?.port.onmessage?.(
      new MessageEvent("message", { data: reading(2048) }),
    );
    expect(heard).toEqual([[2048, 42]]);
  });
});
