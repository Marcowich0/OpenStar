// Backstage's Sound check: what was three Menu entries (Mics, Calibrate mics,
// Check A/V sync) as three steps in the order they are done, above the Mics
// screen itself (`mics/MicsScreen.tsx`). Calibrate mics and Check A/V sync
// are still the server's shared overlays; when one ends, the Stage comes back
// here (`StageFrame.tsx`).

import type { IconName } from "../icons/icons";
import { t } from "../i18n/t";
import { MicsScreen } from "../mics/MicsScreen";
import { useStageFrame } from "../stage/frame/stageFrameContext";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";

function Step({
  number,
  icon,
  title,
  help,
  action,
}: {
  number: number;
  icon: IconName;
  title: string;
  help: string;
  action?: { label: string; onPress: () => void } | undefined;
}) {
  return (
    <li className="flex min-h-64 flex-col gap-2 rounded-card bg-surface p-7 shadow-ledge">
      <div className="flex items-center gap-4">
        <span className="inline-flex size-14 shrink-0 items-center justify-center rounded-full bg-green text-3xl font-bold text-white">
          {t("backstage.count", { count: number })}
        </span>
        <h3 className="grow text-[34px] leading-tight font-bold">{title}</h3>
        <Icon name={icon} className="size-9 text-mute" />
      </div>
      <p className="text-2xl text-ink-2">{help}</p>
      {action === undefined ? null : (
        <div className="mt-auto pt-2">
          <Button fill="cream" size="small" onPress={action.onPress}>
            {action.label}
          </Button>
        </div>
      )}
    </li>
  );
}

export function SoundCheck() {
  const { openOverlay } = useStageFrame();
  return (
    <div className="flex flex-col gap-8">
      <ol
        aria-label={t("backstage.soundCheck.steps")}
        className="grid grid-cols-3 gap-7"
      >
        <Step
          number={1}
          icon="mic"
          title={t("stage.overlay.mics")}
          help={t("backstage.soundCheck.mics")}
        />
        <Step
          number={2}
          icon="timing"
          title={t("stage.overlay.calibrateMics")}
          help={t("backstage.soundCheck.calibrate")}
          action={{
            label: t("stage.overlay.calibrateMics"),
            onPress: () => {
              openOverlay("calibrateMics");
            },
          }}
        />
        <Step
          number={3}
          icon="tv"
          title={t("stage.overlay.avSync")}
          help={t("backstage.soundCheck.avSync")}
          action={{
            label: t("stage.overlay.avSync"),
            onPress: () => {
              openOverlay("avSync");
            },
          }}
        />
      </ol>
      <MicsScreen />
    </div>
  );
}
