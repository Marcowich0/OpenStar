// Check my mic, on the Stage tab: this Phone's own mic check at any time,
// not only while it is a seat's Mic. It opens as a full-height sheet in this
// Phone's Party colour; "Turn on my mic" opens the mic (held open by the
// check, `openMicCheck`, whatever the Line-up does), and once on it shows
// the live level against this Phone's Mic threshold with the slider that
// sets it by hand (`ThresholdMeter`, the same one as the mic takeover's),
// and the mic diagnostics. Under it, with the mic on or not, is this Phone's
// Mic delay by hand (`MicDelaySetting`). Readings leave as usual while the mic is on, so
// the Stage's Mics screen meters this Phone at the same time. Closing the
// sheet turns the mic off again, unless the Phone has become a Mic.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import type { PhoneId } from "../../generated/PhoneId";
import { t } from "../../i18n/t";
import type { LiveState } from "../../live/liveState";
import type { LiveStore } from "../../live/liveStore";
import { useLive } from "../../live/useLive";
import { tokenVar } from "../../theme/tokens";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { Sheet } from "../../ui/Sheet";
import { micRole, openMicCheck } from "../mic/micLineUp";
import type { PhoneMic } from "../mic/phoneMic";
import { usePhoneMicSettings } from "../mic/usePhoneMicSettings";
import { phoneMember } from "../phonePage";
import {
  MicDelaySetting,
  MicDiagnostics,
  ThresholdMeter,
} from "../takeover/MicCheck";
import { isSeatedMic } from "../takeover/micTakeover";
import { BLOCKED_REASON, BLOCKED_TEXT } from "../takeover/MicTakeover";

/** Check my mic, and its sheet. */
export function MicCheckButton({
  store,
  myPhoneId,
  mic,
}: {
  store: LiveStore;
  myPhoneId: PhoneId;
  mic: PhoneMic;
}) {
  const [open, setOpen] = useState(false);
  // Held while the sheet is open: Back releases it at once, not after the
  // sheet has slid away.
  useEffect(
    () => (open ? openMicCheck(store, myPhoneId, mic) : undefined),
    [open, store, myPhoneId, mic],
  );
  return (
    <>
      <Button
        fill="white"
        className="w-full"
        onPress={() => {
          setOpen(true);
        }}
      >
        <Icon name="mic" className="size-6" />
        {t("micCheck.open")}
      </Button>
      <Sheet
        label={t("micCheck.title")}
        isOpen={open}
        onOpenChange={setOpen}
        fullScreen
      >
        <MicCheckBody
          store={store}
          myPhoneId={myPhoneId}
          mic={mic}
          onBack={() => {
            setOpen(false);
          }}
        />
      </Sheet>
    </>
  );
}

/** A Song is playing and this Phone sings in it. */
const singingNow = (state: LiveState, phoneId: PhoneId) =>
  (state.stage?.party?.playing ?? null) !== null && isSeatedMic(state, phoneId);

function MicCheckBody({
  store,
  myPhoneId,
  mic,
  onBack,
}: {
  store: LiveStore;
  myPhoneId: PhoneId;
  mic: PhoneMic;
  onBack: () => void;
}) {
  const { state, blocked } = useSyncExternalStore(
    mic.subscribe,
    mic.getSnapshot,
  );
  const settings = usePhoneMicSettings(store, myPhoneId);
  const member = useLive(phoneMember, store);
  const started = useLive(
    useCallback((state) => singingNow(state, myPhoneId), [myPhoneId]),
    store,
  );
  // This Phone is a Mic now: closing the check leaves its mic on.
  const aMic = useLive(
    useCallback((state) => micRole(state, myPhoneId) !== "left", [myPhoneId]),
    store,
  );

  return (
    <div className="flex flex-col gap-5" data-testid="phone-mic-check">
      {/* Full height, so nothing outside it to tap, and a Phone has no Esc. */}
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-12 cursor-pointer items-center gap-1.5 self-start rounded-full bg-surface pr-5 pl-3 text-lg font-semibold shadow-ledge-sm outline-none focus-visible:outline-6 focus-visible:outline-yellow"
      >
        <Icon name="chevron" className="size-5 rotate-180" />
        {t("stageTab.optionsBack")}
      </button>
      <h2 className="text-3xl font-bold">{t("micCheck.title")}</h2>
      <p className="text-lg text-ink-2">{t("micCheck.intro")}</p>
      <section
        aria-label={t("phoneTakeover.level")}
        data-mic-state={state}
        className="flex flex-col items-center gap-4 rounded-card p-5 text-center text-white shadow-ledge"
        style={{
          backgroundColor: member
            ? tokenVar(member.colour)
            : "var(--color-ink-fill)",
        }}
      >
        {(state === "off" || state === "lost" || state === "opening") && (
          <>
            <span className="grid size-20 place-items-center rounded-full bg-white/20">
              <Icon name="mic" className="size-10" />
            </span>
            <p className="text-xl font-semibold">{t("micCheck.turnOnFirst")}</p>
            <Button
              fill="green"
              size="big"
              className="w-full"
              isDisabled={state === "opening"}
              onPress={() => {
                // A mic lost to a hidden page reopens on a new context.
                if (mic.getSnapshot().state === "lost") mic.singAgain();
                else mic.turnOn();
              }}
            >
              {state === "opening"
                ? t("phoneMic.opening")
                : t("phoneMic.turnOn")}
            </Button>
          </>
        )}
        {state === "failed" && (
          <>
            <span className="grid size-20 place-items-center rounded-full bg-white/20">
              <Icon name="mic-off" className="size-10" />
            </span>
            <p className="text-2xl font-bold">
              {t(BLOCKED_REASON[blocked ?? "notOpened"])}
            </p>
            <p className="text-lg text-white/85">
              {t(BLOCKED_TEXT[blocked ?? "notOpened"])}
            </p>
            <Button
              fill="green"
              size="big"
              className="w-full"
              onPress={() => {
                mic.turnOn();
              }}
            >
              {t("phoneMic.tryAgain")}
            </Button>
          </>
        )}
        {state === "on" && (
          <>
            <h3 className="text-2xl font-bold">{t("phoneMic.on")}</h3>
            <ThresholdMeter mic={mic} settings={settings} started={started} />
            <MicDiagnostics mic={mic} settings={settings} />
          </>
        )}
      </section>
      {/* Set without the mic on: it is about time, not about level. */}
      <section
        aria-label={t("micDelay.label")}
        className="rounded-card bg-surface p-5 shadow-ledge-sm"
      >
        <MicDelaySetting settings={settings} started={started} />
      </section>
      <p className="text-base text-ink-2">{t("micCheck.onTheStage")}</p>
      {state !== "off" && !aMic && (
        <p className="text-base text-ink-2">{t("micCheck.offOnClose")}</p>
      )}
    </div>
  );
}
