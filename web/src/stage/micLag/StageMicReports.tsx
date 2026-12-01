// The Stage's half of the Phone mic diagnostics. It counts every Pitch
// reading that arrives from each Phone (readings per second, capture to
// arrival, the longest gap, how many came later than the scoring window
// allows) and answers a Phone's `micReportRequest` with a `micReport`: those
// figures plus the Mic delay and effective Mic threshold the Stage would use
// for it now. With the Stage option "Show mic lag" the Mics screen shows the
// same figures under each Phone (`stageMicReporter`), the mirror of each
// Phone's own view. `StageScreen` mounts it; it renders nothing.

import { useEffect, useRef } from "react";

import type { MicId } from "../../generated/MicId";
import type { PhoneId } from "../../generated/PhoneId";
import type { StageMicReport } from "../../generated/StageMicReport";
import type { LiveState } from "../../live/liveState";
import type { LiveStore } from "../../live/liveStore";
import { useLive } from "../../live/useLive";
import {
  seatMicSettings,
  stageMicSettings,
  type StageMicSettings,
} from "../../mics/stageMicSettings";
import { OPENSTAR_VOLUME } from "../../playback/gain";
import {
  createArrivalStats,
  type ArrivalStats,
} from "../../pitch/capture/micDiagnostics";

export interface StageMicReporter {
  /** Every Phone's report now, by Phone id. */
  reports: () => Map<PhoneId, StageMicReport>;
  stop: () => void;
}

/**
 * Starts counting `store`'s Phone readings and answering Phones' requests.
 * `volume` and `settings` give the Mic delay and threshold each report
 * carries, as Start would take them now.
 */
export function startStageMicReports(
  store: Pick<LiveStore, "onPitchReading" | "onMicReportRequest" | "send">,
  options: {
    now?: () => number;
    volume: () => number;
    settings?: StageMicSettings;
  },
): StageMicReporter {
  const now = options.now ?? (() => performance.now());
  const settings = options.settings ?? stageMicSettings();
  const byPhone = new Map<PhoneId, ArrivalStats>();
  const statsOf = (phoneId: PhoneId) => {
    let stats = byPhone.get(phoneId);
    if (!stats) {
      stats = createArrivalStats();
      byPhone.set(phoneId, stats);
    }
    return stats;
  };
  const reportOf = (phoneId: PhoneId): StageMicReport => {
    const mic = { kind: "phone", phoneId } as const;
    const resolved = seatMicSettings(
      mic,
      settings.storedFor(mic),
      options.volume(),
    );
    return statsOf(phoneId).report(now(), {
      micDelayMs: resolved.micDelayMs,
      micThresholdDbfs: resolved.effectiveThresholdDbfs,
    });
  };
  const stopReadings = store.onPitchReading((mic, reading) => {
    if (mic.kind !== "phone") return;
    statsOf(mic.phoneId).arrived(now(), reading.captureMs, reading.loudness);
  });
  const stopRequests = store.onMicReportRequest((mic: MicId) => {
    if (mic.kind !== "phone") return;
    store.send({ type: "micReport", mic, report: reportOf(mic.phoneId) });
  });
  return {
    reports: () =>
      new Map([...byPhone.keys()].map((id) => [id, reportOf(id)] as const)),
    stop: () => {
      stopReadings();
      stopRequests();
    },
  };
}

const selectVolume = (live: LiveState) => live.volume;

/** The reporter of each Stage's store, while `StageMicReports` is mounted. */
const reporters = new WeakMap<object, StageMicReporter>();

/** The reporter counting `store`'s Phone readings, if one is running. */
export function stageMicReporter(store: object): StageMicReporter | null {
  return reporters.get(store) ?? null;
}

export function StageMicReports({ store }: { store: LiveStore }) {
  const volume = useLive(selectVolume, store) ?? OPENSTAR_VOLUME.default;
  // The reporter reads the newest volume when it answers.
  const volumeRef = useRef(volume);
  useEffect(() => {
    volumeRef.current = volume;
  });
  useEffect(() => {
    const started = startStageMicReports(store, {
      volume: () => volumeRef.current,
    });
    reporters.set(store, started);
    return () => {
      if (reporters.get(store) === started) reporters.delete(store);
      started.stop();
    };
  }, [store]);
  return null;
}
