// The song browser's two actions, as Requests from the Stage, which name no
// Players (their Line-up seats everyone who gets a Mic) and have no adder:
// + Queue adds one at the end of the Queue, Sing now puts one at the front
// as the head. Like the Phone's commands (`phone/songs/requestCommands.ts`),
// each watches the store for the server's answer.

import type { ClientMessage } from "../../../generated/ClientMessage";
import type { SongId } from "../../../generated/SongId";
import type { LiveState } from "../../../live/liveState";
import type { LiveStore } from "../../../live/liveStore";
import type { CommandResult } from "../../../phone/songs/requestCommands";
import { request } from "../../../phone/joinRequests";

/** Sends `message` and answers once `done` holds for a Request newer than any before. */
function stageRequest(
  store: LiveStore,
  message: ClientMessage,
  done: (state: LiveState, newest: number) => boolean,
): Promise<CommandResult> {
  const before = store.getSnapshot().stage?.party?.queue ?? [];
  const newest = Math.max(0, ...before.map((r) => r.requestId));
  return request<CommandResult>(
    store,
    message,
    (state) => (done(state, newest) ? { ok: true } : undefined),
    (reason) => ({ ok: false, reason }),
    { ok: false, reason: null },
  );
}

/** + Queue: adds `songId` to the end of the Queue as a Request from the Stage. */
export function addStageRequest(
  store: LiveStore,
  songId: SongId,
): Promise<CommandResult> {
  return stageRequest(
    store,
    { type: "addRequest", songId, requestedPlayers: null },
    (state, newest) =>
      state.stage?.party?.queue.some(
        (r) => r.requestId > newest && r.songId === songId && r.adder === null,
      ) ?? false,
  );
}

/** Sing now: `songId` goes to the front of the Queue as the head. */
export function singNow(
  store: LiveStore,
  songId: SongId,
): Promise<CommandResult> {
  return stageRequest(store, { type: "singNow", songId }, (state, newest) => {
    const first = state.stage?.party?.queue[0];
    return (
      first !== undefined && first.requestId > newest && first.songId === songId
    );
  });
}
