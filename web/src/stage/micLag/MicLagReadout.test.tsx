import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../../api/queryClient";
import { createLiveStore } from "../../live/liveStore";
import { PitchBuffer } from "../../pitch/pitchBuffer";
import { JudgedPoint } from "../../scoring/judgedPoint";
import {
  defaultStageOptions,
  stageOptionsKey,
} from "../../stageOptions/stageOptions";
import type { StageSong, StageSongView } from "../scenes/sing/stageSong";
import type { SingLane } from "../sing/frame";
import { micLagKind, MicLagReadout } from "./MicLagReadout";
import { MIC_LAG } from "./micLagStats";

function lanes(): {
  lanes: SingLane[];
  judged: JudgedPoint;
  buffer: PitchBuffer;
} {
  const judged = new JudgedPoint({
    grid: { gapSeconds: 0, beatsPerMinute: 240 },
    range: { firstBeat: 0, lastBeat: 100 },
    micThresholdDbfs: -40,
    micDelayMs: 80,
  });
  const buffer = new PitchBuffer(1000);
  return {
    judged,
    buffer,
    lanes: [
      {
        colour: "sky",
        voice: 0,
        player: {
          name: "Bo",
          avatar: { kind: "builtIn", key: "star" },
          guest: true,
          score: 0,
        },
        trace: { readings: buffer, judged, difficulty: "medium", lostAt: null },
      },
      // A seat with no Mic: no line, no figures.
      { colour: "cherry", voice: 0 },
    ],
  };
}

function setup(showMicLag: boolean, view: StageSongView) {
  const client = createQueryClient();
  client.setQueryData(stageOptionsKey, {
    ...defaultStageOptions(),
    showMicLag,
  });
  const store = createLiveStore(() => ({ send: () => true, close: () => {} }));
  const song = {
    view: () => view,
    subscribe: () => () => {},
  } as unknown as StageSong;
  let now = 0;
  let frame: (() => void) | null = null;
  render(
    <QueryClientProvider client={client}>
      <MicLagReadout
        store={store}
        song={song}
        now={() => now}
        requestFrame={(callback) => {
          frame = callback;
          return 1;
        }}
        cancelFrame={() => {
          frame = null;
        }}
      />
    </QueryClientProvider>,
  );
  return {
    /** One frame at Stage time `ms`. */
    frameAt: (ms: number) => {
      now = ms;
      frame?.();
    },
  };
}

const singing = (state: SingLane[]): StageSongView =>
  ({ kind: "singing", state: { lanes: state } }) as unknown as StageSongView;

describe("the mic lag readout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows each seated Player's line delay, lateness, Mic delay, rate and gap while a Song plays", () => {
    const { lanes: state, judged, buffer } = lanes();
    const { frameAt } = setup(true, singing(state));
    const readout = screen.getByRole("complementary", { name: "Mic lag" });
    // Readings every 10 ms, each arriving 120 ms after it was sung; the
    // scoring tick advances the point and the readout samples it each frame.
    let next = 0;
    for (let ms = 0; ms <= 2000; ms += 1000 / 60) {
      for (; next * 10 + 120 <= ms; next++) {
        buffer.push(
          { captureMs: next * 10, pitch: 60, clarity: 0.9, loudness: -20 },
          next / 100,
        );
      }
      judged.advance(ms / 1000, buffer);
      frameAt(ms);
    }
    act(() => {
      vi.advanceTimersByTime(MIC_LAG.refreshMs);
    });
    const bo = within(readout).getByText("Bo").closest("tr") as HTMLElement;
    const cell = (name: string) =>
      bo.querySelector(`[data-lag="${name}"]`)?.textContent;
    expect(cell("lineDelay")).toBe(
      `${String(Math.round(judged.delay * 1000))} ms`,
    );
    expect(cell("late")).toMatch(/^1[23]\d \/ 1[23]\d \/ 1[23]\d ms$/);
    expect(cell("micDelay")).toBe("80 ms");
    expect(cell("perSecond")).toBe("100");
    expect(cell("gap")).toBe("10 ms");
    // The empty seat's row says so.
    const empty = readout.querySelector('[data-lag-seat="1"]') as HTMLElement;
    expect(empty.querySelector('[data-lag="late"]')?.textContent).toBe("–");
  });

  it("shows nothing with Show mic lag off, or while no Song plays", () => {
    setup(false, singing(lanes().lanes));
    expect(screen.queryByTestId("mic-lag-readout")).toBeNull();
    setup(true, { kind: "idle" });
    expect(screen.queryByTestId("mic-lag-readout")).toBeNull();
  });

  it("names a seat's Mic: a Phone, a Stage-browser Local mic or a Mic bridge's", () => {
    expect(micLagKind({ kind: "phone", phoneId: "bo" })).toBe("phone");
    expect(micLagKind({ kind: "localMic", localMicId: "stage:dongle:0" })).toBe(
      "localMic",
    );
    expect(
      micLagKind({ kind: "localMic", localMicId: "bridge:ab12:card:1" }),
    ).toBe("bridge");
    expect(micLagKind(null)).toBe("none");
  });
});
