import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PartySnapshot } from "../../generated/PartySnapshot";
import type { PhoneMic, PhoneMicSnapshot } from "../mic/phoneMic";
import { quietDiagnostics } from "../mic/testPhoneMic";
import { StageTab } from "./StageTab";
import {
  MY_PHONE,
  PARTY,
  renderWithParty,
  stubFetch,
  stubFetchWith,
} from "./testParty";

/** A Phone mic that opens and closes at once, as the taps ask. */
function fakeMic(state: PhoneMicSnapshot["state"] = "off") {
  let snapshot: PhoneMicSnapshot = {
    state,
    blocked: null,
    synced: state === "on",
    readingsPerSecond: 0,
    detector: null,
  };
  const listeners = new Set<() => void>();
  const set = (next: Partial<PhoneMicSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    act(() => {
      for (const listener of [...listeners]) listener();
    });
  };
  const mic = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    turnOn: vi.fn(() => {
      set({ state: "on" });
    }),
    turnOff: vi.fn(() => {
      snapshot = { ...snapshot, state: "off" };
      for (const listener of [...listeners]) listener();
    }),
    singAgain: vi.fn(() => {
      set({ state: "on" });
    }),
    onLevel: () => () => {},
    set,
    setThreshold: vi.fn(),
    diagnostics: quietDiagnostics,
    watchStage: vi.fn(),
    reopen: vi.fn(),
  } satisfies PhoneMic & Record<string, unknown>;
  return mic;
}

/** The song browser shows: no Line-up, so this Phone is no Mic. */
const NO_LINE_UP: PartySnapshot = { ...PARTY, head: null, lineUp: null };

function renderTab(
  party: PartySnapshot = NO_LINE_UP,
  mic: ReturnType<typeof fakeMic> = fakeMic(),
) {
  const rendered = renderWithParty(party, (store) => (
    <StageTab store={store} myPhoneId={MY_PHONE} mic={mic} />
  ));
  return { ...rendered, mic };
}

const openCheck = () => {
  fireEvent.click(screen.getByRole("button", { name: "Check my mic" }));
  return screen.getByTestId("phone-mic-check");
};

beforeEach(stubFetch);
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Check my mic on the Stage tab", () => {
  it.each([
    ["no Line-up waits", NO_LINE_UP],
    ["a Line-up waits", PARTY],
    [
      "a Song plays",
      { ...PARTY, playing: { requestId: 1, songId: 40, paused: false } },
    ],
  ] as const)("is offered while %s", (_, party) => {
    renderTab(party);
    expect(
      screen.getByRole("button", { name: "Check my mic" }),
    ).toBeInTheDocument();
  });

  it("asks for the mic first, then shows the level against the Mic threshold with its slider", async () => {
    const { mic } = renderTab();
    const check = openCheck();
    expect(
      within(check).getByRole("heading", { name: "Check my mic" }),
    ).toBeInTheDocument();
    expect(
      within(check).getByText("Turn on your mic to see how loud it hears you."),
    ).toBeVisible();
    fireEvent.click(
      within(check).getByRole("button", { name: "Turn on my mic" }),
    );
    expect(mic.turnOn).toHaveBeenCalledTimes(1);
    expect(
      await within(check).findByRole("heading", { name: "Mic is on" }),
    ).toBeInTheDocument();
    expect(
      within(check).getByRole("slider", { name: /Mic threshold/ }),
    ).toHaveValue("-30");
    expect(
      within(screen.getByTestId("threshold-meter")).getByText(
        "Default: not calibrated",
      ),
    ).toBeVisible();
    // No Stage output known yet: the line waits for the Stage.
    expect(
      within(check).getByText("The line can be moved once the Stage is open."),
    ).toBeVisible();
    expect(
      within(check).getByText("Your mic turns off when you close this."),
    ).toBeVisible();
  });

  it("sets this Phone's Mic threshold by hand from the slider", async () => {
    stubFetchWith((url) =>
      url.pathname === "/api/mic-settings"
        ? Response.json({
            stageOutput: url.searchParams.get("stageOutput"),
            mics: [],
          })
        : undefined,
    );
    const { sent, server } = renderTab(NO_LINE_UP, fakeMic("on"));
    server({
      type: "volume",
      volume: 80,
      stepped: false,
      stageOutput: "Speakers",
    });
    const slider = within(openCheck()).getByRole("slider", {
      name: /Mic threshold/,
    });
    await waitFor(() => {
      expect(slider).toBeEnabled();
    });
    fireEvent.change(slider, { target: { value: "-36" } });
    await waitFor(() => {
      expect(sent).toContainEqual({
        type: "setPhoneMicThreshold",
        stageOutput: "Speakers",
        phoneId: MY_PHONE,
        referenceDbfs: -36,
      });
    });
  });

  it("sets this Phone's Mic delay by hand with the mic off, and undoes it", async () => {
    stubFetchWith((url) =>
      url.pathname === "/api/mic-settings"
        ? Response.json({
            stageOutput: url.searchParams.get("stageOutput"),
            mics: [],
          })
        : undefined,
    );
    const { sent, server } = renderTab(NO_LINE_UP);
    server({
      type: "volume",
      volume: 80,
      stepped: false,
      stageOutput: "Speakers",
    });
    const check = openCheck();
    const slider = within(check).getByRole("slider", { name: /Mic delay/ });
    expect(slider).toHaveValue("300");
    await waitFor(() => {
      expect(slider).toBeEnabled();
    });
    const message = (micDelayMs: number | null) => ({
      type: "setPhoneMicDelay",
      stageOutput: "Speakers",
      phoneId: MY_PHONE,
      micDelayMs,
    });
    fireEvent.change(slider, { target: { value: "420" } });
    const undo = await within(check).findByRole("button", {
      name: "Undo hand setting",
    });
    expect(slider).toHaveValue("420");
    await waitFor(() => {
      expect(sent).toContainEqual(message(420));
    });
    fireEvent.click(undo);
    await waitFor(() => {
      expect(sent).toContainEqual(message(null));
    });
    expect(slider).toHaveValue("300");
  });

  it("turns the mic off again on Back while this Phone is no Mic", () => {
    const { mic } = renderTab();
    const check = openCheck();
    fireEvent.click(
      within(check).getByRole("button", { name: "Turn on my mic" }),
    );
    fireEvent.click(within(check).getByRole("button", { name: "Back" }));
    expect(mic.turnOff).toHaveBeenCalledTimes(1);
  });

  it("leaves the mic on when this Phone is a seat's Mic", () => {
    const { mic } = renderTab(PARTY, fakeMic("on"));
    const check = openCheck();
    expect(
      within(check).queryByText("Your mic turns off when you close this."),
    ).toBeNull();
    fireEvent.click(within(check).getByRole("button", { name: "Back" }));
    expect(mic.turnOff).not.toHaveBeenCalled();
  });

  it("names why the mic did not open, with Try again", () => {
    const mic = fakeMic("failed");
    mic.set({ blocked: "permissionRefused" });
    renderTab(NO_LINE_UP, mic);
    const check = openCheck();
    expect(within(check).getByText("Permission refused")).toBeVisible();
    fireEvent.click(within(check).getByRole("button", { name: "Try again" }));
    expect(mic.turnOn).toHaveBeenCalledTimes(1);
  });

  it("reopens a mic lost to a hidden page with the same tap", () => {
    const mic = fakeMic("lost");
    renderTab(NO_LINE_UP, mic);
    fireEvent.click(
      within(openCheck()).getByRole("button", { name: "Turn on my mic" }),
    );
    expect(mic.singAgain).toHaveBeenCalledTimes(1);
    expect(mic.turnOn).not.toHaveBeenCalled();
  });
});
