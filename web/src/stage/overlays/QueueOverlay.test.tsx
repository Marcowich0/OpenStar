import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PartySnapshot } from "../../generated/PartySnapshot";
import { guestMember, partyOf } from "../../phone/people/testPhone";
import { HOLD_DURATION_MS } from "../../ui/hold";
import { click, press, renderOverlays, request, summary } from "./testOverlay";

const SONGS = [
  summary(1, "Africa"),
  summary(2, "Islands"),
  summary(3, "Moon"),
  summary(4, "Wave"),
];

const bo = guestMember(1, "Bo", "cherry");
const jonas = guestMember(2, "Jonas", "teal");
const kim = guestMember(3, "Kim", "lime");
const mia = guestMember(4, "Mia", "sky");
const lukas = guestMember(5, "Lukas", "grape");

const AFRICA = request(11, 1, { requestedPlayers: [1, 2], adder: 1 });
const ISLANDS = request(12, 2, { adder: null });
const MOON = request(13, 3, { adder: 2 });
const WAVE = request(14, 4, { requestedPlayers: [3], adder: 3 });

/** Four Requests, the first one the head with its Line-up waiting. */
const party = (more: Partial<PartySnapshot> = {}): PartySnapshot => ({
  ...partyOf([bo, jonas, kim, mia, lukas]),
  queue: [AFRICA, ISLANDS, MOON, WAVE],
  head: 11,
  ...more,
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function openQueue(snapshot = party()) {
  const view = renderOverlays(snapshot, { songs: SONGS });
  press("q");
  return view;
}

const rows = () =>
  within(screen.getByRole("list", { name: "Queue" })).getAllByRole("listitem");
const row = (title: string) => {
  const found = rows().find((r) => within(r).queryByText(title));
  if (!found) throw new Error(`no row for ${title}`);
  return found;
};
/** A row's own button, by its name. */
const action = (title: string, name: string) =>
  within(row(title)).getByRole("button", { name });
const MOVES = ["Play next", "Move up", "Move down"];
/** The names of the row's buttons that can be pressed now. */
const offered = (title: string) =>
  within(row(title))
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-disabled") !== "true")
    .map((b) => b.getAttribute("aria-label"));
/** Lets the commands' promises settle on the server's answer. */
async function settle() {
  await act(async () => {});
}

describe("the Queue overlay", () => {
  it("lists the Requests, the head first, with who sings and who added them", () => {
    openQueue();
    expect(screen.getByRole("dialog", { name: "Queue" })).toBeVisible();
    const all = rows();
    expect(
      all.map((r) => within(r).getByTestId("queue-row-title").textContent),
    ).toEqual(["Africa", "Islands", "Moon", "Wave"]);
    expect(all[0]).toHaveTextContent("Bo, Jonas · added by Bo");
    expect(all[1]).toHaveTextContent("Everyone · from the Stage");
    expect(all[2]).toHaveTextContent("Everyone · added by Jonas");
    expect(all[3]).toHaveTextContent("Kim · added by Kim");
  });

  it("names no adder for a Request whose adder left the Party", () => {
    openQueue(party({ queue: [request(15, 1, { adder: 9 })], head: 15 }));
    const [only] = rows() as [HTMLElement];
    expect(only).toHaveTextContent("Everyone");
    expect(only).not.toHaveTextContent("from the Stage");
    expect(only).not.toHaveTextContent("added by");
  });

  it("rings the head in green and marks it up next", () => {
    openQueue();
    const [head, second] = rows() as [HTMLElement, HTMLElement];
    expect(head).toHaveAttribute("data-head", "upNext");
    expect(within(head).getByText("Up next")).toBeVisible();
    expect(second).not.toHaveAttribute("data-head");
    expect(within(second).queryByText("Up next")).toBeNull();
  });

  it("puts the Queue tab's actions in the row, under the same rules", () => {
    openQueue();
    // No pick list to open: the actions are the row's own buttons.
    expect(screen.queryByRole("menu")).toBeNull();
    // The head never moves, so its row has no move buttons at all.
    for (const name of MOVES) {
      expect(within(row("Africa")).queryByRole("button", { name })).toBeNull();
    }
    expect(offered("Africa")).toEqual([
      "Change singers",
      "Remove from the Queue",
    ]);
    // The second place is the top below the head: only Move down.
    expect(offered("Islands")).toEqual([
      "Change singers",
      "Move down",
      "Remove from the Queue",
    ]);
    expect(action("Islands", "Move up")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(offered("Moon")).toEqual([
      "Change singers",
      "Play next",
      "Move up",
      "Move down",
      "Remove from the Queue",
    ]);
    // The last can't move down.
    expect(offered("Wave")).toEqual([
      "Change singers",
      "Play next",
      "Move up",
      "Remove from the Queue",
    ]);
  });

  it("sends Play next, Move up and Move down from the row in one press", async () => {
    const { sent, changeParty } = openQueue();
    click(action("Wave", "Play next"));
    expect(sent.at(-1)).toEqual({
      type: "moveRequest",
      requestId: 14,
      to: "next",
    });
    changeParty(party({ queue: [AFRICA, WAVE, ISLANDS, MOON] }));
    await settle();
    expect(
      rows().map((r) => within(r).getByTestId("queue-row-title").textContent),
    ).toEqual(["Africa", "Wave", "Islands", "Moon"]);

    click(action("Moon", "Move up"));
    expect(sent.at(-1)).toEqual({
      type: "moveRequest",
      requestId: 13,
      to: "up",
    });
    click(action("Wave", "Move down"));
    expect(sent.at(-1)).toEqual({
      type: "moveRequest",
      requestId: 14,
      to: "down",
    });
  });

  it("sends nothing for a move that can't happen", () => {
    const { sent } = openQueue();
    const count = sent.length;
    click(action("Islands", "Move up"));
    click(action("Wave", "Move down"));
    expect(sent).toHaveLength(count);
  });

  it("keeps the focus on the button whose row moved", () => {
    const { changeParty } = openQueue();
    act(() => {
      action("Islands", "Move down").focus();
    });
    changeParty(party({ queue: [AFRICA, MOON, ISLANDS, WAVE] }));
    expect(action("Islands", "Move down")).toHaveFocus();
  });

  it("gives the focus to the next row's Remove after a Request leaves", () => {
    const { changeParty } = openQueue();
    act(() => {
      action("Moon", "Remove from the Queue").focus();
    });
    changeParty(party({ queue: [AFRICA, ISLANDS, WAVE] }));
    expect(action("Wave", "Remove from the Queue")).toHaveFocus();
  });

  it("shows a refusal under the row", async () => {
    const { reject } = openQueue();
    click(action("Moon", "Move up"));
    reject({ code: "requestCannotMove" });
    await settle();
    expect(within(row("Moon")).getByRole("alert")).toBeVisible();
  });

  it("removes a Request only after a hold", async () => {
    vi.useFakeTimers();
    const { sent, changeParty } = openQueue();
    const remove = action("Moon", "Remove from the Queue");
    // A short press does nothing.
    act(() => {
      fireEvent.pointerDown(remove);
      vi.advanceTimersByTime(HOLD_DURATION_MS / 2);
      fireEvent.pointerUp(remove);
    });
    expect(sent.some((m) => m.type === "removeRequest")).toBe(false);
    act(() => {
      fireEvent.pointerDown(remove);
      vi.advanceTimersByTime(HOLD_DURATION_MS + 50);
    });
    expect(sent.at(-1)).toEqual({ type: "removeRequest", requestId: 13 });
    changeParty(party({ queue: [AFRICA, ISLANDS, WAVE] }));
    await settle();
    expect(screen.queryByText("Moon")).toBeNull();
  });

  it("can't remove the Request whose Song plays", () => {
    vi.useFakeTimers();
    const { sent } = openQueue(
      party({ playing: { requestId: 11, songId: 1, paused: false } }),
    );
    const [head] = rows() as [HTMLElement];
    expect(head).toHaveAttribute("data-head", "playing");
    expect(within(head).getByText("Playing now")).toBeVisible();
    const remove = action("Africa", "Remove from the Queue");
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(head).toHaveTextContent("It is playing now. Use Skip or End");
    act(() => {
      fireEvent.pointerDown(remove);
      vi.advanceTimersByTime(HOLD_DURATION_MS + 50);
    });
    expect(sent.some((m) => m.type === "removeRequest")).toBe(false);
  });

  it("changes singers from the avatars, toggled with Enter, up to the seat count", () => {
    const { sent, changeParty } = openQueue();
    click(action("Africa", "Change singers"));
    const list = screen.getByRole("menu", { name: "Who sings Africa?" });
    const member = (name: string) =>
      within(list).getByRole("menuitemcheckbox", { name });
    expect(member("Bo")).toHaveAttribute("aria-checked", "true");
    expect(member("Kim")).toHaveAttribute("aria-checked", "false");

    // Enter on a focused member toggles it.
    act(() => {
      member("Kim").focus();
    });
    act(() => {
      fireEvent.keyDown(member("Kim"), { key: "Enter" });
      fireEvent.click(member("Kim"));
    });
    expect(sent.at(-1)).toEqual({
      type: "setRequestedPlayers",
      requestId: 11,
      requestedPlayers: [1, 2, 3],
    });
    const withPlayers = (players: number[]) => {
      return party({
        queue: [{ ...AFRICA, requestedPlayers: players }, ISLANDS, MOON, WAVE],
      });
    };
    changeParty(withPlayers([1, 2, 3]));
    expect(member("Kim")).toHaveAttribute("aria-checked", "true");
    click(member("Mia"));
    changeParty(withPlayers([1, 2, 3, 4]));
    expect(member("Mia")).toHaveAttribute("aria-checked", "true");
    // Four seats taken: Lukas can't be added, Bo can be taken off.
    expect(member("Lukas")).toHaveAttribute("aria-disabled", "true");
    const count = sent.length;
    click(member("Lukas"));
    expect(sent).toHaveLength(count);
    click(member("Bo"));
    expect(sent.at(-1)).toEqual({
      type: "setRequestedPlayers",
      requestId: 11,
      requestedPlayers: [2, 3, 4],
    });
    // Esc closes the pick list, not the overlay.
    press("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Queue" })).toBeVisible();
  });

  it("updates live when a Remote changes the Queue, and only that toasts", () => {
    const { changeParty } = openQueue();
    // The Stage's own change: no toast.
    changeParty(
      party({ queue: [AFRICA, ISLANDS, MOON] }),
      { kind: "stage" },
      {
        code: "requestRemoved",
        params: { requestId: 14, songId: 4, title: "Wave" },
      },
    );
    expect(rows()).toHaveLength(3);
    const toasts = screen.getByRole("status", { name: "Party changes" });
    expect(toasts).toBeEmptyDOMElement();
    // A Remote's change: the row moves, and a toast says so.
    changeParty(
      party({ queue: [AFRICA, MOON, ISLANDS] }),
      { kind: "member", memberId: 2 },
      {
        code: "requestPlayNext",
        params: { requestId: 13, songId: 3, title: "Moon" },
      },
    );
    expect(
      rows().map((r) => within(r).getByTestId("queue-row-title").textContent),
    ).toEqual(["Africa", "Moon", "Islands"]);
    expect(toasts).not.toBeEmptyDOMElement();
  });
});
