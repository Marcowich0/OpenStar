// When a Phone is a Mic (v1 spec #50, "Phone mic lifecycle", ticket #166):
// seated in the Line-up from the tap through the Song. A Phone seated in the
// next Line-up too keeps its mic open across the change, including while the
// results of the Song it sang show (no Line-up exists then); the mic is
// released when the Phone leaves the Line-up.
//
// Listening in a Calibration (the "I'm listening" tap, #173) is the other way
// to be a Mic: from Continue through the tones of a run that names this
// Phone (#170), the mic is held.
//
// A Mic check (Stage tab › Check my mic) holds the mic open too, whatever
// the Line-up does, from its own "Turn on my mic" tap until it closes; it
// then releases the mic unless the Phone has become a Mic meanwhile.

import type { PhoneId } from "../../generated/PhoneId";
import type { LiveState } from "../../live/liveState";
import type { PhoneMic, PhoneMicState } from "./phoneMic";

/**
 * `seated`: a seat of the Line-up names this Phone. `between`: no Line-up,
 * but the results of a Song this Phone sang show (or the state is not known
 * yet), so the mic is held for the next one. `listening`: a Mic of a
 * Calibration run, waiting for or hearing its tones. `left`: release the mic.
 */
export type MicRole = "seated" | "between" | "listening" | "left";

const isMe = (phoneId: PhoneId) => (mic: { kind: string } | null) =>
  mic?.kind === "phone" && "phoneId" in mic && mic.phoneId === phoneId;

export function micRole(state: LiveState, phoneId: PhoneId): MicRole {
  const party = state.stage?.party;
  if (!state.stage) return "between";
  if (!party) return "left";
  const me = isMe(phoneId);
  if (party.lineUp?.seats.some((seat) => me(seat.mic))) return "seated";
  const run = state.calibration;
  if (
    (run?.phase === "waiting" || run?.phase === "tones") &&
    run.mics.some((entry) => me(entry.mic))
  ) {
    return "listening";
  }
  if (party.lineUp) return "left";
  return party.results?.players.some((player) => me(player.mic))
    ? "between"
    : "left";
}

/** How many Mic checks are open now, per live store. */
const micChecks = new WeakMap<object, number>();

const checking = (store: object) => (micChecks.get(store) ?? 0) > 0;

/**
 * Opens a Mic check: while it is open, `followLineUp` never releases the
 * mic. Returns the close, which releases the mic unless the Phone is a Mic
 * by then (seated, between Songs or listening); calling it twice is harmless.
 */
export function openMicCheck(
  store: { getSnapshot: () => LiveState },
  phoneId: PhoneId,
  mic: Pick<PhoneMic, "turnOff"> & {
    getSnapshot: () => { state: PhoneMicState };
  },
): () => void {
  micChecks.set(store, (micChecks.get(store) ?? 0) + 1);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    micChecks.set(store, (micChecks.get(store) ?? 1) - 1);
    if (checking(store) || mic.getSnapshot().state === "off") return;
    if (micRole(store.getSnapshot(), phoneId) === "left") mic.turnOff();
  };
}

/**
 * Releases `mic` whenever this Phone leaves the Line-up, unless a Mic check
 * is open (`openMicCheck`); returns the unsubscribe.
 */
export function followLineUp(
  store: {
    getSnapshot: () => LiveState;
    subscribe: (l: () => void) => () => void;
  },
  phoneId: PhoneId,
  mic: Pick<PhoneMic, "turnOff"> & {
    getSnapshot: () => { state: PhoneMicState };
  },
): () => void {
  return store.subscribe(() => {
    if (mic.getSnapshot().state === "off" || checking(store)) return;
    if (micRole(store.getSnapshot(), phoneId) === "left") mic.turnOff();
  });
}
