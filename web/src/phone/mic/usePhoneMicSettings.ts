// This Phone's own Mic settings at the Stage's current output: the Mic delay
// and effective Mic threshold the Stage would score it with now (the same
// `resolveMicSettings` the Stage uses), and setting the threshold by hand
// or the Mic delay by hand from the Phone. The Stage output and the OpenStar volume come
// with the server's `volume`; the stored values from `GET /api/mic-settings`,
// refetched after every `micSettings` change notice.

import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { PhoneId } from "../../generated/PhoneId";
import type { StageOutputMicSettings } from "../../generated/StageOutputMicSettings";
import type { LiveState } from "../../live/liveState";
import type { LiveStore } from "../../live/liveStore";
import { useLive } from "../../live/useLive";
import {
  resolveMicSettings,
  withHandMicDelay,
  type MicSettings,
  type StoredMicSettings,
} from "../../mics/micSettings";
import {
  handMicDelayMs,
  handReferenceDbfs,
  stageOutputMicSettingsQuery,
} from "../../mics/micSettingsQuery";
import { OPENSTAR_VOLUME } from "../../playback/gain";

/** How long the slider rests before a hand setting is sent. */
export const HAND_SETTING_SEND_AFTER_MS = 300;

export interface PhoneMicSettings extends MicSettings {
  /**
   * Whether the Stage's output and this Phone's stored values are known, so
   * a hand setting has an output to be kept for.
   */
  ready: boolean;
  /**
   * Sets this Phone's Mic threshold by hand to `effectiveDbfs` at the
   * current volume: shown at once, sent once the slider rests.
   */
  setByHand: (effectiveDbfs: number) => void;
  /**
   * Sets this Phone's Mic delay by hand, shown at once and sent once the
   * slider rests; `null` goes back to the calibrated or default one.
   */
  setDelayByHand: (micDelayMs: number | null) => void;
}

const selectOutput = (state: LiveState) => state.stageOutput;
const selectVolume = (state: LiveState) => state.volume;

/** `values` with this Phone's stored settings changed by `change`. */
function withMine(
  values: StageOutputMicSettings,
  phoneId: PhoneId,
  change: (stored: StoredMicSettings) => StoredMicSettings,
): StageOutputMicSettings {
  const mine = (entry: StageOutputMicSettings["mics"][number]) =>
    entry.mic.kind === "phone" && entry.mic.phoneId === phoneId;
  const settings = change(values.mics.find(mine)?.settings ?? {});
  return {
    ...values,
    mics: [
      ...values.mics.filter((entry) => !mine(entry)),
      { mic: { kind: "phone", phoneId }, settings },
    ],
  };
}

/** `values` with this Phone's threshold set by hand to `referenceDbfs`. */
export function withHandThreshold(
  values: StageOutputMicSettings,
  phoneId: PhoneId,
  referenceDbfs: number,
): StageOutputMicSettings {
  return withMine(values, phoneId, (stored) => ({
    ...stored,
    micThreshold: { referenceDbfs, setBy: "hand" },
  }));
}

export function usePhoneMicSettings(
  store: LiveStore,
  phoneId: PhoneId,
): PhoneMicSettings {
  const queryClient = useQueryClient();
  const stageOutput = useLive(selectOutput, store);
  const volume = useLive(selectVolume, store) ?? OPENSTAR_VOLUME.default;
  const query = stageOutputMicSettingsQuery(stageOutput ?? "");
  const { data } = useQuery({ ...query, enabled: stageOutput !== null });
  const values =
    stageOutput !== null && data?.stageOutput === stageOutput ? data : null;
  const stored = values?.mics.find(
    (entry) => entry.mic.kind === "phone" && entry.mic.phoneId === phoneId,
  )?.settings;
  const resolved = resolveMicSettings({ kind: "phone", stored, volume });

  const sendThreshold = useSendAtRest();
  const sendDelay = useSendAtRest();

  return {
    ...resolved,
    ready: values !== null,
    setByHand(effectiveDbfs) {
      if (values === null || stageOutput === null) return;
      const referenceDbfs = handReferenceDbfs(effectiveDbfs, volume);
      queryClient.setQueryData(query.queryKey, (old) =>
        old ? withHandThreshold(old, phoneId, referenceDbfs) : old,
      );
      sendThreshold(() => {
        store.send({
          type: "setPhoneMicThreshold",
          stageOutput,
          phoneId,
          referenceDbfs,
        });
      });
    },
    setDelayByHand(ms) {
      if (values === null || stageOutput === null) return;
      const micDelayMs = ms === null ? null : handMicDelayMs(ms);
      queryClient.setQueryData(query.queryKey, (old) =>
        old
          ? withMine(old, phoneId, (stored) =>
              withHandMicDelay(stored, micDelayMs),
            )
          : old,
      );
      sendDelay(() => {
        store.send({
          type: "setPhoneMicDelay",
          stageOutput,
          phoneId,
          micDelayMs,
        });
      });
    },
  };
}

/** Runs the newest `send` once none came for `HAND_SETTING_SEND_AFTER_MS`. */
function useSendAtRest(): (send: () => void) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return (send) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      send();
    }, HAND_SETTING_SEND_AFTER_MS);
  };
}
