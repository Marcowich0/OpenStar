// The small pill row in the top right: on the song browser Download songs
// (the Downloads page, in place), then Queue 4 · People 6 (live counts) and,
// on the song browser and the Line-up, Menu. The Menu holds everything else
// the Stage computer reaches (Marc asked, 2026-11-30, that nothing needs an
// address typed): Download songs, the Admin area (Songs and their timing,
// Library problems, Profiles), and the Stage's own setup. Songs are added
// on the song browser (the Line-up's ◀ Song browser, or `H`, reaches it).

import { useState } from "react";

import { useOpenAdmin } from "../../adminEntry";
import { t, type MessageKey } from "../../i18n/t";
import type { LiveState } from "../../live/liveState";
import { useLive } from "../../live/useLive";
import type { OverlayId } from "./overlayIds";
import { StagePickList, StagePickListEntry } from "./StagePickList";
import { useStageFrame } from "./stageFrameContext";

const selectParty = (live: LiveState) => live.stage?.party ?? null;

const PILL =
  "inline-flex min-h-14 cursor-pointer items-center rounded-full bg-surface px-7 text-2xl font-semibold text-ink shadow-ledge-sm";

/** An overlay the Menu opens in place, or the Admin area it opens in this tab. */
type MenuEntry = readonly [OverlayId | "admin", MessageKey];

const MENU_ENTRIES = [
  // Marc asked for Downloads on the Stage (2026-11-27): an overlay, so the
  // live Party keeps its Stage while songs download.
  ["downloads", "stage.overlay.downloads"],
  // The rest of the Admin area, in this tab (`adminEntry.ts`).
  ["admin", "stage.menu.admin"],
  ["mics", "stage.overlay.mics"],
  ["calibrateMics", "stage.overlay.calibrateMics"],
  ["avSync", "stage.overlay.avSync"],
  ["options", "stage.overlay.options"],
] as const satisfies readonly MenuEntry[];

export function PillRow({ setup }: { setup: boolean }) {
  const { store, scene, openOverlay } = useStageFrame();
  const openAdmin = useOpenAdmin();
  const party = useLive(selectParty, store);
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <nav
      aria-label={t("stage.pills")}
      className="pointer-events-auto absolute top-12 right-12 flex items-center gap-4"
      data-testid="pill-row"
    >
      {scene === "songBrowser" && (
        <button
          type="button"
          className={PILL}
          onClick={() => {
            openOverlay("downloads");
          }}
        >
          {t("stage.overlay.downloads")}
        </button>
      )}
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
        <span className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className={PILL}
            onClick={() => {
              setMenuOpen(true);
            }}
          >
            {t("stage.pill.menu")}
          </button>
          {menuOpen && (
            <StagePickList
              aria-label={t("stage.menu")}
              onClose={() => {
                setMenuOpen(false);
              }}
              className="top-full right-0 mt-4"
            >
              {MENU_ENTRIES.map(([id, label]) => (
                <StagePickListEntry
                  key={id}
                  onPick={() => {
                    setMenuOpen(false);
                    if (id === "admin") openAdmin({ kind: "home" });
                    else openOverlay(id);
                  }}
                >
                  {t(label)}
                </StagePickListEntry>
              ))}
            </StagePickList>
          )}
        </span>
      )}
    </nav>
  );
}
