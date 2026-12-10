// The small pill row in the top right: Queue 4 · People 6 (live counts) and,
// on the song browser and the Line-up, Backstage. Backstage holds everything
// else the Stage computer reaches (Marc asked, 2026-11-30, that nothing needs
// an address typed; and, 2026-12-10, for one place rather than a Menu and an
// Admin area): Songs and their fixes, Download songs, Sound check, Profiles
// and Options (`backstage/BackstageShell.tsx`). Its badge counts the Library
// files that were rejected. Songs are added on the song browser (the
// Line-up's ◀ Song browser, or `H`, reaches it).

import { CountBadge, useNeedsALook } from "../../backstage/BackstageShell";
import { t } from "../../i18n/t";
import type { LiveState } from "../../live/liveState";
import { useLive } from "../../live/useLive";
import { Icon } from "../../ui/Icon";
import { useStageFrame } from "./stageFrameContext";

const selectParty = (live: LiveState) => live.stage?.party ?? null;

const PILL =
  "inline-flex min-h-14 cursor-pointer items-center rounded-full bg-surface px-7 text-2xl font-semibold text-ink shadow-ledge-sm";

export function PillRow({ setup }: { setup: boolean }) {
  const { store, openOverlay } = useStageFrame();
  const party = useLive(selectParty, store);
  const needsALook = useNeedsALook();
  return (
    <nav
      aria-label={t("stage.pills")}
      className="pointer-events-auto absolute top-12 right-12 flex items-center gap-4"
      data-testid="pill-row"
    >
      <button
        type="button"
        className={PILL}
        onClick={() => {
          openOverlay("queue");
        }}
      >
        {t("stage.pill.queue", { count: party?.queue.length ?? 0 })}
      </button>
      <button
        type="button"
        className={PILL}
        onClick={() => {
          openOverlay("people");
        }}
      >
        {t("stage.pill.people", { count: party?.members.length ?? 0 })}
      </button>
      {setup && (
        <button
          type="button"
          className={`${PILL} gap-3 bg-ink-fill! text-white! shadow-ledge-ink!`}
          onClick={() => {
            openOverlay("backstage");
          }}
        >
          <Icon name="settings" className="size-7" />
          {t("backstage.title")}
          <CountBadge count={needsALook} />
        </button>
      )}
    </nav>
  );
}
