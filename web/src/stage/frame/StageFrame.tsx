// The `/stage` shell ("Big moments", v1 spec #55): no navigation chrome, one
// full-screen scene for the current Stage state, the pill row, the overlays,
// and the keyboard and mouse driving one focus ring.
//
// Keys, in order: the top layer's (and global) `useStageKeys` bindings, then
// the frame's own: Esc dismisses the top layer (a pick list before an
// overlay), the arrows move the focus (`focusMove.ts`), Enter picks the
// focused element, `S`/`Q`/`P` toggle the Songs, Queue and People overlays.
// A TV remote's Back (`BrowserBack`, `GoBack`, and Backspace outside a text
// field) is Esc, its Play/Pause is Space (`remoteKeys.ts`), for bindings and
// the frame alike.
// `H` (`BrowseToggle.tsx`) leaves the head's waiting Line-up for the song
// browser and comes back to it, like the Line-up's ◀ Song browser pill and the
// song browser's Up next banner; it acts only in the scene layer and never
// in a text field. Esc on the Line-up and on the results (their own
// bindings) goes to the song browser too: it is where the Stage rests. That
// choice is the Stage's own: the server still says which scene it is, and
// the Line-up comes back by itself once the head changes (`browsedScene` in
// `scenes.ts`).
// Buttons pick themselves on Enter; hold buttons (`ui/HoldButton`) take Enter
// key down and up for the hold. While the focus is in a dialog outside the
// frame (react-aria's modals), the frame leaves every key to it. Toasts (`../toasts/StageToasts.tsx`) lie
// above every scene and overlay and take no focus.

import "./stageFrame.css";

import { useEffect, useMemo, useRef, useState } from "react";

import type { RequestId } from "../../generated/RequestId";
import type { SongSummary } from "../../generated/SongSummary";
import type { LiveState } from "../../live/liveState";
import type { LiveStore } from "../../live/liveStore";
import { liveStore, useLive } from "../../live/useLive";
import {
  FOCUSABLE,
  focusDefault,
  focusablesIn,
  isTextField,
} from "./focusables";
import { nextFocus, type FocusDirection } from "./focusMove";
import { isBrowserBack, stageKey } from "./remoteKeys";
import { OVERLAY_KEYS, isBackstage, type OverlayId } from "./overlayIds";
import { StageOverlay } from "./overlays";
import { BrowseToggle } from "./BrowseToggle";
import { PillRow } from "./PillRow";
import { StageToasts } from "../toasts/StageToasts";
import { SongSearchProvider } from "../search/songSearch";
import { StageVolume } from "../volume/StageVolume";
import { ReferenceBox } from "./ReferenceBox";
import { SCENES, type SceneDefinition } from "./sceneComponents";
import { SCENE_RULES, browsedScene, pickScene, type SceneId } from "./scenes";
import {
  FrameContext,
  LayerContext,
  SCENE_LAYER,
  type FrameInternals,
  type StageFrameApi,
} from "./stageFrameContext";

const ARROWS: Readonly<Record<string, FocusDirection>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

const selectStage = (live: LiveState) => live.stage;
const selectAvSync = (live: LiveState) => live.avSync;
const selectCalibrating = (live: LiveState) => live.calibration !== null;

function reloadAsStage() {
  window.location.reload();
}

export interface StageFrameProps {
  store?: LiveStore;
  /** Makes this browser the Stage again; reloading opens `/ws/stage` anew. */
  takeStageBack?: () => void;
  /** Tests only: other scene components, and another scene choice. */
  scenes?: Record<SceneId, SceneDefinition>;
  chooseScene?: typeof pickScene;
}

export function StageFrame({
  store = liveStore(),
  takeStageBack = reloadAsStage,
  scenes = SCENES,
  chooseScene = pickScene,
}: StageFrameProps) {
  const stage = useLive(selectStage, store);
  const serverScene = chooseScene(stage);
  const head = stage?.party?.head ?? null;
  // The song browser over the head's waiting Line-up, while it holds.
  const [browsingHead, setBrowsingHead] = useState<RequestId | null>(null);
  // The song browser's + Queue asked to stay when its Request becomes the head.
  const [staying, setStaying] = useState(false);
  // The results' ◀ Song browser closed them: the next head's Line-up, if
  // the Queue holds one, opens browsed over like + Queue's.
  const [leavingResults, setLeavingResults] = useState(false);
  const shown = browsedScene(
    serverScene,
    stage,
    browsingHead,
    staying || leavingResults,
  );
  if (shown.browsing !== browsingHead) setBrowsingHead(shown.browsing);
  // Used once the results have closed, whatever came next.
  if (leavingResults && serverScene !== "results") setLeavingResults(false);
  // Used once that head is browsed over; a Song or results end it too.
  if (
    staying &&
    (shown.browsing !== null ||
      (serverScene !== "songBrowser" && serverScene !== "lineUp"))
  ) {
    setStaying(false);
  }
  const { scene, browsing } = shown;
  const rules = SCENE_RULES[scene];
  const [overlay, setOverlay] = useState<OverlayId | null>(null);
  const [songDetail, setSongDetail] = useState<SongSummary | null>(null);
  const [fixSong, setFixSong] = useState<SongSummary | null>(null);
  // The Backstage section Check A/V sync or Calibrate mics was started
  // from: it shows again when the check or the run ends.
  const [returnTo, setReturnTo] = useState<OverlayId | null>(null);
  // A scene that refuses overlays (a Song plays) closes the open one.
  if (!rules.overlays && overlay !== null) setOverlay(null);
  // Check A/V sync (#163) shows while the server says it runs, whoever
  // started it; Backstage only asks the server to start it.
  const avSync = useLive(selectAvSync, store);
  const [shownAvSync, setShownAvSync] = useState(false);
  if (avSync !== shownAvSync) {
    setShownAvSync(avSync);
    if (avSync && rules.overlays) {
      setReturnTo(isBackstage(overlay) ? overlay : null);
      setOverlay("avSync");
    } else if (!avSync && overlay === "avSync") setOverlay(returnTo);
  }
  // Calibrate mics (#170) likewise shows while the server holds its run.
  const calibrating = useLive(selectCalibrating, store);
  const [shownCalibrating, setShownCalibrating] = useState(false);
  if (calibrating !== shownCalibrating) {
    setShownCalibrating(calibrating);
    if (calibrating && rules.overlays) {
      setReturnTo(isBackstage(overlay) ? overlay : null);
      setOverlay("calibrateMics");
    } else if (!calibrating && overlay === "calibrateMics")
      setOverlay(returnTo);
  }

  const frameRef = useRef<HTMLDivElement>(null);
  const layersRef = useRef<FrameInternals["layersRef"]["current"]>([]);
  const keysRef = useRef<FrameInternals["keysRef"]["current"]>([]);

  const allowOverlays = rules.overlays;
  const api = useMemo<StageFrameApi>(() => {
    // Leaving an overlay the server holds ends it for every browser.
    const endShared = (open: OverlayId | null) => {
      if (open === "avSync") store.send({ type: "endAvSync" });
      if (open === "calibrateMics") store.send({ type: "endCalibration" });
    };
    return {
      scene,
      overlay,
      openOverlay: (id) => {
        if (!allowOverlays) return;
        if (id === "avSync") {
          store.send({ type: "startAvSync" });
          return;
        }
        if (id === "calibrateMics") {
          store.send({ type: "openCalibration" });
          return;
        }
        endShared(overlay);
        setFixSong(null);
        setOverlay(id);
      },
      songDetail: overlay === "songDetail" ? songDetail : null,
      openSongDetail: (song) => {
        if (!allowOverlays) return;
        endShared(overlay);
        setSongDetail(song);
        setOverlay("songDetail");
      },
      fixSong: overlay === "songs" ? fixSong : null,
      openSongFix: (song) => {
        if (!allowOverlays) return;
        endShared(overlay);
        setFixSong(song);
        setOverlay("songs");
      },
      closeOverlay: () => {
        // Done, Cancel, Esc or the close button ends the check or the run
        // for every browser.
        endShared(overlay);
        // A check or a run started from Backstage goes back to it.
        setOverlay(
          overlay === "avSync" || overlay === "calibrateMics" ? returnTo : null,
        );
      },
      browsing,
      browseSongs: () => {
        if (serverScene === "lineUp" && head !== null) setBrowsingHead(head);
      },
      backToLineUp: () => {
        setBrowsingHead(null);
      },
      stayOnSongBrowser: setStaying,
      browseAfterResults: () => {
        if (serverScene === "results") setLeavingResults(true);
      },
      store,
      takeStageBack,
    };
  }, [
    scene,
    overlay,
    songDetail,
    fixSong,
    returnTo,
    allowOverlays,
    browsing,
    serverScene,
    head,
    store,
    takeStageBack,
    setBrowsingHead,
    setStaying,
    setLeavingResults,
  ]);
  const internals = useMemo<FrameInternals>(
    () => ({ api, layersRef, keysRef }),
    [api],
  );

  // The top layer's element: the last opened pick list or overlay, or the scene.
  const topRoot = (): Element | null => {
    const top = layersRef.current.at(-1)?.id ?? SCENE_LAYER;
    const roots = frameRef.current?.querySelectorAll("[data-stage-layer]");
    return (
      [...(roots ?? [])].find(
        (root) => root.getAttribute("data-stage-layer") === top,
      ) ?? null
    );
  };

  // A new scene starts with its default focus.
  useEffect(() => {
    const root = frameRef.current?.querySelector(
      `[data-stage-layer="${SCENE_LAYER}"]`,
    );
    if (root && layersRef.current.length === 0) focusDefault(root);
  }, [scene]);

  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  });

  useEffect(() => {
    function moveFocus(direction: FocusDirection) {
      const root = topRoot();
      if (!root) return;
      const current = document.activeElement;
      if (!(current instanceof HTMLElement) || !root.contains(current)) {
        focusDefault(root);
        return;
      }
      const candidates = focusablesIn(root)
        .filter((element) => element !== current)
        .map((element) => ({
          id: element,
          rect: element.getBoundingClientRect(),
        }));
      const next = nextFocus(
        current.getBoundingClientRect(),
        candidates,
        direction,
      );
      next?.focus({ preventScroll: true });
    }

    function runBindings(event: KeyboardEvent, key: string): boolean {
      const top = layersRef.current.at(-1)?.id ?? SCENE_LAYER;
      const names =
        key.length === 1 ? [key, key.toLowerCase(), key.toUpperCase()] : [key];
      for (const registration of [...keysRef.current].reverse()) {
        if (!registration.global && registration.layer !== top) continue;
        const bindings = registration.bindings.current;
        const name = names.find((n) => n in bindings);
        const handler = name === undefined ? undefined : bindings[name];
        if (handler && handler(event) !== false) return true;
      }
      return false;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      // The browser's own Back never leaves the Stage, wherever the focus is.
      if (isBrowserBack(event.key)) event.preventDefault();
      // A dialog above the frame, portalled outside it (the Downloads
      // overlay's video picker, the Admin PIN pad), takes its own keys.
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        focused !== document.body &&
        !frameRef.current?.contains(focused)
      ) {
        return;
      }
      // A TV remote's Back and Play/Pause act as Esc and Space.
      const key = stageKey(event.key, isTextField(focused));
      if (runBindings(event, key)) {
        event.preventDefault();
        return;
      }
      const frame = apiRef.current;
      if (key === "Escape") {
        const top = layersRef.current.at(-1);
        if (top) {
          event.preventDefault();
          top.dismiss();
        }
        return;
      }
      const active = document.activeElement;
      if (isTextField(active)) return;
      if (key === "Tab") {
        // Tab stays inside the top layer, in document order.
        const root = topRoot();
        if (!root) return;
        event.preventDefault();
        const all = focusablesIn(root);
        if (all.length === 0) return;
        const at = active instanceof HTMLElement ? all.indexOf(active) : -1;
        const step = event.shiftKey ? -1 : 1;
        const next = all[(at + step + all.length) % all.length] ?? all[0];
        next?.focus({ preventScroll: true });
        return;
      }
      const direction = ARROWS[key];
      if (direction) {
        event.preventDefault();
        moveFocus(direction);
        return;
      }
      if (key === "Enter") {
        // Buttons pick (or hold) themselves; other focusables are clicked.
        if (event.defaultPrevented || event.repeat) return;
        if (
          active instanceof HTMLElement &&
          frameRef.current?.contains(active) &&
          active.matches("[data-stage-focus]") &&
          !active.matches("button, a, input")
        ) {
          event.preventDefault();
          active.click();
        }
        return;
      }
      const overlayId = OVERLAY_KEYS[key.toLowerCase()];
      if (overlayId) {
        // Not while a pick list is open: only the overlay's own layer may be up.
        const pickListOpen =
          layersRef.current.length > (frame.overlay === null ? 0 : 1);
        if (pickListOpen) return;
        event.preventDefault();
        if (frame.overlay === overlayId) frame.closeOverlay();
        else frame.openOverlay(overlayId);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
    // topRoot reads refs only.
  }, []);

  // The press squash for Enter (#260, `stageFrame.css`): the focused element
  // is pressed while Enter is held down.
  useEffect(() => {
    let pressed: Element | null = null;
    const release = () => {
      pressed?.removeAttribute("data-stage-pressed");
      pressed = null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.repeat) return;
      const active = document.activeElement;
      release();
      if (!active?.matches(FOCUSABLE) || !frameRef.current?.contains(active))
        return;
      pressed = active;
      active.setAttribute("data-stage-pressed", "");
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Enter") release();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", release);
    return () => {
      release();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", release);
    };
  }, []);

  const { component: Scene, fullScreen = false } = scenes[scene];
  const shownOverlay = rules.overlays ? overlay : null;

  return (
    <FrameContext value={internals}>
      <SongSearchProvider>
        <div
          ref={frameRef}
          data-stage-frame
          data-scene={scene}
          className="fixed inset-0 overflow-hidden select-none"
          onPointerOver={(event) => {
            // Hover never takes the focus out of a text field (the song
            // browser's search box): typing would land elsewhere.
            if (isTextField(document.activeElement)) return;
            const root = topRoot();
            const target =
              event.target instanceof Element
                ? event.target.closest(FOCUSABLE)
                : null;
            if (
              target instanceof HTMLElement &&
              root?.contains(target) &&
              target !== document.activeElement
            ) {
              target.focus({ preventScroll: true });
            }
          }}
        >
          <LayerContext value={SCENE_LAYER}>
            <div data-stage-layer={SCENE_LAYER} className="absolute inset-0">
              {fullScreen ? (
                <div className="absolute inset-0 z-scene has-[[role=menu]]:z-menu">
                  <Scene />
                </div>
              ) : (
                <ReferenceBox layer="scene">
                  <Scene />
                </ReferenceBox>
              )}
              {rules.pillRow && (
                <ReferenceBox passThrough layer="chrome">
                  <BrowseToggle />
                  <PillRow setup={rules.setup} />
                </ReferenceBox>
              )}
            </div>
          </LayerContext>
          {shownOverlay && (
            // Backstage's sections are one overlay: its rail switches them in place.
            <StageOverlay
              key={isBackstage(shownOverlay) ? "backstage" : shownOverlay}
              id={shownOverlay}
            />
          )}
          <StageToasts store={store} duringSong={scene === "sing"} />
          <StageVolume />
        </div>
      </SongSearchProvider>
    </FrameContext>
  );
}
