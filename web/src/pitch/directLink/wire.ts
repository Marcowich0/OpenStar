// What a Direct link's data channel carries (ADR 0010): binary messages, each
// one `ArrayBuffer`, little-endian. The format is this frontend's own (the
// Phone and the Stage page come from the same server build), so it is not a
// protocol type; the channel's label names its version, and a Stage refuses
// a channel of any other.
//
//   readings  Phone → Stage   u8 1, f64 barrier, then 1 to 3 readings of
//                             f64 captureMs, f64 pitch, f64 clarity,
//                             f64 loudness (oldest first; 9 + 32·n bytes)
//   ping      Phone → Stage   u8 2, f64 t0                         (9 bytes)
//   pong      Stage → Phone   u8 3, f64 t0, f64 ts, f64 epoch      (25 bytes)
//   ack       Stage → Phone   u8 4, f64 newest                     (9 bytes)
//
// A readings message's last reading is the new one; the ones before it are
// the Phone's previous readings again, so one lost message loses nothing
// (the channel never retransmits). `pitch` is NaN for an unvoiced reading.
// `barrier` is NaN, or the capture time of the last reading the Phone sent
// over the WebSocket: the Stage holds the message until it has that one
// (`readingGate.ts`). A ping and its pong are `clockPing` and `clockPong`
// (`senderSession.ts`). An ack is the newest capture time the Stage has
// accepted from this Phone by either path, and tells the Phone the link is
// alive. Every value is a float64, so a reading arrives exactly as it would
// over the WebSocket.

import type { PitchReading } from "../../generated/PitchReading";
import type { ClockPongFields } from "../clock/senderSession";

/** The data channel's label: a Stage refuses any other. */
export const CHANNEL_LABEL = "openstar-readings-1";

/** How many earlier readings each readings message carries again. */
export const REPEATED_READINGS = 2;

const READINGS = 1;
const PING = 2;
const PONG = 3;
const ACK = 4;
const READING_BYTES = 32;
const HEADER_BYTES = 9;

/** What a Phone sends over its Direct link. */
export type PhoneWireMessage =
  | {
      kind: "readings";
      /** Oldest first; the last is the new one. */
      readings: PitchReading[];
      barrier: number | null;
    }
  | { kind: "ping"; t0: number };

/** What the Stage sends back over a Direct link. */
export type StageWireMessage =
  ({ kind: "pong" } & ClockPongFields) | { kind: "ack"; newest: number };

const noneAsNaN = (value: number | null) => value ?? Number.NaN;
const nanAsNone = (value: number) => (Number.isNaN(value) ? null : value);

export function encodeReadings(
  readings: readonly PitchReading[],
  barrier: number | null,
): ArrayBuffer {
  const buffer = new ArrayBuffer(
    HEADER_BYTES + READING_BYTES * readings.length,
  );
  const view = new DataView(buffer);
  view.setUint8(0, READINGS);
  view.setFloat64(1, noneAsNaN(barrier), true);
  readings.forEach((reading, i) => {
    const at = HEADER_BYTES + READING_BYTES * i;
    view.setFloat64(at, reading.captureMs, true);
    view.setFloat64(at + 8, noneAsNaN(reading.pitch), true);
    view.setFloat64(at + 16, reading.clarity, true);
    view.setFloat64(at + 24, reading.loudness, true);
  });
  return buffer;
}

export function encodePing(t0: number): ArrayBuffer {
  return single(PING, t0);
}

export function encodePong({ t0, ts, epoch }: ClockPongFields): ArrayBuffer {
  const buffer = new ArrayBuffer(25);
  const view = new DataView(buffer);
  view.setUint8(0, PONG);
  view.setFloat64(1, t0, true);
  view.setFloat64(9, ts, true);
  view.setFloat64(17, epoch, true);
  return buffer;
}

export function encodeAck(newest: number): ArrayBuffer {
  return single(ACK, newest);
}

function single(kind: number, value: number): ArrayBuffer {
  const buffer = new ArrayBuffer(HEADER_BYTES);
  const view = new DataView(buffer);
  view.setUint8(0, kind);
  view.setFloat64(1, value, true);
  return buffer;
}

/** A Phone's message, or `null` when it is not one. */
export function decodePhoneMessage(data: unknown): PhoneWireMessage | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < HEADER_BYTES)
    return null;
  const view = new DataView(data);
  const kind = view.getUint8(0);
  if (kind === PING && data.byteLength === HEADER_BYTES)
    return { kind: "ping", t0: view.getFloat64(1, true) };
  if (kind !== READINGS) return null;
  const count = (data.byteLength - HEADER_BYTES) / READING_BYTES;
  if (!Number.isInteger(count) || count < 1 || count > REPEATED_READINGS + 1)
    return null;
  const readings: PitchReading[] = [];
  for (let i = 0; i < count; i++) {
    const at = HEADER_BYTES + READING_BYTES * i;
    const reading: PitchReading = {
      captureMs: view.getFloat64(at, true),
      pitch: nanAsNone(view.getFloat64(at + 8, true)),
      clarity: view.getFloat64(at + 16, true),
      loudness: view.getFloat64(at + 24, true),
    };
    // What JSON could not carry over the WebSocket is refused here too.
    if (
      !Number.isFinite(reading.captureMs) ||
      !Number.isFinite(reading.clarity) ||
      !Number.isFinite(reading.loudness) ||
      (reading.pitch !== null && !Number.isFinite(reading.pitch))
    )
      return null;
    readings.push(reading);
  }
  return {
    kind: "readings",
    readings,
    barrier: nanAsNone(view.getFloat64(1, true)),
  };
}

/** The Stage's message, or `null` when it is not one. */
export function decodeStageMessage(data: unknown): StageWireMessage | null {
  if (!(data instanceof ArrayBuffer)) return null;
  const view = new DataView(data);
  if (data.byteLength === 25 && view.getUint8(0) === PONG)
    return {
      kind: "pong",
      t0: view.getFloat64(1, true),
      ts: view.getFloat64(9, true),
      epoch: view.getFloat64(17, true),
    };
  if (data.byteLength === HEADER_BYTES && view.getUint8(0) === ACK)
    return { kind: "ack", newest: view.getFloat64(1, true) };
  return null;
}
