import { describe, expect, it } from "vitest";

import type { PitchReading } from "../../generated/PitchReading";
import {
  decodePhoneMessage,
  decodeStageMessage,
  encodeAck,
  encodePing,
  encodePong,
  encodeReadings,
} from "./wire";

const voiced: PitchReading = {
  captureMs: 123456.78901234567,
  pitch: 60.123456789012345,
  clarity: 0.30000000000000004,
  loudness: -120,
};
const unvoiced: PitchReading = {
  captureMs: 123466.78901234567,
  pitch: null,
  clarity: 0.1,
  loudness: -43.21,
};

describe("the Direct link's wire format", () => {
  it("carries readings bit for bit, as JSON over the WebSocket would", () => {
    const data = encodeReadings([voiced, unvoiced], 123400.5);
    expect(data.byteLength).toBe(9 + 2 * 32);
    expect(decodePhoneMessage(data)).toEqual({
      kind: "readings",
      readings: [voiced, unvoiced],
      barrier: 123400.5,
    });
    expect(decodePhoneMessage(encodeReadings([unvoiced], null))).toEqual({
      kind: "readings",
      readings: [unvoiced],
      barrier: null,
    });
  });

  it("carries pings, pongs and acks", () => {
    expect(decodePhoneMessage(encodePing(42.5))).toEqual({
      kind: "ping",
      t0: 42.5,
    });
    expect(
      decodeStageMessage(encodePong({ t0: 1.5, ts: 2.25, epoch: 1.7e12 })),
    ).toEqual({ kind: "pong", t0: 1.5, ts: 2.25, epoch: 1.7e12 });
    expect(decodeStageMessage(encodeAck(99.75))).toEqual({
      kind: "ack",
      newest: 99.75,
    });
    expect(decodeStageMessage(encodeAck(Number.NEGATIVE_INFINITY))).toEqual({
      kind: "ack",
      newest: Number.NEGATIVE_INFINITY,
    });
  });

  it("refuses what is not a message of the other side", () => {
    expect(decodePhoneMessage("text")).toBeNull();
    expect(decodePhoneMessage(new ArrayBuffer(3))).toBeNull();
    // A Stage's message is not a Phone's, and the other way round.
    expect(decodePhoneMessage(encodeAck(1))).toBeNull();
    expect(decodeStageMessage(encodePing(1))).toBeNull();
    // A cut-off reading, too many readings, and values JSON cannot carry.
    expect(
      decodePhoneMessage(encodeReadings([voiced], null).slice(0, 30)),
    ).toBeNull();
    expect(
      decodePhoneMessage(
        encodeReadings([voiced, voiced, voiced, voiced], null),
      ),
    ).toBeNull();
    expect(
      decodePhoneMessage(
        encodeReadings([{ ...voiced, loudness: Number.NaN }], null),
      ),
    ).toBeNull();
    expect(
      decodePhoneMessage(
        encodeReadings([{ ...voiced, pitch: Number.POSITIVE_INFINITY }], null),
      ),
    ).toBeNull();
  });
});
