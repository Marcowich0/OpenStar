import { browserPeers } from "../pitch/directLink/rtc";
import { followStore, type StageLinks } from "../pitch/directLink/stageLinks";
import { createPitchRouter, type PitchRouter } from "../pitch/pitchRouter";
import { createLiveClient, isStagePage, liveUrl } from "./liveClient";
import type { LiveState } from "./liveState";
import { createLiveStore, type LiveStore } from "./liveStore";
import { phoneId, type PhoneStorage } from "./phoneId";
import { createStageTrust, type StageTrust } from "./stageTrust";

let browserStore: LiveStore | null = null;
let browserPitch: PitchRouter | null = null;
let browserStageTrust: StageTrust | null = null;
let browserStageLinks: StageLinks | null = null;

/**
 * The browser's Stage trust. On the Stage's page the live client waits for
 * it before every connection to `/ws/stage`.
 */
export function stageTrust(): StageTrust {
  browserStageTrust ??= createStageTrust();
  return browserStageTrust;
}

/**
 * The browser's one Pitch router: the live store hands it every Pitch
 * reading, and the sing screen starts it at Start with the Mic-to-Player map
 * and reads the buffers it returns (`stagePitch().start(...)`).
 */
export function stagePitch(): PitchRouter {
  browserPitch ??= createPitchRouter();
  return browserPitch;
}

/**
 * The browser's one live store, with its one WebSocket, made on first use and
 * shared by every route. It lives outside the route folders and imports no
 * React, so the Stage, the Phone screens and the Admin area all reach the same
 * connection.
 */
export function liveStore(): LiveStore {
  if (browserStore) return browserStore;
  browserStore = createLiveStore(
    (handlers) =>
      createLiveClient({
        url: liveUrl(window.location),
        ...(isStagePage(window.location.pathname)
          ? { beforeConnect: () => stageTrust().whenTrusted() }
          : {}),
        ...handlers,
      }),
    () => ({ type: "hello", phoneId: phoneId(browserStorage()) }),
    stagePitch(),
  );
  // The Stage page answers the Phones' Direct links (ADR 0010).
  if (isStagePage(window.location.pathname)) {
    browserStageLinks = followStore(browserStore, browserPeers(), {
      now: () => performance.now(),
      epoch: () => performance.timeOrigin,
    });
  }
  return browserStore;
}

/**
 * The Stage page's Direct links to the Phones, or `null` on any other page
 * (and before the live store is made). Which way each Phone's readings
 * came, by count, is `liveStore().readingGate.counts(mic)`.
 */
export function stageDirectLinks(): StageLinks | null {
  return browserStageLinks;
}

/** The browser's local storage; reading it can throw when it is blocked. */
export function browserStorage(): PhoneStorage {
  try {
    return window.localStorage;
  } catch {
    return blockedStorage;
  }
}

const blockedStorage: PhoneStorage = {
  getItem: () => {
    throw new Error("local storage is blocked");
  },
  setItem: () => {
    throw new Error("local storage is blocked");
  },
  removeItem: () => {
    throw new Error("local storage is blocked");
  },
};

/**
 * The current live state, read synchronously: no subscription and no React
 * re-render. This is what a render loop calls each frame.
 */
export function readLive(store: LiveStore = liveStore()): LiveState {
  return store.getSnapshot();
}
