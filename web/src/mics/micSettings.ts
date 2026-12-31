/**
 * Mic settings: every Calibration and Mic threshold constant, and the one
 * function that turns what is stored for a Mic at the current Stage output
 * into the Mic delay and effective Mic threshold to use (v1 spec #52).
 *
 * Every stored dBFS value, and every dBFS constant here, is at the reference
 * volume; the effective Mic threshold adds the OpenStar volume's level.
 */

import type { MicKind } from "../generated/MicKind";
import type { StoredMicSettings } from "../generated/StoredMicSettings";
import type { ThresholdSetBy } from "../generated/ThresholdSetBy";

/** Mic threshold rules. Every dBFS value is at the reference volume. */
export const MIC_THRESHOLD = {
  /** Calibration sets a Mic threshold to its bleed level + this margin. */
  bleedMarginDb: 6,
  /**
   * A Phone's Mic threshold when never calibrated nor set by hand. Kept at
   * −30: the recorded Phone runs (`fixtures/readings/`) put Bleed at up to
   * about −33 dBFS on the one Phone measured, so a lower fixed value lets
   * Bleed score (−32 already breaks the 4 % limit), while singing on that
   * Phone sits around −22 to −34. No one fixed value fits every Phone and
   * room: Calibration or a hand setting with the Phone's meter does.
   */
  phoneFallbackDbfs: -30,
  /** A Local mic's Mic threshold when never calibrated nor set by hand. */
  localMicDefaultDbfs: -40,
  /** The OpenStar volume (0 to 100) at which a volume's level is 0 dB. */
  referenceVolume: 80,
} as const;

/** Default Mic delays for a Mic not calibrated at the current Stage output. */
export const MIC_DELAY = {
  /**
   * A Phone in front of a TV: the TV's own sound delay plus the Phone's
   * capture. Computer speakers are nearer 100 ms (measured on Android with
   * echo cancellation on), which Calibration or a hand setting gives.
   */
  phoneDefaultMs: 300,
  /** The longest a hand may set, as the server accepts it. */
  handMaxMs: 1000,
  /** One step of the hand setting. */
  handStepMs: 10,
} as const;

/** The Calibration run and the rules for reading its results. */
export const CALIBRATION = {
  toneCount: 8,
  toneDurationMs: 200,
  /** A4. */
  toneFrequencyHz: 440,
  /**
   * From the start of the run to the first tone: the last Phone to get ready
   * starts the run, so its clock sync, its voice processing and a sleeping
   * soundbar get this long to settle.
   */
  leadMs: 1500,
  /**
   * From one tone's start to the next. Longer than the reading window, so
   * a tone heard late is never inside the next one's window, and long enough
   * for a room's echo of one tone to die away before the next.
   */
  toneOnsetSpacingMs: 1000,
  /** The Song loudness target (EBU R128 integrated loudness). */
  toneLoudnessLufs: -18,
  /**
   * A reading counts for a tone from this long before its reported output
   * time… Nothing is heard before it is played, so this only allows for the
   * clocks' error: a longer one would take a tone heard very late for the
   * next one heard early.
   */
  readingWindowStartMs: -50,
  /** …to this long after it. */
  readingWindowEndMs: 900,
  /**
   * A counting reading starts a tone only after this long without one about
   * as loud as the tone, so a tone's end is never taken for a tone's start.
   */
  onsetSilenceMs: 200,
  /** A tone's level is the median loudness over this long from its start. */
  onsetLevelWindowMs: 150,
  /**
   * A reading more than this under a tone's level is not part of it. The
   * room's echo of the previous tone stays clear and on pitch far longer
   * than the pause between tones, so only its level tells it from a tone.
   */
  onsetLevelDropDb: 6,
  /** Within this many cents of A4, octave folded. */
  pitchToleranceCents: 50,
  /**
   * Stricter than the scorer's voiced floor (`SCORING.voicedMinClarity`, 0.5)
   * on purpose. Calibration has no Mic threshold yet, so clarity is its only
   * guard against noise, and it times each tone's start: a window only partly
   * filled by the tone is less clear, so a low floor would start tones early
   * and shorten the Mic delay. It loses nothing: a clean A4 from the speakers
   * reads near 1, and only 5 of 8 tones must count.
   */
  minClarity: 0.8,
  /** A Mic that heard fewer tones fails. */
  minTonesHeard: 5,
  /** A tone whose delay is further than this from the median is left out. */
  maxDelayFromMedianMs: 75,
  /** A Mic whose remaining per-tone delays spread more than this fails. */
  maxDelayStandardDeviationMs: 25,
  /** The bleed level is this percentile of loudness during the tones. */
  bleedLevelPercentile: 95,
} as const;

/** Volume 0 uses this volume's level, so no threshold is ever −∞. */
const SILENT_VOLUME_STAND_IN = 5;

/** What a Player sang into (generated from Rust). */
export type { MicKind };

/** What the server keeps for one Mic at one Stage output (generated from Rust). */
export type { StoredMicSettings, ThresholdSetBy };

/** Where an effective Mic threshold came from. */
export type ThresholdSource = ThresholdSetBy | "default";

/** Where a Mic delay came from: `default` is a Local mic's reported one too. */
export type DelaySource = ThresholdSource;

export interface MicSettingsInput {
  kind: MicKind;
  /** What is stored for this Mic at the current Stage output, if anything. */
  stored: StoredMicSettings | undefined;
  /** A Local mic's reported input delay, if any; ignored for a Phone. */
  reportedInputDelayMs?: number | null | undefined;
  /** The OpenStar volume, 0 to 100. */
  volume: number;
}

export interface MicSettings {
  micDelayMs: number;
  micDelaySource: DelaySource;
  effectiveThresholdDbfs: number;
  calibrated: boolean;
  thresholdSource: ThresholdSource;
}

/** The OpenStar volume's level in dB relative to the reference volume. */
export function volumeLevelDb(volume: number): number {
  const v = volume <= 0 ? SILENT_VOLUME_STAND_IN : volume;
  return 40 * Math.log10(v / MIC_THRESHOLD.referenceVolume);
}

/**
 * Converts a value at some OpenStar volume (an effective threshold shown on a
 * meter, or a bleed level measured during Calibration) to the reference
 * volume, where it is stored.
 */
export function atReferenceVolume(dbfs: number, volume: number): number {
  return dbfs - volumeLevelDb(volume);
}

/** `stored` with its Mic delay set by hand, or with none (`null`). */
export function withHandMicDelay(
  stored: StoredMicSettings,
  micDelayMs: number | null,
): StoredMicSettings {
  const next = { ...stored };
  if (micDelayMs === null) delete next.handMicDelayMs;
  else next.handMicDelayMs = micDelayMs;
  return next;
}

/** The values stored for a Mic at one Stage output, if any. */
export function storedAtStageOutput(
  byStageOutput: Readonly<Record<string, StoredMicSettings>>,
  stageOutput: string,
): StoredMicSettings | undefined {
  return Object.hasOwn(byStageOutput, stageOutput)
    ? byStageOutput[stageOutput]
    : undefined;
}

/**
 * The Mic delay and effective Mic threshold for a Mic at the current Stage
 * output and OpenStar volume. The scorer's threshold at Start and every
 * meter's threshold line use this, so they always agree.
 */
export function resolveMicSettings(input: MicSettingsInput): MicSettings {
  const calibration = input.stored?.calibration;
  const level = volumeLevelDb(input.volume);

  if (input.kind === "localMic") {
    const threshold = input.stored?.micThreshold;
    return {
      micDelayMs: calibration
        ? calibration.micDelayMs
        : (input.reportedInputDelayMs ?? 0),
      micDelaySource: calibration ? "calibration" : "default",
      effectiveThresholdDbfs:
        (threshold?.referenceDbfs ?? MIC_THRESHOLD.localMicDefaultDbfs) + level,
      calibrated: calibration !== undefined,
      thresholdSource: threshold?.setBy ?? "default",
    };
  }

  // A Phone: a stored Mic threshold (by hand, or by a Calibration run since
  // Phones store one too) wins, last write wins. A Phone calibrated before
  // Calibration stored its threshold has only its bleed level: + 6 dB.
  const threshold = input.stored?.micThreshold;
  // A Mic delay set by hand wins until the next Calibration removes it.
  const byHand = input.stored?.handMicDelayMs;
  const micDelayMs =
    byHand ?? calibration?.micDelayMs ?? MIC_DELAY.phoneDefaultMs;
  const micDelaySource: DelaySource =
    byHand !== undefined ? "hand" : calibration ? "calibration" : "default";
  if (threshold) {
    return {
      micDelayMs,
      micDelaySource,
      effectiveThresholdDbfs: threshold.referenceDbfs + level,
      calibrated: calibration !== undefined,
      thresholdSource: threshold.setBy,
    };
  }
  if (calibration) {
    return {
      micDelayMs,
      micDelaySource,
      effectiveThresholdDbfs:
        calibration.bleedLevelDbfs + MIC_THRESHOLD.bleedMarginDb + level,
      calibrated: true,
      thresholdSource: "calibration",
    };
  }
  return {
    micDelayMs,
    micDelaySource,
    effectiveThresholdDbfs: MIC_THRESHOLD.phoneFallbackDbfs + level,
    calibrated: false,
    thresholdSource: "default",
  };
}
