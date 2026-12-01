// The Stage's one gate for relayed Pitch readings (ADR 0010): every reading
// from a Phone or a Mic bridge passes it, whether it came over the
// WebSocket or a Direct link, before the Pitch router and the reading
// listeners see it. Over the WebSocket a Mic's readings arrive in order; a
// Direct link never retransmits and never waits, so its readings may arrive
// out of order, twice (each message repeats the previous readings), or
// after newer ones that took the other path. The Pitch buffer keeps arrival
// order and expects Song-time order per Mic, and the judged point takes the
// newest arrival as "every reading is in up to here", so the gate lets a
// reading through only when it is newer than every one let through before
// from its Mic, by capture time. A duplicate or an overtaken reading is
// dropped: it is too late for the judged point anyway.
//
// Switching from the WebSocket to the Direct link is the one moment a
// faster path would overtake readings still on their way by the slower one.
// So a Direct link message names its barrier: the last reading its Phone
// sent over the WebSocket. Until a reading at least that new has come
// through, the gate holds the link's readings, and lets them through in
// capture order once it has, or after `BARRIER_WAIT_MS` when the WebSocket's
// readings are lost or very late. Switching back loses nothing either: the
// Phone sends the readings the Stage has not acknowledged again over the
// WebSocket (`phoneLink.ts`).
//
// A reading stamped more than `FUTURE_SLACK_MS` ahead of the Stage's clock
// was stamped for a Stage page that has gone (the Phone has not yet heard a
// pong from this one): it passes as it would have before the gate, and it
// never moves the gate, so the correctly stamped readings after it are not
// dropped as stale.

import type { MicId } from "../../generated/MicId";
import type { PitchReading } from "../../generated/PitchReading";

/** Which way a reading reached the Stage. */
export type ReadingPath = "webSocket" | "directLink";

/** How long Direct link readings wait for the WebSocket's, at most. */
export const BARRIER_WAIT_MS = 200;
/** How far ahead of the Stage's clock a capture time may be and still count. */
export const FUTURE_SLACK_MS = 1000;

export interface ReadingGateOptions {
  /** Takes each reading let through, in capture order per Mic. */
  deliver: (mic: MicId, reading: PitchReading, path: ReadingPath) => void;
  /** The Stage page's clock (`performance.now()`), ms. */
  now: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** What the gate has seen of one Mic. */
export interface GateCounts {
  /** Readings let through, by path. */
  webSocket: number;
  directLink: number;
  /**
   * New readings dropped as duplicates or overtaken: each one relayed over
   * the WebSocket and each Direct link message's last, not its repeats.
   */
  dropped: number;
  /** The path of the newest reading let through, or `null` before any. */
  lastPath: ReadingPath | null;
}

export interface ReadingGate {
  /** A reading the server relayed over the WebSocket. */
  fromWebSocket: (mic: MicId, reading: PitchReading) => void;
  /**
   * One Direct link message's readings, oldest first, with its barrier
   * (`null`: none).
   */
  fromDirectLink: (
    mic: MicId,
    readings: readonly PitchReading[],
    barrier: number | null,
  ) => void;
  /** The newest capture time let through from `mic`; `null` before any. */
  newest: (mic: MicId) => number | null;
  /** What the gate has seen of `mic`; `null` before any reading. */
  counts: (mic: MicId) => GateCounts | null;
}

interface MicGate {
  mic: MicId;
  newest: number;
  /** Direct link readings held behind `barrier`. */
  held: PitchReading[];
  barrier: number;
  timer: unknown;
  counts: GateCounts;
}

/** A Map key for a relayed Mic. */
export function relayedMicKey(mic: MicId): string {
  switch (mic.kind) {
    case "phone":
      return `phone:${mic.phoneId}`;
    case "bridge":
      return `bridge:${mic.bridgeId}:${mic.localMicId}`;
  }
}

export function createReadingGate(options: ReadingGateOptions): ReadingGate {
  const setTimer =
    options.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ??
    ((timer: unknown) => {
      clearTimeout(timer as ReturnType<typeof setTimeout>);
    });
  const mics = new Map<string, MicGate>();

  function gateOf(mic: MicId): MicGate {
    const key = relayedMicKey(mic);
    let gate = mics.get(key);
    if (!gate) {
      gate = {
        mic,
        newest: Number.NEGATIVE_INFINITY,
        held: [],
        barrier: Number.NEGATIVE_INFINITY,
        timer: null,
        counts: { webSocket: 0, directLink: 0, dropped: 0, lastPath: null },
      };
      mics.set(key, gate);
    }
    return gate;
  }

  const inFuture = (captureMs: number) =>
    captureMs > options.now() + FUTURE_SLACK_MS;

  function pass(
    gate: MicGate,
    reading: PitchReading,
    path: ReadingPath,
    counted = true,
  ) {
    if (inFuture(reading.captureMs)) {
      options.deliver(gate.mic, reading, path);
      return;
    }
    if (!(reading.captureMs > gate.newest)) {
      if (counted) gate.counts.dropped += 1;
      return;
    }
    gate.newest = reading.captureMs;
    gate.counts[path] += 1;
    gate.counts.lastPath = path;
    options.deliver(gate.mic, reading, path);
  }

  function release(gate: MicGate) {
    if (gate.timer !== null) clearTimer(gate.timer);
    gate.timer = null;
    const held = gate.held;
    gate.held = [];
    gate.barrier = Number.NEGATIVE_INFINITY;
    held.sort((a, b) => a.captureMs - b.captureMs);
    for (const reading of held) pass(gate, reading, "directLink", false);
  }

  return {
    fromWebSocket(mic, reading) {
      const gate = gateOf(mic);
      pass(gate, reading, "webSocket");
      if (gate.held.length > 0 && gate.newest >= gate.barrier) release(gate);
    },
    fromDirectLink(mic, readings, barrier) {
      const gate = gateOf(mic);
      if (gate.held.length > 0) {
        gate.held.push(...readings);
        return;
      }
      if (
        barrier !== null &&
        gate.newest < barrier &&
        !inFuture(barrier) &&
        readings.length > 0
      ) {
        gate.held = [...readings];
        gate.barrier = barrier;
        gate.timer = setTimer(() => {
          gate.timer = null;
          release(gate);
        }, BARRIER_WAIT_MS);
        return;
      }
      readings.forEach((reading, i) => {
        pass(gate, reading, "directLink", i === readings.length - 1);
      });
    },
    newest(mic) {
      const newest = mics.get(relayedMicKey(mic))?.newest;
      return newest === undefined || newest === Number.NEGATIVE_INFINITY
        ? null
        : newest;
    },
    counts(mic) {
      const gate = mics.get(relayedMicKey(mic));
      return gate ? { ...gate.counts } : null;
    },
  };
}
