// The mic lag readout (Stage option "Show mic lag", in Backstage › Options › Sing
// screen › Advanced and on the Mics screen): while a Song plays, a panel over
// the sing screen with one row per seated Player, whatever their Mic (a
// Phone, a Local mic of the Stage browser, a Mic bridge's): how far their
// pitch line runs behind the music (the judged point's display delay, ADR
// 0009), how late their readings arrive (p50 / p95 / max over 2 s), the Mic
// delay in use, readings a second and the longest gap (`micLagStats.ts`).
//
// `StageScreen` mounts it, so it covers the sing scene without being part of
// it: top right under the time left, and under the Party's toasts
// (`z-overlay`). Its own animation frame loop samples each lane's judged
// point once per update; the figures re-render twice a second, never per
// frame. The judged points and buffers are the ones the sing view's lanes
// draw from, so the readout shows what the singer sees.

import { useEffect, useMemo, useState } from "react";

import type { MicKey } from "../../generated/MicKey";
import { t } from "../../i18n/t";
import type { LiveState } from "../../live/liveState";
import type { LiveStore } from "../../live/liveStore";
import { useLive } from "../../live/useLive";
import { useStageOptions } from "../../stageOptions/useStageOptions";
import type { StageSong } from "../scenes/sing/stageSong";
import { useStageSongView } from "../scenes/sing/useStageSong";
import type { SingLane } from "../sing/frame";
import { MIC_LAG, MicLagSampler, type MicLagFigures } from "./micLagStats";

export interface MicLagReadoutProps {
  store: LiveStore;
  song: StageSong;
  /** Tests only: the Stage clock and the frame loop. */
  now?: () => number;
  requestFrame?: (callback: () => void) => number;
  cancelFrame?: (handle: number) => void;
}

export function MicLagReadout(props: MicLagReadoutProps) {
  const { options } = useStageOptions();
  const view = useStageSongView(props.song);
  if (!options.showMicLag || view.kind !== "singing") return null;
  return <Readout {...props} lanes={view.state.lanes} />;
}

/** What a seated Mic is, for its row. */
export type MicLagKind = "phone" | "localMic" | "bridge" | "none";

/** A Mic bridge's Local mic ids start `bridge:` (`bridge_local_mic_id`). */
export function micLagKind(mic: MicKey | null | undefined): MicLagKind {
  if (!mic) return "none";
  if (mic.kind === "phone") return "phone";
  return mic.localMicId.startsWith("bridge:") ? "bridge" : "localMic";
}

const selectSeats = (live: LiveState) =>
  live.stage?.party?.lineUp?.seats ?? null;

const ms = (value: number | null) =>
  value === null
    ? t("micLag.unknown")
    : t("micLag.ms", { value: Math.round(value) });

const whole = (value: number | null) =>
  value === null ? t("micLag.unknown") : String(Math.round(value));

function Readout({
  store,
  lanes,
  now = () => performance.now(),
  requestFrame = (callback) => window.requestAnimationFrame(callback),
  cancelFrame = (handle) => {
    window.cancelAnimationFrame(handle);
  },
}: MicLagReadoutProps & { lanes: readonly SingLane[] }) {
  // The Line-up is fixed while the Song plays: seat i sings in lane i.
  const seats = useLive(selectSeats, store);
  const samplers = useMemo(() => lanes.map(() => new MicLagSampler()), [lanes]);
  const [figures, setFigures] = useState<readonly (MicLagFigures | null)[]>([]);
  // The loop's callbacks are fixed for the lanes it was started with.
  const [loop] = useState(() => ({ now, requestFrame, cancelFrame }));
  useEffect(() => {
    const read = () => {
      const at = loop.now();
      setFigures(
        lanes.map((lane, i) =>
          lane.trace
            ? (samplers[i]?.figures(
                at,
                lane.trace.judged,
                lane.trace.readings,
              ) ?? null)
            : null,
        ),
      );
    };
    let handle = 0;
    const onFrame = () => {
      const at = loop.now();
      lanes.forEach((lane, i) => {
        if (lane.trace) samplers[i]?.sample(at, lane.trace.judged);
      });
      handle = loop.requestFrame(onFrame);
    };
    handle = loop.requestFrame(onFrame);
    read();
    const timer = setInterval(read, MIC_LAG.refreshMs);
    return () => {
      loop.cancelFrame(handle);
      clearInterval(timer);
    };
  }, [lanes, samplers, loop]);

  return (
    <aside
      aria-label={t("micLag.title")}
      data-testid="mic-lag-readout"
      className="pointer-events-none fixed top-20 right-6 z-overlay max-w-[95vw] rounded-card bg-ink-fill/85 px-5 py-3 font-mono text-lg whitespace-nowrap text-white"
    >
      <h2 className="mb-1 font-sans text-xl font-bold">{t("micLag.title")}</h2>
      <table className="tabular-nums">
        <thead>
          <tr className="text-left font-sans text-base text-white/70">
            <th className="pr-6 font-medium">{t("micLag.player")}</th>
            <th className="pr-6 font-medium">{t("micLag.mic")}</th>
            <th className="pr-6 font-medium">{t("micLag.lineDelay")}</th>
            <th className="pr-6 font-medium">{t("micLag.late")}</th>
            <th className="pr-6 font-medium">{t("micLag.micDelay")}</th>
            <th className="pr-6 font-medium">{t("micLag.perSecond")}</th>
            <th className="font-medium">{t("micLag.gap")}</th>
          </tr>
        </thead>
        <tbody>
          {lanes.map((lane, i) => {
            const f = figures[i] ?? null;
            return (
              <tr key={i} data-lag-seat={i}>
                <td className="pr-6 font-sans font-semibold">
                  {lane.player?.name ?? t("micLag.unknown")}
                </td>
                <td className="pr-6 font-sans">
                  {t(`micLag.kind.${micLagKind(seats?.[i]?.mic)}`)}
                </td>
                <td className="pr-6" data-lag="lineDelay">
                  {ms(f?.lineDelayMs ?? null)}
                </td>
                <td className="pr-6" data-lag="late">
                  {f
                    ? t("micLag.triple", {
                        a: whole(f.lateMs.p50),
                        b: whole(f.lateMs.p95),
                        c: whole(f.lateMs.max),
                      })
                    : t("micLag.unknown")}
                </td>
                <td className="pr-6" data-lag="micDelay">
                  {ms(f?.micDelayMs ?? null)}
                </td>
                <td className="pr-6" data-lag="perSecond">
                  {whole(f?.readingsPerSecond ?? null)}
                </td>
                <td data-lag="gap">{ms(f?.longestGapMs ?? null)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </aside>
  );
}
