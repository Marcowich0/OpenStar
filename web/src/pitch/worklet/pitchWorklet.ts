// The main thread's side of the pitch-detection worklet: the one place any
// route (the Phone at `/`, the Stage at `/stage`) makes a pitch node, so every
// route loads the same built worklet file and the same WASM file, both build
// assets served by OpenStar itself (never a CDN).
//
// A node takes one mono input and hands over a `PitchWorkletReading` for
// every Pitch reading, with the time the main thread handled it. Mapping
// `endFrame` onto the page's clock (the lower envelope of handled time −
// frame time, v1 spec #50) is the caller's job, with a sender session from
// `../clock/senderSession` (the same WASM file).
//
// A node asked to `share` on a page that can (cross-origin isolated: the
// Stage) hands its messages over through a reading ring (`readingRing.ts`)
// instead of a `postMessage` each, which a busy main thread would queue:
// `drainPitchNode` takes what waits, and the caller drains at the start of
// every frame and on a fast timer. Its handled time is when the drain found
// the message, never before it was written, so the lower envelope maps it as
// it maps a posted one. Anywhere else, and on every Phone, messages are
// posted as before; both paths hand over the same messages in the same order.

import processorUrl from "./pitchProcessor.ts?worker&url";
import wasmUrl from "../../../wasm/openstar_detector.wasm?url";
import {
  PITCH_PROCESSOR_NAME,
  type PitchNodeCommand,
  type PitchNodeMessage,
  type PitchProcessorOptions,
  type PitchWorkletLevel,
  type PitchWorkletMessage,
  type PitchWorkletReading,
} from "./pitchMessages";
import { canShareMemory, createReadingRing, RingReader } from "./readingRing";

export type { PitchWorkletLevel, PitchWorkletReading } from "./pitchMessages";

export interface PitchNodeOptions {
  /** Whether the detector runs from the start (default `true`). */
  detect?: boolean;
  /**
   * Whether the node reads a Local mic (a reading every 5 ms) rather than a
   * Phone (every 10 ms, the default): ADR 0011.
   */
  localMic?: boolean;
  /** Gets the loudness the node hands over while its detector is off. */
  onLevel?: (level: PitchWorkletLevel) => void;
  /**
   * Hand messages over through a reading ring when the page can share
   * memory (`canShareMemory`); the caller then drains it with
   * `drainPitchNode`. Default `false`: every message is posted.
   */
  share?: boolean;
  /** The page clock handled times are read on (`performance.now()`). */
  now?: () => number;
}

/** Each sharing node's drain. */
const drains = new WeakMap<AudioWorkletNode, () => number>();

let detectorBytes: Promise<ArrayBuffer> | null = null;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * The detector module's bytes, fetched once per page (again after a failure).
 * The capture clock (`../clock/senderSession`) compiles the same bytes.
 */
export function detectorWasm(): Promise<ArrayBuffer> {
  detectorBytes ??= fetch(wasmUrl)
    .then((response) => {
      if (!response.ok)
        throw new Error(
          `the pitch detector did not load (${String(response.status)})`,
        );
      return response.arrayBuffer();
    })
    .catch((error: unknown) => {
      detectorBytes = null;
      throw error;
    });
  return detectorBytes;
}

/** Adds the worklet module to `context`, once per context. */
function addWorklet(context: BaseAudioContext): Promise<void> {
  let loaded = loadedContexts.get(context);
  if (!loaded) {
    loaded = context.audioWorklet
      .addModule(processorUrl)
      .catch((error: unknown) => {
        loadedContexts.delete(context);
        throw error;
      });
    loadedContexts.set(context, loaded);
  }
  return loaded;
}

/**
 * A pitch node on `context`: connect one mono source to it (a channel of a
 * `ChannelSplitter`, say); `onReading` gets every reading, voiced or not,
 * with the time it was handled on the page clock. With `detect: false` it
 * starts metering only (`onLevel`) until `setDetecting` switches its
 * detector on. With `share` (and a page that can) its messages wait in a
 * reading ring until `drainPitchNode`. Disconnect it and close its port to
 * stop.
 */
export async function createPitchNode(
  context: BaseAudioContext,
  onReading: (reading: PitchWorkletReading, handledMs: number) => void,
  {
    detect = true,
    localMic = false,
    onLevel,
    share = false,
    now = () => performance.now(),
  }: PitchNodeOptions = {},
): Promise<AudioWorkletNode> {
  const [wasm] = await Promise.all([detectorWasm(), addWorklet(context)]);
  const ring = share && canShareMemory() ? createReadingRing() : undefined;
  const processorOptions: PitchProcessorOptions = {
    wasm,
    detect,
    localMic,
    ...(ring ? { ring } : {}),
  };
  const node = new AudioWorkletNode(context, PITCH_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 1,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
    processorOptions,
  });
  const hand = (message: PitchWorkletMessage, handledMs: number) => {
    if (message.type === "reading") onReading(message, handledMs);
    else onLevel?.(message);
  };
  if (ring) {
    const reader = new RingReader(ring);
    const drain = () => reader.drain(hand, now);
    drains.set(node, drain);
    node.port.onmessage = (event: MessageEvent<PitchNodeMessage>) => {
      // The only message a sharing node posts: readings pile up unread.
      if (event.data.type === "wake") drain();
    };
  } else {
    node.port.onmessage = (event: MessageEvent<PitchNodeMessage>) => {
      const message = event.data;
      if (message.type !== "wake") hand(message, now());
    };
  }
  return node;
}

/** Whether `node` hands its messages over through a reading ring. */
export function sharesReadings(node: AudioWorkletNode): boolean {
  return drains.has(node);
}

/**
 * Hands over, now, every message a sharing node's ring holds, and returns
 * how many; 0 for a node that posts its messages.
 */
export function drainPitchNode(node: AudioWorkletNode): number {
  return drains.get(node)?.() ?? 0;
}

/**
 * Runs a pitch node's detector or stops it; its level keeps coming either
 * way. One switched on starts afresh, with an empty window.
 */
export function setDetecting(node: AudioWorkletNode, on: boolean): void {
  const command: PitchNodeCommand = { type: "detect", on };
  node.port.postMessage(command);
}
