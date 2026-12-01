import { describe, expect, it } from "vitest";

import type { PitchWorkletMessage, PitchWorkletReading } from "./pitchMessages";
import {
  RING_CAPACITY,
  RingReader,
  RingWriter,
  WAKE_AFTER,
  canShareMemory,
  createReadingRing,
} from "./readingRing";

const reading = (
  endFrame: number,
  pitch: number | null = 60.25,
  windowLen = 1024,
) =>
  ({
    type: "reading",
    pitch,
    clarity: 0.93,
    loudness: -23.5,
    zero: false,
    endFrame,
    windowLen,
    sampleRate: 48_000,
  }) satisfies PitchWorkletReading;

const level = (endFrame: number, zero = false): PitchWorkletMessage => ({
  type: "level",
  loudness: zero ? -120 : -41.125,
  zero,
  endFrame,
});

/** Drains `reader`, returning what it handed over. */
function drained(reader: RingReader, clock = () => 0) {
  const out: { message: PitchWorkletMessage; handledMs: number }[] = [];
  reader.drain((message, handledMs) => out.push({ message, handledMs }), clock);
  return out;
}

describe("a reading ring", () => {
  it("hands over every message, readings and levels, exactly and in order", () => {
    const ring = createReadingRing();
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    const messages: PitchWorkletMessage[] = [
      level(2048),
      level(2560, true),
      reading(3072),
      reading(3584, null, 1536),
      // Values a Float32 field would round: the ring keeps full doubles.
      { ...reading(4096), pitch: 69.123456789012, clarity: 1 / 3 },
      { ...reading(4608), zero: true, loudness: -120 },
      level(5120),
    ];
    for (const message of messages) writer.write(message);
    expect(drained(reader).map((d) => d.message)).toStrictEqual(messages);
  });

  it("hands over only what came since the last drain", () => {
    const ring = createReadingRing();
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    expect(reader.pending()).toBe(false);
    writer.write(reading(2048));
    expect(reader.pending()).toBe(true);
    expect(drained(reader)).toHaveLength(1);
    expect(reader.pending()).toBe(false);
    expect(drained(reader)).toEqual([]);
    writer.write(reading(2560));
    writer.write(reading(3072));
    expect(drained(reader).map((d) => d.message.endFrame)).toEqual([
      2560, 3072,
    ]);
  });

  it("stamps a batch with one handled time, read after it found the batch, and reads no clock when empty", () => {
    const ring = createReadingRing();
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    let reads = 0;
    const clock = () => {
      reads++;
      return 1000 + reads;
    };
    drained(reader, clock);
    expect(reads).toBe(0);
    writer.write(reading(2048));
    writer.write(reading(2560));
    expect(drained(reader, clock).map((d) => d.handledMs)).toEqual([
      1001, 1001,
    ]);
  });

  it("keeps a message written during a drain for the next one", () => {
    const ring = createReadingRing();
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    writer.write(reading(2048));
    const first = drained(reader, () => {
      // The audio thread writes between the count's load and the clock.
      writer.write(reading(2560));
      return 5;
    });
    expect(first.map((d) => d.message.endFrame)).toEqual([2048]);
    expect(drained(reader).map((d) => d.message.endFrame)).toEqual([2560]);
  });

  it("loses the oldest records of a reader that fell a whole ring behind, never a torn one", () => {
    const ring = createReadingRing(8);
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    for (let i = 0; i < 20; i++) writer.write(reading(i));
    const out = drained(reader).map((d) => d.message.endFrame);
    // The newest capacity − 1: the slot after them may be mid-write.
    expect(out).toEqual([13, 14, 15, 16, 17, 18, 19]);
    expect(reader.lost).toBe(13);
    writer.write(reading(20));
    expect(drained(reader).map((d) => d.message.endFrame)).toEqual([20]);
  });

  it("skips what the writer laps while a drain reads, and keeps order", () => {
    const ring = createReadingRing(8);
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    for (let i = 0; i < 4; i++) writer.write(reading(i));
    const seen: number[] = [];
    reader.drain(
      (message) => {
        seen.push(message.endFrame);
        // A stalled main thread: the audio thread writes a whole ring.
        if (message.endFrame === 1)
          for (let i = 100; i < 110; i++) writer.write(reading(i));
      },
      () => 0,
    );
    expect(seen).toEqual([0, 1]);
    // Records 2 and 3, and the new ones that went into slots after them.
    expect(reader.lost).toBe(5);
    const next = drained(reader).map((d) => d.message.endFrame);
    expect(next).toEqual([103, 104, 105, 106, 107, 108, 109]);
    expect([...seen, ...next]).toEqual(
      [...seen, ...next].sort((a, b) => a - b),
    );
  });

  it("counts on past 2³¹ records", () => {
    const ring = createReadingRing(8);
    // As if 2³¹ − 3 records had been written and taken.
    const header = new Int32Array(ring, 0, 2);
    header[0] = 0x7ffffffd;
    header[1] = 0x7ffffffd;
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    for (let i = 0; i < 6; i++) writer.write(reading(i));
    expect(drained(reader).map((d) => d.message.endFrame)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect(reader.lost).toBe(0);
    expect(header[0]).toBeLessThan(0);
  });

  it("asks for one wake once WAKE_AFTER records wait, and again only after a drain", () => {
    const ring = createReadingRing();
    const writer = new RingWriter(ring);
    const reader = new RingReader(ring);
    const wakes = (count: number) => {
      let asked = 0;
      for (let i = 0; i < count; i++) if (writer.write(reading(i))) asked++;
      return asked;
    };
    expect(wakes(WAKE_AFTER - 1)).toBe(0);
    expect(wakes(1)).toBe(1);
    expect(wakes(3 * WAKE_AFTER)).toBe(0);
    drained(reader);
    expect(wakes(WAKE_AFTER - 1)).toBe(0);
    expect(wakes(1)).toBe(1);
  });

  it("is a power of two big, and knows a buffer that is not a ring", () => {
    expect(RING_CAPACITY & (RING_CAPACITY - 1)).toBe(0);
    expect(() => createReadingRing(1000)).toThrow(RangeError);
    expect(() => new RingReader(new SharedArrayBuffer(64))).toThrow(
      "not a reading ring",
    );
  });
});

describe("canShareMemory", () => {
  it("only on a cross-origin-isolated page", () => {
    const isolated = Object.getOwnPropertyDescriptor(
      globalThis,
      "crossOriginIsolated",
    );
    try {
      Object.defineProperty(globalThis, "crossOriginIsolated", {
        value: false,
        configurable: true,
      });
      expect(canShareMemory()).toBe(false);
      Object.defineProperty(globalThis, "crossOriginIsolated", {
        value: true,
        configurable: true,
      });
      expect(canShareMemory()).toBe(true);
    } finally {
      if (isolated)
        Object.defineProperty(globalThis, "crossOriginIsolated", isolated);
      else
        delete (globalThis as { crossOriginIsolated?: boolean })
          .crossOriginIsolated;
    }
  });
});
