// The pause menu (#217, v1 spec #55 "Pause menu"): a veil of ink at 55 % over
// the frozen sing screen and a white card headed "Paused". Resume (green, the
// default focus) runs the 3-2-1 countdown; Restart, Skip and End need a hold.
// Esc on the menu resumes: the menu is a Stage layer, and Esc dismisses the
// top layer. "How to read the screen" opens the sing screen's legend (#258)
// above the menu. The sing scene shows it whenever the Song is paused, whoever
// paused it, and sends each choice through the server like any Remote.
// Fix the timing (a hold, as it stops the Song) opens the Song's Timing
// editor in this tab (`adminEntry.ts`): the Stage leaves, the server stops
// the Song, and its Request waits at the head to be sung again once fixed.

import { useId, useState } from "react";

import { t } from "../../../i18n/t";
import { Button } from "../../../ui/Button";
import { HoldButton } from "../../../ui/HoldButton";
import { Icon } from "../../../ui/Icon";
import { ReferenceBox } from "../../frame/ReferenceBox";
import { StageLayer } from "../../frame/stageFrameContext";
import { ByInput } from "../../input/KeyHint";
import { ScreenLegend } from "./ScreenLegend";

export type PauseMenuControl = "resume" | "restart" | "skip" | "end";

export function PauseMenu({
  onControl,
  onFixTiming,
}: {
  onControl: (control: PauseMenuControl) => void;
  /** Opens the Song's Timing editor; no button without it. */
  onFixTiming?: () => void;
}) {
  const titleId = useId();
  // The "How to read the screen" card, a layer above the menu: Esc there
  // closes only the card, and nothing is sent, so the Song stays paused.
  const [legend, setLegend] = useState(false);
  return (
    <StageLayer
      onDismiss={() => {
        onControl("resume");
      }}
      role="dialog"
      aria-modal
      aria-labelledby={titleId}
      className="absolute inset-0 bg-ink-fill/55"
    >
      <ReferenceBox>
        <div className="flex h-full items-center justify-center">
          <div
            data-testid="pause-menu"
            className="flex w-[620px] flex-col gap-6 rounded-card bg-surface px-14 pt-12 pb-14 text-ink shadow-ledge-lg"
          >
            <h2 id={titleId} className="text-center text-6xl font-bold">
              {t("stage.pause.title")}
            </h2>
            <div data-stage-default className="flex flex-col">
              <Button
                fill="green"
                className="w-full"
                onPress={() => {
                  onControl("resume");
                }}
              >
                <Icon name="play" />
                {t("stage.pause.resume")}
              </Button>
            </div>
            <HoldButton
              className="w-full"
              onHold={() => {
                onControl("restart");
              }}
            >
              <Icon name="restart" />
              {t("stage.pause.restart")}
            </HoldButton>
            <HoldButton
              className="w-full"
              onHold={() => {
                onControl("skip");
              }}
            >
              <Icon name="skip" />
              {t("stage.pause.skip")}
            </HoldButton>
            <HoldButton
              fill="red"
              className="w-full"
              onHold={() => {
                onControl("end");
              }}
            >
              <Icon name="stop" />
              {t("stage.pause.end")}
            </HoldButton>
            {onFixTiming && (
              <HoldButton className="w-full" onHold={onFixTiming}>
                <Icon name="timing" />
                {t("stage.pause.fixTiming")}
              </HoldButton>
            )}
            <Button
              className="w-full"
              onPress={() => {
                setLegend(true);
              }}
            >
              <Icon name="music" />
              {t("stage.pause.legend")}
            </Button>
            <p className="text-center text-xl text-ink-2">
              <ByInput
                keys={t(
                  onFixTiming ? "stage.pause.hintFix" : "stage.pause.hint",
                )}
                pad={t(
                  onFixTiming
                    ? "stage.pause.hintFix.pad"
                    : "stage.pause.hint.pad",
                )}
              />
              {onFixTiming && (
                <>
                  <br />
                  {t("stage.pause.fixTimingHint")}
                </>
              )}
            </p>
          </div>
        </div>
      </ReferenceBox>
      {legend && (
        <ScreenLegend
          onClose={() => {
            setLegend(false);
          }}
        />
      )}
    </StageLayer>
  );
}
