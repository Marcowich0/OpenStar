// What the pitch-detection worklet (`pitchProcessor.ts`) and the main thread
// (`pitchWorklet.ts`) pass each other. Frontend-internal: this never goes on
// the wire (the relayed Pitch reading is `PitchReading` in crates/protocol,
// made from this by the frame mapping onto the page's clock).

/** The name the processor registers under. */
export const PITCH_PROCESSOR_NAME = "openstar-pitch";

/**
 * `processorOptions` of a pitch node: the `detector-wasm` module's bytes,
 * whether its detector runs from the start (default: it does), whether it
 * reads a Local mic (a reading every 5 ms) or a Phone (every 10 ms, the
 * default), and on a cross-origin-isolated page the reading ring
 * (`readingRing.ts`) it writes its messages into instead of posting them.
 */
export interface PitchProcessorOptions {
  wasm: ArrayBuffer;
  detect?: boolean;
  localMic?: boolean;
  ring?: SharedArrayBuffer;
}

/**
 * The main thread's command to a pitch node: run its detector or not. A node
 * whose detector is off still meters its input (`PitchWorkletLevel`); one
 * switched on starts a fresh detector, with an empty window.
 */
export interface PitchNodeCommand {
  type: "detect";
  on: boolean;
}

/** One Pitch reading, posted as soon as the worklet made it. */
export interface PitchWorkletReading {
  type: "reading";
  /** Fractional MIDI note; `null` when the detector found no frequency. */
  pitch: number | null;
  /** The detector's clarity, 0 to 1. */
  clarity: number;
  /** RMS of the reading's window in dBFS; digital silence is −120. */
  loudness: number;
  /**
   * Whether the newest 2048 frames are exact digital silence, every sample
   * exactly 0 (not quiet noise): the "sends no sound" warning's input, from
   * the level meter (`levelMeter.ts`).
   */
  zero: boolean;
  /**
   * The audio frame just after the newest sample in the window, on the
   * context's frame clock (`currentFrame` plus the block). The window's
   * centre, where the reading is stamped, is `endFrame − windowLen / 2`.
   */
  endFrame: number;
  /**
   * The frames in the reading's window: 1024, or 1536 for a voice too low
   * for that (crates/detector `ReadingMaker`, ADR 0011).
   */
  windowLen: number;
  /** The context's sample rate, Hz. */
  sampleRate: number;
}

/**
 * What a node whose detector is off posts instead of a reading: the level
 * meter's loudness of the newest 2048 frames, every 10 ms. A meter reads it;
 * nothing scores it.
 */
export interface PitchWorkletLevel {
  type: "level";
  /** RMS of the newest 2048 frames in dBFS; digital silence is −120. */
  loudness: number;
  /** As a reading's `zero`. */
  zero: boolean;
  /** As a reading's `endFrame`. */
  endFrame: number;
}

export type PitchWorkletMessage = PitchWorkletReading | PitchWorkletLevel;

/**
 * What a node with a reading ring posts instead of its messages, and only
 * when unread records pile up (`WAKE_AFTER`): drain the ring now. A drained
 * page never gets one; a page whose timers are throttled does.
 */
export interface PitchWorkletWake {
  type: "wake";
}

/** Everything a pitch node posts to the main thread. */
export type PitchNodeMessage = PitchWorkletMessage | PitchWorkletWake;
