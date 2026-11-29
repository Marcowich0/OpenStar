// What each overlay shows, and the overlay itself: a veil over the whole
// screen and a cream modal (44 px radius) in the reference frame, or, for a
// page (Downloads), cream over the whole reference frame. Songs,
// Queue and People are `../overlays/`. Mics is `mics/MicsScreen.tsx`,
// Calibrate mics `calibration/StageCalibration.tsx`, Check A/V sync
// `avSync/StageAvSync.tsx`, Downloads `../overlays/DownloadsOverlay.tsx` (the
// Admin area's Downloads section), Options `stageOptions/OptionsScreen.tsx`.
// The Song detail is `../overlays/SongDetailOverlay.tsx`. The veil and the
// close button are `data-stage-back`: they sound `back` (`../sound/`).

import { useId, useRef, type ComponentType } from "react";

import { t, type MessageKey } from "../../i18n/t";
import { StageAvSync } from "../../avSync/StageAvSync";
import { StageCalibration } from "../../calibration/StageCalibration";
import { MicsScreen } from "../../mics/MicsScreen";
import { OptionsScreen } from "../../stageOptions/OptionsScreen";
import { useExitGhost } from "../../ui/exitGhost";
import { Icon } from "../../ui/Icon";
import { DownloadsOverlay } from "../overlays/DownloadsOverlay";
import { PeopleOverlay } from "../overlays/PeopleOverlay";
import { QueueOverlay } from "../overlays/QueueOverlay";
import { SongDetailOverlay } from "../overlays/SongDetailOverlay";
import { SongsOverlay } from "../overlays/SongsOverlay";
import type { OverlayId } from "./overlayIds";
import { ReferenceBox } from "./ReferenceBox";
import { StageLayer, useStageFrame } from "./stageFrameContext";

export interface OverlayDefinition {
  title: MessageKey;
  component: ComponentType;
  /**
   * A page rather than a modal: it fills the whole reference frame, for a
   * screen with more on it than a modal holds (Downloads, Marc asked for it
   * 2026-11-29). It is still an overlay, so `/stage` stays open under it.
   */
  page?: boolean;
}

export const OVERLAYS: Record<OverlayId, OverlayDefinition> = {
  songs: { title: "stage.overlay.songs", component: SongsOverlay },
  queue: { title: "stage.overlay.queue", component: QueueOverlay },
  people: { title: "stage.overlay.people", component: PeopleOverlay },
  mics: { title: "stage.overlay.mics", component: MicsScreen },
  calibrateMics: {
    title: "stage.overlay.calibrateMics",
    component: StageCalibration,
  },
  avSync: { title: "stage.overlay.avSync", component: StageAvSync },
  downloads: {
    title: "stage.overlay.downloads",
    component: DownloadsOverlay,
    page: true,
  },
  options: { title: "stage.overlay.options", component: OptionsScreen },
  songDetail: {
    title: "stage.overlay.songDetail",
    component: SongDetailOverlay,
  },
};

/**
 * The open overlay: veil, modal, heading and close control. It springs in,
 * and its ghost springs out when it closes (`exitGhost.ts`, #260).
 */
export function StageOverlay({ id }: { id: OverlayId }) {
  const { closeOverlay } = useStageFrame();
  const headingId = useId();
  const { title, component: Content, page = false } = OVERLAYS[id];
  const root = useRef<HTMLDivElement>(null);
  useExitGhost(root);
  return (
    <div ref={root} className="absolute inset-0 z-overlay" data-overlay={id}>
      <div
        aria-hidden="true"
        data-testid="overlay-veil"
        data-stage-back
        className="absolute inset-0 animate-fade-in bg-veil in-data-leaving:animate-veil-out"
        onClick={closeOverlay}
      />
      <ReferenceBox passThrough>
        <StageLayer
          onDismiss={closeOverlay}
          role="dialog"
          aria-modal
          aria-labelledby={headingId}
          className={
            page
              ? "pointer-events-auto absolute inset-0 flex animate-overlay-in flex-col gap-6 overflow-auto bg-cream px-16 py-10 text-ink in-data-leaving:animate-overlay-out"
              : "pointer-events-auto absolute top-1/2 left-1/2 flex max-h-[960px] w-[1300px] -translate-x-1/2 -translate-y-1/2 animate-overlay-in flex-col gap-6 overflow-auto rounded-card bg-cream p-9 text-ink shadow-ledge-lg in-data-leaving:animate-overlay-out"
          }
        >
          <div className="flex items-center justify-between gap-6">
            <h2
              id={headingId}
              className={page ? "text-5xl font-bold" : "text-4xl font-bold"}
            >
              {t(title)}
            </h2>
            <button
              type="button"
              aria-label={t("stage.overlay.close")}
              data-stage-back
              onClick={closeOverlay}
              className="inline-flex size-16 cursor-pointer items-center justify-center rounded-full bg-surface shadow-ledge-sm"
            >
              <Icon name="close" className="size-8" />
            </button>
          </div>
          <Content />
        </StageLayer>
      </ReferenceBox>
    </div>
  );
}
