// The reading ring: a pitch node's readings and levels in a
// `SharedArrayBuffer` the worklet writes and the main thread drains, instead
// of a `postMessage` per reading (a busy main thread queues those behind
// React, the WebSocket and painting). Only a cross-origin-isolated page has
// `SharedArrayBuffer` (the Stage, `docs/cross-origin-isolation.md`); every
// other page keeps `postMessage` (`pitchWorklet.ts`), and both paths hand the
// main thread the very same messages in the very same order.
//
// One writer (the audio thread) and one reader (the main thread). Each field
// is a typed array of `capacity` slots; a record's slot is its sequence
// number modulo `capacity`. The writer fills a slot, then publishes the new
// count with `Atomics.store`; the reader `Atomics.load`s the count and reads
// every slot up to it, so it never sees a half-written record. A reader that
// fell more than `capacity` behind loses the oldest records (counted in
// `lost`), never reads a torn one. The layout knows nothing of the detector's
// window or hop: a record is whatever one message carries.
//
// The reader drains on its own schedule (each sing-screen frame and a fast
// timer). As a backstop for a page whose timers are throttled (a hidden
// tab), the writer posts one `wake` message once `WAKE_AFTER` records wait
// unread, and no other until the reader has drained again.
//
// This file is bundled into the worklet too: it imports nothing.

import type {
  PitchWorkletLevel,
  PitchWorkletMessage,
  PitchWorkletReading,
} from "./pitchMessages";

/**
 * Records a ring holds: about 10 s of readings at a Phone's 10 ms hop, 5 s at
 * a Local mic's 5 ms. A power of two.
 */
export const RING_CAPACITY = 1024;

/**
 * Unread records after which the writer posts a `wake` message: about
 * 0.16 s at a Local mic's 5 ms hop. A drained page never gets near it.
 */
export const WAKE_AFTER = 32;

// The header, an `Int32Array` of `HEADER_SLOTS`.
/** Records written so far (wraps at 2³²; differences are taken modulo 2³²). */
const WRITTEN = 0;
/** Records the reader has taken so far, as the reader last published it. */
const TAKEN = 1;
/** 1 while a `wake` is posted and the reader has not drained since. */
const WAKE_POSTED = 2;
/** The ring's capacity, so a reader can check it was given a ring. */
const CAPACITY = 3;
const HEADER_SLOTS = 4;
const HEADER_BYTES = HEADER_SLOTS * Int32Array.BYTES_PER_ELEMENT;

const KIND_LEVEL = 0;
const KIND_READING = 1;

/** The ring's field arrays, all views on one buffer. */
interface Fields {
  header: Int32Array;
  capacity: number;
  pitch: Float64Array;
  clarity: Float64Array;
  loudness: Float64Array;
  endFrame: Float64Array;
  windowLen: Float64Array;
  sampleRate: Float64Array;
  /** `KIND_LEVEL` or `KIND_READING`. */
  kind: Uint8Array;
  /** 1 when the window was exact digital silence. */
  zero: Uint8Array;
}

/** Bytes of a ring of `capacity` records. */
function ringBytes(capacity: number): number {
  // Six Float64 fields, then two byte fields: every view stays aligned.
  return HEADER_BYTES + capacity * (6 * 8 + 2);
}

function fields(buffer: SharedArrayBuffer): Fields {
  const header = new Int32Array(buffer, 0, HEADER_SLOTS);
  const capacity = header[CAPACITY] ?? 0;
  if (
    capacity <= 0 ||
    (capacity & (capacity - 1)) !== 0 ||
    buffer.byteLength !== ringBytes(capacity)
  )
    throw new Error("not a reading ring");
  let at = HEADER_BYTES;
  const f64 = () => {
    const view = new Float64Array(buffer, at, capacity);
    at += capacity * 8;
    return view;
  };
  const u8 = () => {
    const view = new Uint8Array(buffer, at, capacity);
    at += capacity;
    return view;
  };
  return {
    header,
    capacity,
    pitch: f64(),
    clarity: f64(),
    loudness: f64(),
    endFrame: f64(),
    windowLen: f64(),
    sampleRate: f64(),
    kind: u8(),
    zero: u8(),
  };
}

/** Whether this page may share memory with its worklets. */
export function canShareMemory(): boolean {
  // `crossOriginIsolated` is missing outside a window (tests in node).
  const isolated = (globalThis as { crossOriginIsolated?: boolean })
    .crossOriginIsolated;
  return isolated === true && typeof SharedArrayBuffer === "function";
}

/** A new, empty ring of `capacity` records (a power of two). */
export function createReadingRing(
  capacity: number = RING_CAPACITY,
): SharedArrayBuffer {
  if (!Number.isInteger(capacity) || capacity <= 0 || capacity & (capacity - 1))
    throw new RangeError("a ring's capacity is a power of two");
  const buffer = new SharedArrayBuffer(ringBytes(capacity));
  new Int32Array(buffer, 0, HEADER_SLOTS)[CAPACITY] = capacity;
  return buffer;
}

/** The worklet's side: writes each message as it is made. */
export class RingWriter {
  private readonly f: Fields;
  private written = 0;

  constructor(buffer: SharedArrayBuffer) {
    this.f = fields(buffer);
    this.written = Atomics.load(this.f.header, WRITTEN);
  }

  /**
   * Writes one message and publishes it. Returns `true` when the reader
   * should be woken (`WAKE_AFTER` records wait and no wake is pending): the
   * caller then posts a `wake` message.
   */
  write(message: PitchWorkletMessage): boolean {
    const f = this.f;
    const slot = this.written & (f.capacity - 1);
    if (message.type === "reading") {
      f.kind[slot] = KIND_READING;
      f.pitch[slot] = message.pitch ?? NaN;
      f.clarity[slot] = message.clarity;
      f.windowLen[slot] = message.windowLen;
      f.sampleRate[slot] = message.sampleRate;
    } else {
      f.kind[slot] = KIND_LEVEL;
    }
    f.loudness[slot] = message.loudness;
    f.zero[slot] = message.zero ? 1 : 0;
    f.endFrame[slot] = message.endFrame;
    this.written = (this.written + 1) | 0;
    Atomics.store(f.header, WRITTEN, this.written);
    const waiting = (this.written - Atomics.load(f.header, TAKEN)) | 0;
    return (
      waiting >= WAKE_AFTER &&
      Atomics.compareExchange(f.header, WAKE_POSTED, 0, 1) === 0
    );
  }
}

/** The main thread's side: drains every message written since the last drain. */
export class RingReader {
  private readonly f: Fields;
  private taken: number;
  /** Records the writer overwrote before they were drained. */
  lost = 0;

  constructor(buffer: SharedArrayBuffer) {
    this.f = fields(buffer);
    this.taken = Atomics.load(this.f.header, TAKEN);
  }

  /** Whether a drain now would hand over anything. */
  pending(): boolean {
    return Atomics.load(this.f.header, WRITTEN) !== this.taken;
  }

  /**
   * Hands every unread message to `take`, oldest first, with the time the
   * drain found it (`clock()` read once, just after the count was loaded, so
   * it is never earlier than any of them was written). Returns how many.
   * `take` may not drain this ring again.
   */
  drain(
    take: (message: PitchWorkletMessage, handledMs: number) => void,
    clock: () => number = () => performance.now(),
  ): number {
    const f = this.f;
    const mask = f.capacity - 1;
    let written = Atomics.load(f.header, WRITTEN);
    let from = this.taken;
    if (written === from) return 0;
    const handledMs = clock();
    let count = 0;
    try {
      while (from !== written) {
        const message = this.read(from & mask);
        // Once `capacity` records were published after it, the writer is
        // (or was) writing the next one into this record's slot: it may be
        // torn, so it and anything older is lost.
        const now = Atomics.load(f.header, WRITTEN);
        const behind = (now - from) | 0;
        if (behind >= f.capacity) {
          const skip = behind - f.capacity + 1;
          this.lost += skip;
          from = (from + skip) | 0;
          // Anything written after `handledMs` waits for the next drain.
          if (((written - from) | 0) < 0) written = from;
          continue;
        }
        from = (from + 1) | 0;
        count++;
        take(message, handledMs);
      }
    } finally {
      // A `take` that throws loses only its own message.
      this.taken = from;
      Atomics.store(f.header, TAKEN, from);
      Atomics.store(f.header, WAKE_POSTED, 0);
    }
    return count;
  }

  private read(slot: number): PitchWorkletMessage {
    const f = this.f;
    const loudness = f.loudness[slot] ?? NaN;
    const zero = f.zero[slot] === 1;
    const endFrame = f.endFrame[slot] ?? NaN;
    if (f.kind[slot] === KIND_LEVEL) {
      const level: PitchWorkletLevel = {
        type: "level",
        loudness,
        zero,
        endFrame,
      };
      return level;
    }
    const pitch = f.pitch[slot] ?? NaN;
    const reading: PitchWorkletReading = {
      type: "reading",
      pitch: Number.isNaN(pitch) ? null : pitch,
      clarity: f.clarity[slot] ?? NaN,
      loudness,
      zero,
      endFrame,
      windowLen: f.windowLen[slot] ?? NaN,
      sampleRate: f.sampleRate[slot] ?? NaN,
    };
    return reading;
  }
}
