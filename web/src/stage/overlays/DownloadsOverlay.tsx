// The Downloads page on the Stage (Backstage › Download songs): the Admin
// area's Downloads page (`admin/Downloads.tsx`), full screen. Marc asked for
// Downloads on the Stage (2026-11-27): the Stage computer is sometimes a
// desktop with a keyboard and mouse, sometimes a TV; and for a page rather
// than a modal (2026-11-29). It is an overlay that fills the reference frame
// (`page` in `../frame/overlays.tsx`), so `/stage` is still never navigated
// away from and the live Party keeps running. Starting a Download stays
// guarded: the page's own guarded-action flow opens the Admin PIN pad, and
// the server decides.
//
// The page is drawn larger (`zoom`), so its admin-sized text reads at Stage
// scale; at that zoom it is wide enough to set its filters beside its
// results. The one focus ring moves over its buttons and its USDB search
// box with the arrows and the mouse; in the box the keys are the box's
// (`isTextField`), and ↓ or ↑ leaves it. The video picker and the Admin PIN
// pad are dialogs above the frame and take their own keys. A USDB setup
// problem shows one friendly line, its variable names folded "For the owner".

import "./downloadsOverlay.css";

import { useRef } from "react";

import { Downloads } from "../../admin/Downloads";
import { focusablesIn, isTextField } from "../frame/focusables";
import { useStageFrame, useStageKeys } from "../frame/stageFrameContext";

/** The reference frame's width less the page's padding, as about 1300 CSS px. */
const STAGE_ZOOM = 1.38;

/**
 * Moves the focus out of the search box in `root` to the layer's next (or
 * previous) focusable; `false` when the focus is not in a text field there.
 */
function leaveField(root: HTMLElement | null, step: 1 | -1): boolean {
  const active = document.activeElement;
  if (!root || !isTextField(active) || !root.contains(active)) return false;
  const layer = root.closest("[data-stage-layer]") ?? root;
  // The box's own clear button is passed over: ↓ goes on to what is below.
  const box = active?.closest("[data-search-box]") ?? null;
  const all = focusablesIn(layer).filter(
    (element) => element === active || box === null || !box.contains(element),
  );
  const at = all.findIndex((element) => element === active);
  all[at + step]?.focus({ preventScroll: true });
  return true;
}

export function DownloadsOverlay() {
  const { store } = useStageFrame();
  const rootRef = useRef<HTMLDivElement>(null);
  useStageKeys({
    ArrowDown: () => leaveField(rootRef.current, 1),
    ArrowUp: () => leaveField(rootRef.current, -1),
  });

  return (
    <div
      ref={rootRef}
      data-downloads-overlay=""
      style={{ zoom: STAGE_ZOOM }}
      onFocus={(event) => {
        // The frame moves the focus without scrolling; the overlay scrolls.
        // (jsdom has no scrollIntoView.)
        const target: Partial<Pick<HTMLElement, "scrollIntoView">> =
          event.target;
        target.scrollIntoView?.({ block: "nearest" });
      }}
    >
      <Downloads store={store} showTitle={false} foldOwnerDetail />
    </div>
  );
}
