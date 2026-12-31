// The Mics screen (Backstage › Sound check, v1 spec #51), in groups: This browser
// (every channel the Stage browser can read as a Local mic, each with its
// editable name, a live level meter and an on/off switch, then every kept
// Local mic of this browser whose id is not present as "<name> · not found"
// with Find it), then each approved Mic bridge in order of approval (open or
// closed, with its channels and their editable names, and while open a live
// meter per channel fed by the levels the bridge sends, ahead of everything
// else in it the profile message of each interface it sees that is not in
// Pro Audio with Switch to Pro Audio (or, once refused, the `pactl` line to
// copy), its kept Local mics
// it no longer offers as "not found" with Find it, the twins note and "use
// one or the other"; loopback channels last), then New bridges
// waiting for approval with their code and Approve, then Add a Mic bridge
// (its one-line install, `AddMicBridge.tsx`). Naming, switching, Find
// it and approving need no Admin PIN and are saved at once; Forget on a
// bridge group deletes kept data, so it is a guarded press and hold. Every device,
// and every interface of every open bridge, is open while the screen is
// open. Each live meter carries the Local mic's Mic threshold line (#172):
// dragged, or moved 1 dB with ←/→ while focused, it sets the threshold by
// hand for the current Stage output, and the row says what set it.
// Phones come first, in their own group: one row per joined Phone, named
// after its Party member, with the same meter and threshold line, fed by
// the Pitch readings the Phone sends while its mic is on (a seat's mic, or
// Check my mic on its Stage tab), and "Mic on" or "Mic off" with how to
// turn it on. A Phone has no switch: it is a Mic once seated.
// At the bottom, "Show mic lag" (the Stage option of the same name, also in
// Backstage › Options): while on, each Phone's row shows how its readings reach
// the Stage (`stage/micLag/StageMicReports.tsx`, the figures the Phone's
// Check my mic asks for), and the sing screen shows every seated Player's
// lag, whatever their Mic (`stage/micLag/MicLagReadout.tsx`). Only Phones
// send readings outside a Song, so only they have figures here.
// Each Phone's row also sets its Mic delay by hand (`PhoneDelay`, − and +).
// Switching a Local mic on offers "Calibrate this mic now" under its row
// (#210): the normal run with that Local mic alone, past the checklist. It
// is a suggestion; on a bridge with an interface not in Pro Audio it waits
// until the profile message is gone.

import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";

import { profilesQuery } from "../api/queries";

import type { BridgeRequest } from "../generated/BridgeRequest";
import type { LocalMic } from "../generated/LocalMic";
import type { MicKey } from "../generated/MicKey";
import type { MicBridge } from "../generated/MicBridge";
import type { NotProAudio } from "../generated/NotProAudio";
import type { PartySnapshot } from "../generated/PartySnapshot";
import { t } from "../i18n/t";
import type { LiveState } from "../live/liveState";
import { useLive } from "../live/useLive";
import { memberLook } from "../phone/memberLook";
import { Avatar } from "../ui/Avatar";
import { stageMicReporter } from "../stage/micLag/StageMicReports";
import { SwitchControl } from "../stageOptions/OptionsList";
import { useStageOptions } from "../stageOptions/useStageOptions";
import type { StageMicReport } from "../generated/StageMicReport";
import type { LiveStore } from "../live/liveStore";
import { AddMicBridge } from "./AddMicBridge";
import { ForgetBridge } from "./ForgetBridge";
import { useStageFrame, useStageKeys } from "../stage/frame/stageFrameContext";
import { useLocalMics } from "./LocalMics";
import { SILENCE_DBFS, type UnavailableCause } from "./localMicCapture";
import { MIC_DELAY, type ThresholdSource } from "./micSettings";
import { useMicThresholds, type MicThresholds } from "./StageMicSettings";
import {
  bridgeGroupChannels,
  bridgeGroupNotes,
  browserChannels,
  localMicName,
  matchBridgeLocalMics,
  micsScreenOrder,
  type BrowserDevice,
  type LocalMicChannel,
} from "./localMics";

/** The meter's range, in dBFS. */
const METER_FLOOR_DBFS = -60;

const fractionOf = (dbfs: number) =>
  (Math.max(METER_FLOOR_DBFS, Math.min(0, dbfs)) - METER_FLOOR_DBFS) /
  -METER_FLOOR_DBFS;

/** A Mic's threshold line on its meter. */
interface ThresholdLine {
  mic: MicKey;
  /** The effective Mic threshold now, dBFS. */
  dbfs: number;
  /** Sets it by hand (dragging), as an effective dBFS. */
  onSet: (dbfs: number) => void;
  /** It cannot be moved yet (the Stage output's values have not loaded). */
  disabled: boolean;
}

/**
 * A channel's live level, redrawn every frame with no React render, and its
 * Mic threshold line: no number on it; dragging anywhere on the meter moves
 * it, and the line holds the focus for ←/→ (bound by `MicsScreen`).
 */
function LevelMeter({
  read,
  label,
  threshold,
  thresholdLabel,
}: {
  read: () => number | null;
  label: string;
  threshold: ThresholdLine;
  thresholdLabel: string;
}) {
  const meter = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const dbfs = read() ?? SILENCE_DBFS;
      const shown = Math.max(METER_FLOOR_DBFS, Math.min(0, dbfs));
      if (fill.current)
        fill.current.style.width = `${String(fractionOf(shown) * 100)}%`;
      meter.current?.setAttribute("aria-valuenow", String(Math.round(shown)));
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [read]);
  // Whole dB under the pointer, as the arrows step.
  const dbfsAt = (clientX: number): number | null => {
    const box = meter.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return null;
    const fraction = Math.max(0, Math.min(1, (clientX - box.left) / box.width));
    return Math.round(METER_FLOOR_DBFS * (1 - fraction));
  };
  const drag = (clientX: number) => {
    if (threshold.disabled) return;
    const dbfs = dbfsAt(clientX);
    if (dbfs !== null && dbfs !== Math.round(threshold.dbfs))
      threshold.onSet(dbfs);
  };
  return (
    <div
      className={`relative w-[420px] shrink-0 touch-none py-2 ${threshold.disabled ? "cursor-not-allowed" : "cursor-ew-resize"}`}
      onPointerDown={(event) => {
        dragging.current = event.pointerId;
        // Follows the pointer off the meter too (jsdom has no capture).
        const target = event.currentTarget;
        if ("setPointerCapture" in target)
          target.setPointerCapture(event.pointerId);
        drag(event.clientX);
      }}
      onPointerMove={(event) => {
        if (dragging.current === event.pointerId) drag(event.clientX);
      }}
      onPointerUp={() => {
        dragging.current = null;
      }}
      onPointerCancel={() => {
        dragging.current = null;
      }}
    >
      <div
        ref={meter}
        role="meter"
        aria-label={label}
        aria-valuemin={METER_FLOOR_DBFS}
        aria-valuemax={0}
        aria-valuenow={METER_FLOOR_DBFS}
        className="relative h-6 overflow-hidden rounded-full bg-cream shadow-ledge-sm"
      >
        <div ref={fill} className="h-full w-0 rounded-full bg-green" />
      </div>
      <span
        role="slider"
        tabIndex={-1}
        data-stage-focus
        {...(threshold.mic.kind === "localMic"
          ? { "data-threshold-mic": threshold.mic.localMicId }
          : { "data-threshold-phone": threshold.mic.phoneId })}
        data-threshold-dbfs={threshold.dbfs}
        aria-label={thresholdLabel}
        aria-orientation="horizontal"
        aria-valuemin={METER_FLOOR_DBFS}
        aria-valuemax={0}
        aria-valuenow={Math.round(threshold.dbfs)}
        {...(threshold.disabled ? { "aria-disabled": true } : {})}
        className={`absolute top-0 bottom-0 w-2 -translate-x-1/2 rounded-full ${threshold.disabled ? "bg-mute" : "bg-ink"}`}
        style={{ left: `${String(fractionOf(threshold.dbfs) * 100)}%` }}
      />
    </div>
  );
}

/** "set by Calibration" / "set by hand"; nothing for the default. */
function sourceText(source: ThresholdSource): string | null {
  if (source === "calibration") return t("mics.threshold.byCalibration");
  if (source === "hand") return t("mics.threshold.byHand");
  return null;
}

/**
 * A channel's name, edited in place: empty shows (and keeps) the default.
 * Saved on Enter or when the field loses focus, only if it changed.
 */
function NameField({
  stored,
  defaultName,
  onRename,
}: {
  stored: string;
  defaultName: string;
  onRename: (name: string) => void;
}) {
  const [draft, setDraft] = useState(stored);
  const [editing, setEditing] = useState(false);
  const shown = editing ? draft : stored;
  const save = () => {
    setEditing(false);
    if (draft.trim() !== stored) onRename(draft);
  };
  return (
    <input
      type="text"
      value={shown}
      placeholder={defaultName}
      aria-label={t("mics.name", { name: defaultName })}
      onFocus={() => {
        setDraft(stored);
        setEditing(true);
      }}
      onChange={(event) => {
        setDraft(event.target.value);
        setEditing(true);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") save();
      }}
      onBlur={() => {
        if (editing) save();
      }}
      className="min-w-0 flex-1 truncate rounded-full bg-transparent px-4 py-1 text-3xl font-semibold outline-none placeholder:text-ink focus:bg-cream focus:placeholder:text-mute"
    />
  );
}

function ChannelRow({
  channel,
  stored,
  switchedOn,
  read,
  thresholds,
  onSwitch,
  onRename,
}: {
  channel: LocalMicChannel;
  stored: string;
  switchedOn: boolean;
  /** The live level; a row without one has no meter (a closed bridge). */
  read?: (() => number | null) | undefined;
  thresholds: MicThresholds;
  onSwitch: (on: boolean) => void;
  onRename: (name: string) => void;
}) {
  const defaultName = localMicName(channel.source, "");
  const name = localMicName(channel.source, stored);
  const mic = { kind: "localMic" as const, localMicId: channel.localMicId };
  const source = read ? sourceText(thresholds.source(mic)) : null;
  return (
    <li
      className="flex items-center gap-8 rounded-card bg-surface px-8 py-5"
      data-local-mic={channel.localMicId}
    >
      <NameField
        stored={stored}
        defaultName={defaultName}
        onRename={onRename}
      />
      {read && (
        <div className="flex shrink-0 flex-col items-end gap-1">
          <LevelMeter
            read={read}
            label={t("mics.meter", { name })}
            thresholdLabel={t("mics.threshold", { name })}
            threshold={{
              mic,
              dbfs: thresholds.effectiveDbfs(mic),
              onSet: (dbfs) => {
                thresholds.setByHand(channel.localMicId, dbfs);
              },
              disabled: !thresholds.ready,
            }}
          />
          <p className="h-7 text-xl font-medium text-ink-2">{source}</p>
        </div>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={switchedOn}
        aria-label={t("mics.switch", { name })}
        onClick={() => {
          onSwitch(!switchedOn);
        }}
        className={`inline-flex min-h-14 w-36 shrink-0 cursor-pointer items-center justify-center rounded-full text-2xl font-bold transition ${
          switchedOn
            ? "bg-green text-white shadow-ledge-green"
            : "bg-surface text-ink-2 shadow-ledge-sm"
        }`}
      >
        {switchedOn ? t("mics.switchedOn") : t("mics.switchedOff")}
      </button>
    </li>
  );
}

/** How often a Phone's row looks whether its readings still arrive, ms. */
const SENDING_LOOK_MS = 250;

/** Whether `read` has a level now, looked at a few times a second. */
function useSending(read: () => number | null): boolean {
  const [sending, setSending] = useState(() => read() !== null);
  useEffect(() => {
    const look = () => {
      setSending(read() !== null);
    };
    look();
    const timer = setInterval(look, SENDING_LOOK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [read]);
  return sending;
}

/** How often a Phone's lag figures change, ms. */
const LAG_LOOK_MS = 500;

/** "Show mic lag": the Stage option, switched here too. */
function ShowMicLag() {
  const { options, change } = useStageOptions();
  return (
    <section
      className="flex items-center justify-between gap-8 rounded-card bg-surface px-8 py-5"
      data-testid="mics-show-mic-lag"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="text-3xl font-bold">{t("options.showMicLag")}</h3>
        <p className="text-2xl text-ink-2">{t("mics.showMicLag.help")}</p>
      </div>
      <SwitchControl
        name={t("options.showMicLag")}
        on={options.showMicLag}
        onSwitch={(on) => {
          change({ showMicLag: on });
        }}
      />
    </section>
  );
}

const whole = (value: number | null) =>
  value === null ? t("micLag.unknown") : String(Math.round(value));

/** A Phone's readings as the Stage receives them, in one line. */
export function phoneLagText(report: StageMicReport | undefined): string {
  if (!report || report.arrivalP50Ms === null) return t("mics.phone.lagNone");
  return t("mics.phone.lag", {
    perSecond: report.receivedPerSecond,
    p50: whole(report.arrivalP50Ms),
    p95: whole(report.arrivalP95Ms),
    max: whole(report.arrivalMaxMs),
    gap: whole(report.largestGapMs),
    late:
      report.lateShare === null
        ? t("micLag.unknown")
        : t("micDiagnostics.percent", {
            value: Math.round(report.lateShare * 100),
          }),
  });
}

/** Under a Phone's row while "Show mic lag" is on, a few times a second. */
function PhoneLag({ store, phoneId }: { store: LiveStore; phoneId: string }) {
  const look = (s: LiveStore, id: string) =>
    phoneLagText(stageMicReporter(s)?.reports().get(id));
  const [text, setText] = useState(() => look(store, phoneId));
  useEffect(() => {
    const timer = setInterval(() => {
      setText(look(store, phoneId));
    }, LAG_LOOK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [store, phoneId]);
  return (
    <p className="font-mono text-xl text-ink-2" data-phone-lag={phoneId}>
      {text}
    </p>
  );
}

const DELAY_BUTTON =
  "inline-flex min-h-14 min-w-14 cursor-pointer items-center justify-center rounded-full bg-cream px-6 text-2xl font-bold shadow-ledge-sm disabled:cursor-default disabled:opacity-45";

/** A Phone's Mic delay by hand: − and +, and the way back once set. */
function PhoneDelay({
  phoneId,
  name,
  thresholds,
}: {
  phoneId: string;
  name: string;
  thresholds: MicThresholds;
}) {
  const { ms, source } = thresholds.delay({ kind: "phone", phoneId });
  const shown = Math.round(ms);
  const from = sourceText(source);
  const step = (by: number) => {
    thresholds.setDelayByHand(phoneId, shown + by);
  };
  return (
    <div
      role="group"
      aria-label={t("micDelay.of", { name })}
      className="flex basis-full items-center gap-5 text-2xl"
      data-phone-delay={shown}
    >
      <span className="text-ink-2">{t("micDelay.label")}</span>
      <button
        type="button"
        aria-label={t("micDelay.less", { name })}
        disabled={!thresholds.ready || shown <= 0}
        onClick={() => {
          step(-MIC_DELAY.handStepMs);
        }}
        className={DELAY_BUTTON}
      >
        {t("micDelay.minus")}
      </button>
      <span className="min-w-28 text-center font-semibold tabular-nums">
        {t("micDelay.ms", { value: shown })}
      </span>
      <button
        type="button"
        aria-label={t("micDelay.more", { name })}
        disabled={!thresholds.ready || shown >= MIC_DELAY.handMaxMs}
        onClick={() => {
          step(MIC_DELAY.handStepMs);
        }}
        className={DELAY_BUTTON}
      >
        {t("micDelay.plus")}
      </button>
      <span className="text-xl font-medium text-ink-2">{from}</span>
      {source === "hand" && (
        <button
          type="button"
          aria-label={t("micDelay.resetOf", { name })}
          disabled={!thresholds.ready}
          onClick={() => {
            thresholds.setDelayByHand(phoneId, null);
          }}
          className={DELAY_BUTTON}
        >
          {t("micDelay.reset")}
        </button>
      )}
    </div>
  );
}

/**
 * A joined Phone's row: its member, the live level while its mic is on and
 * the threshold line (moved like a Local mic's), and whether the mic is on;
 * with "Show mic lag", how its readings reach the Stage under it.
 */
function PhoneRow({
  phoneId,
  name,
  avatar,
  read,
  thresholds,
  lag,
}: {
  phoneId: string;
  name: string;
  avatar: React.ReactNode;
  read: () => number | null;
  thresholds: MicThresholds;
  /** The Stage's store, to show the lag; none: not shown. */
  lag: LiveStore | null;
}) {
  const mic = { kind: "phone" as const, phoneId };
  const sending = useSending(read);
  const label = t("mics.phone", { name });
  const source = sourceText(thresholds.source(mic));
  return (
    <li
      className="flex flex-wrap items-center gap-x-8 gap-y-2 rounded-card bg-surface px-8 py-5"
      data-phone={phoneId}
    >
      <span className="flex min-w-0 flex-1 items-center gap-5">
        {avatar}
        <span className="min-w-0 truncate text-3xl font-semibold">{label}</span>
      </span>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <LevelMeter
          read={read}
          label={t("mics.meter", { name: label })}
          thresholdLabel={t("mics.threshold", { name: label })}
          threshold={{
            mic,
            dbfs: thresholds.effectiveDbfs(mic),
            onSet: (dbfs) => {
              thresholds.setByHandMic(mic, dbfs);
            },
            disabled: !thresholds.ready,
          }}
        />
        <p className="h-7 text-xl font-medium text-ink-2">{source}</p>
      </div>
      {/* A status, not a switch: the Phone turns its own mic on. */}
      <span
        className={`inline-flex min-h-14 w-36 shrink-0 items-center justify-center gap-3 text-2xl font-semibold ${
          sending ? "text-ink" : "text-ink-2"
        }`}
      >
        <span
          aria-hidden="true"
          className={`size-4 rounded-full ${sending ? "bg-green" : "bg-mute"}`}
        />
        {sending ? t("mics.phone.micOn") : t("mics.phone.micOff")}
      </span>
      <PhoneDelay phoneId={phoneId} name={label} thresholds={thresholds} />
      {lag && (
        <div className="basis-full">
          <PhoneLag store={lag} phoneId={phoneId} />
        </div>
      )}
    </li>
  );
}

const selectParty = (live: LiveState) => live.stage?.party ?? null;

/** Every joined Phone of the Party, with its meter and threshold line. */
function PhonesGroup({
  party,
  levelDbfs,
  thresholds,
  lag,
}: {
  party: PartySnapshot | null;
  levelDbfs: (phoneId: string) => number | null;
  thresholds: MicThresholds;
  /** The Stage's store while "Show mic lag" is on. */
  lag: LiveStore | null;
}) {
  const profiles = useQuery(profilesQuery).data;
  const phones = party?.phones ?? [];
  return (
    <section
      role="group"
      aria-labelledby="mics-phones"
      className="flex flex-col gap-5"
      data-testid="mics-phones"
    >
      <div className="flex items-baseline justify-between gap-6">
        <h3 id="mics-phones" className="text-3xl font-bold">
          {t("mics.group.phones")}
        </h3>
        {phones.length > 0 && (
          <p className="text-2xl text-ink-2">{t("mics.phonesHint")}</p>
        )}
      </div>
      {phones.length === 0 ? (
        <p className="text-2xl text-ink-2">{t("mics.noPhones")}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {phones.map(({ phoneId, memberId }) => {
            const member = party?.members.find((m) => m.memberId === memberId);
            const look = member ? memberLook(member, profiles) : null;
            return (
              <PhoneRow
                key={phoneId}
                phoneId={phoneId}
                name={look?.name ?? ""}
                avatar={
                  member && look ? (
                    <Avatar
                      name={look.name}
                      avatar={look.avatar}
                      colour={member.colour}
                      size={56}
                    />
                  ) : null
                }
                read={() => levelDbfs(phoneId)}
                thresholds={thresholds}
                lag={lag}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** "Calibrate this mic now" for a Local mic just switched on (#210). */
export interface CalibrateOffer {
  /** The Local mic it is for. */
  localMicId: string;
  onAccept: () => void;
  onDecline: () => void;
}

/**
 * The offer under a Local mic just switched on: the normal Calibrate mics
 * run with that Local mic alone. A suggestion: Not now leaves it switched on.
 */
function OfferRow({ offer, name }: { offer: CalibrateOffer; name: string }) {
  return (
    <li
      className="flex items-center gap-6 rounded-card bg-cream px-8 py-5"
      data-testid="mics-calibrate-offer"
    >
      <p className="min-w-0 flex-1 text-2xl font-semibold">
        {t("mics.calibrateOffer", { name })}
      </p>
      <button
        type="button"
        onClick={offer.onDecline}
        className="inline-flex min-h-14 shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface px-8 text-2xl font-bold shadow-ledge-sm"
      >
        {t("mics.calibrateOffer.notNow")}
      </button>
      <button
        type="button"
        onClick={offer.onAccept}
        className="inline-flex min-h-14 shrink-0 cursor-pointer items-center justify-center rounded-full bg-green px-10 text-2xl font-bold text-white shadow-ledge-green transition"
      >
        {t("mics.calibrateOffer.calibrate")}
      </button>
    </li>
  );
}

/** The command that sets a card to Pro Audio by hand (not for translation). */
const pactlLine = (cardName: string) =>
  `pactl set-card-profile ${cardName} pro-audio`;

/**
 * An interface of an open bridge not in Pro Audio: the profile message and
 * Switch to Pro Audio, or after a refused switch the sound settings and
 * the exact `pactl` line to copy. A setup step, so it comes first.
 */
function ProfileMessage({
  card,
  onSwitch,
}: {
  card: NotProAudio;
  onSwitch: () => void;
}) {
  const { label, profile } = card;
  return (
    <div
      className="flex flex-col gap-4 rounded-card bg-surface px-8 py-6"
      data-testid="mics-not-pro-audio"
    >
      <p role="alert" className="text-2xl font-semibold">
        {profile === ""
          ? t("mics.bridge.notProAudioNoProfile", { label })
          : t("mics.bridge.notProAudio", { label, profile })}
      </p>
      {card.switchRefused ? (
        <>
          <p className="text-2xl text-ink-2">
            {t("mics.bridge.switchRefused")}
          </p>
          <code
            aria-label={t("mics.bridge.pactlLine", { label })}
            className="block select-all overflow-x-auto rounded-card-sm bg-ink-fill px-5 py-4 font-mono text-2xl whitespace-nowrap text-white"
          >
            {pactlLine(card.cardName)}
          </code>
        </>
      ) : (
        <button
          type="button"
          aria-label={t("mics.bridge.switchInterfaceToProAudio", { label })}
          onClick={onSwitch}
          className="inline-flex min-h-14 cursor-pointer items-center justify-center self-start rounded-full bg-green px-10 text-2xl font-bold text-white shadow-ledge-green transition"
        >
          {t("mics.bridge.switchToProAudio")}
        </button>
      )}
    </div>
  );
}

/** An approved bridge's group: open or closed, with its channels. */
function BridgeGroup({
  bridge,
  kept,
  browserDevices,
  onSwitchProfile,
  onSwitch,
  onRename,
  onRelink,
  levelDbfs,
  thresholds,
  offer,
}: {
  bridge: MicBridge;
  kept: readonly LocalMic[];
  /** This browser's input devices, for "use one or the other". */
  browserDevices: readonly BrowserDevice[];
  /** Switch to Pro Audio for one of its interfaces. */
  onSwitchProfile: (deviceName: string) => void;
  onSwitch: (channel: LocalMicChannel, on: boolean) => void;
  onRename: (channel: LocalMicChannel, name: string) => void;
  onRelink: (localMicId: string, channel: LocalMicChannel) => void;
  /** A Local mic's latest level from its bridge. */
  levelDbfs: (localMicId: string) => number | null;
  thresholds: MicThresholds;
  /** "Calibrate this mic now", if offered (for any Local mic). */
  offer: CalibrateOffer | null;
}) {
  const keptById = new Map(kept.map((m) => [m.localMicId, m]));
  const channels = bridgeGroupChannels(bridge, kept);
  // Pro Audio is a setup step before calibrating: while an interface it
  // sees is in another profile, the offer waits behind the profile message
  // (a later switch could change the Stage output).
  const offerHeld = (bridge.notProAudio ?? []).length > 0;
  const notes = bridgeGroupNotes(bridge, browserDevices);
  const match = matchBridgeLocalMics(bridge, kept);
  const heading = `mics-bridge-${bridge.bridgeId}`;
  return (
    <section
      role="group"
      aria-labelledby={heading}
      className="flex flex-col gap-5"
      data-testid="mics-bridge"
    >
      <div className="flex items-baseline justify-between gap-6">
        <h3 id={heading} className="text-3xl font-bold">
          {t("mics.group.bridge", { host: bridge.hostName })}
        </h3>
        <p
          className={`text-2xl font-semibold ${bridge.open ? "text-green" : "text-ink-2"}`}
        >
          {bridge.open ? t("mics.bridge.open") : t("mics.bridge.closed")}
        </p>
      </div>
      {(bridge.notProAudio ?? []).map((card) => (
        <ProfileMessage
          key={card.deviceName}
          card={card}
          onSwitch={() => {
            onSwitchProfile(card.deviceName);
          }}
        />
      ))}
      <ForgetBridge bridge={bridge} />
      {notes.sameInterface && (
        <p className="text-2xl text-ink-2">{t("mics.bridge.sameInterface")}</p>
      )}
      {notes.twins && (
        <p className="text-2xl text-ink-2">{t("mics.bridge.twins")}</p>
      )}
      {channels.length === 0 && (
        <p className="text-2xl text-ink-2">{t("mics.bridge.noChannels")}</p>
      )}
      <ul className="flex flex-col gap-4">
        {channels.map((channel) => {
          const stored = keptById.get(channel.localMicId);
          return (
            <Fragment key={channel.localMicId}>
              <ChannelRow
                channel={channel}
                stored={stored?.name ?? ""}
                switchedOn={stored?.switchedOn ?? false}
                // A closed bridge sends nothing: its rows have no meter.
                read={
                  bridge.open ? () => levelDbfs(channel.localMicId) : undefined
                }
                thresholds={thresholds}
                onSwitch={(on) => {
                  onSwitch(channel, on);
                }}
                onRename={(name) => {
                  onRename(channel, name);
                }}
              />
              {offer?.localMicId === channel.localMicId && !offerHeld && (
                <OfferRow
                  offer={offer}
                  name={localMicName(channel.source, stored?.name ?? "")}
                />
              )}
            </Fragment>
          );
        })}
        {match.notFound.map((localMic) => (
          <NotFoundRow
            key={localMic.localMicId}
            localMic={localMic}
            newChannels={match.newChannels}
            onRelink={(channel) => {
              onRelink(localMic.localMicId, channel);
            }}
          />
        ))}
      </ul>
    </section>
  );
}

/** Bridges waiting for approval, each with its code and Approve. */
function NewBridges({
  requests,
  onApprove,
}: {
  requests: readonly BridgeRequest[];
  onApprove: (requestId: number) => void;
}) {
  return (
    <section
      role="group"
      aria-labelledby="mics-new-bridges"
      className="flex flex-col gap-5"
      data-testid="mics-new-bridges"
    >
      <h3 id="mics-new-bridges" className="text-3xl font-bold">
        {t("mics.group.newBridges")}
      </h3>
      <ul className="flex flex-col gap-4">
        {requests.map(({ requestId, hostName, code }) => (
          <li
            key={requestId}
            className="flex items-center gap-8 rounded-card bg-surface px-8 py-5"
          >
            <span className="min-w-0 flex-1 truncate text-3xl font-semibold">
              {t("mics.newBridge", { host: hostName, code })}
            </span>
            <button
              type="button"
              aria-label={t("mics.approveBridge", { host: hostName, code })}
              onClick={() => {
                onApprove(requestId);
              }}
              className="inline-flex min-h-14 shrink-0 cursor-pointer items-center justify-center rounded-full bg-green px-10 text-2xl font-bold text-white shadow-ledge-green transition"
            >
              {t("mics.approve")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A kept Local mic whose id is not present, with Find it. */
function NotFoundRow({
  localMic,
  newChannels,
  onRelink,
}: {
  localMic: LocalMic;
  newChannels: readonly LocalMicChannel[];
  onRelink: (channel: LocalMicChannel) => void;
}) {
  const [finding, setFinding] = useState(false);
  const name = localMicName(localMic.source, localMic.name);
  return (
    <li
      className="flex flex-col gap-4 rounded-card bg-surface px-8 py-5"
      data-local-mic={localMic.localMicId}
    >
      <div className="flex items-center gap-8">
        <span className="min-w-0 flex-1 truncate text-3xl font-semibold text-ink-2">
          {t("mics.notFound", { name })}
        </span>
        <button
          type="button"
          aria-expanded={finding}
          aria-label={t("mics.findIt.label", { name })}
          onClick={() => {
            setFinding(!finding);
          }}
          className="inline-flex min-h-14 shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface px-8 text-2xl font-bold shadow-ledge-sm"
        >
          {t("mics.findIt")}
        </button>
      </div>
      {finding &&
        (newChannels.length === 0 ? (
          <p className="text-2xl text-ink-2">{t("mics.findIt.none")}</p>
        ) : (
          <div
            role="group"
            aria-label={t("mics.findIt.choose", { name })}
            className="flex flex-wrap gap-4"
          >
            {newChannels.map((channel) => (
              <button
                key={channel.localMicId}
                type="button"
                onClick={() => {
                  setFinding(false);
                  onRelink(channel);
                }}
                className="inline-flex min-h-14 cursor-pointer items-center rounded-full bg-cream px-6 text-2xl font-semibold shadow-ledge-sm"
              >
                {localMicName(channel.source, "")}
              </button>
            ))}
          </div>
        ))}
    </li>
  );
}

/**
 * Why this browser cannot read its microphones, with the next step; a
 * refusal of no known kind gets the general line.
 */
function unavailableNotice(cause: UnavailableCause | undefined): string {
  switch (cause) {
    case "insecureContext":
      return t("mics.unavailable.insecureContext");
    case "noMediaDevices":
      return t("mics.unavailable.noMediaDevices");
    case "permissionDenied":
      return t("mics.unavailable.permissionDenied");
    case "noDevice":
      return t("mics.noDevices");
    case undefined:
      return t("mics.unavailable");
  }
}

export function MicsScreen() {
  const {
    capture,
    snapshot,
    stageBrowser,
    kept,
    setMicsScreenOpen,
    setSwitchedOn,
    bridges,
    approveBridge,
    switchBridgeToProAudio,
    match,
    rename,
    relink,
    bridgeLevelDbfs,
    phoneLevelDbfs,
  } = useLocalMics();

  const { store } = useStageFrame();
  const party = useLive(selectParty, store);
  const { options } = useStageOptions();
  const thresholds = useMicThresholds(store);
  // The Local mic last switched on here is offered "Calibrate this mic now".
  const [offered, setOffered] = useState<string | null>(null);
  const switchChannel = (channel: LocalMicChannel, on: boolean) => {
    setSwitchedOn(channel, on);
    if (on) setOffered(channel.localMicId);
    else if (offered === channel.localMicId) setOffered(null);
  };
  const offer: CalibrateOffer | null =
    offered === null
      ? null
      : {
          localMicId: offered,
          onAccept: () => {
            setOffered(null);
            store.send({ type: "calibrateLocalMicNow", localMicId: offered });
          },
          onDecline: () => {
            setOffered(null);
          },
        };
  // ←/→ on a focused threshold line move it 1 dB; elsewhere they move the focus.
  const nudge = (stepDb: number) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    const { thresholdMic: localMicId, thresholdPhone: phoneId } =
      active.dataset;
    const mic: MicKey | null =
      localMicId !== undefined
        ? { kind: "localMic", localMicId }
        : phoneId !== undefined
          ? { kind: "phone", phoneId }
          : null;
    if (mic === null) return false;
    if (thresholds.ready) thresholds.nudgeMic(mic, stepDb);
    return true;
  };
  useStageKeys({
    ArrowLeft: () => nudge(-1),
    ArrowRight: () => nudge(1),
  });

  useEffect(() => {
    setMicsScreenOpen(true);
    return () => {
      setMicsScreenOpen(false);
    };
  }, [setMicsScreenOpen]);

  const keptById = new Map(kept.map((m) => [m.localMicId, m]));
  const channels = micsScreenOrder(
    snapshot.devices.flatMap((device) => {
      const count = snapshot.open.get(device.deviceId);
      return count === undefined
        ? []
        : browserChannels(stageBrowser, device, count);
    }),
  );

  let notice: string | null = null;
  if (snapshot.status === "unavailable")
    notice = unavailableNotice(snapshot.unavailableCause);
  else if (snapshot.status === "needsPermission")
    notice = t("mics.allowMicrophone");
  else if (snapshot.status === "ready" && snapshot.devices.length === 0)
    notice = t("mics.noDevices");

  return (
    <div className="flex flex-col gap-10">
      <PhonesGroup
        party={party}
        levelDbfs={phoneLevelDbfs}
        thresholds={thresholds}
        lag={options.showMicLag ? store : null}
      />
      <section
        role="group"
        aria-labelledby="mics-this-browser"
        className="flex flex-col gap-5"
        data-testid="mics-this-browser"
      >
        <div className="flex items-baseline justify-between gap-6">
          <h3 id="mics-this-browser" className="text-3xl font-bold">
            {t("mics.group.thisBrowser")}
          </h3>
          <p className="text-2xl text-ink-2">{t("mics.bridgeHint")}</p>
        </div>
        {notice !== null && <p className="text-2xl text-ink-2">{notice}</p>}
        <ul className="flex flex-col gap-4">
          {channels.map((channel) => {
            const stored = keptById.get(channel.localMicId);
            const { deviceId, channel: number } = channel.source;
            return (
              <Fragment key={channel.localMicId}>
                <ChannelRow
                  channel={channel}
                  stored={stored?.name ?? ""}
                  switchedOn={stored?.switchedOn ?? false}
                  read={() => capture?.levelDbfs(deviceId, number) ?? null}
                  thresholds={thresholds}
                  onSwitch={(on) => {
                    switchChannel(channel, on);
                  }}
                  onRename={(name) => {
                    rename(channel, name);
                  }}
                />
                {offer?.localMicId === channel.localMicId && (
                  <OfferRow
                    offer={offer}
                    name={localMicName(channel.source, stored?.name ?? "")}
                  />
                )}
              </Fragment>
            );
          })}
          {match.notFound.map((localMic) => (
            <NotFoundRow
              key={localMic.localMicId}
              localMic={localMic}
              newChannels={micsScreenOrder(match.newChannels)}
              onRelink={(channel) => {
                relink(localMic.localMicId, channel);
              }}
            />
          ))}
        </ul>
      </section>
      {bridges.bridges.map((bridge) => (
        <BridgeGroup
          key={bridge.bridgeId}
          bridge={bridge}
          kept={kept}
          browserDevices={snapshot.devices}
          onSwitchProfile={(deviceName) => {
            switchBridgeToProAudio(bridge.bridgeId, deviceName);
          }}
          onSwitch={switchChannel}
          onRename={rename}
          onRelink={relink}
          levelDbfs={bridgeLevelDbfs}
          thresholds={thresholds}
          offer={offer}
        />
      ))}
      {bridges.requests.length > 0 && (
        <NewBridges requests={bridges.requests} onApprove={approveBridge} />
      )}
      <AddMicBridge />
      {/* A tool for finding a fault, so it comes after the Mics themselves. */}
      <ShowMicLag />
    </div>
  );
}
