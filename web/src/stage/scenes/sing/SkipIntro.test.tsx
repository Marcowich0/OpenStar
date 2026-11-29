import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SongClock } from "../../../clock/songClock";
import { LEAVE_MS, SKIP_RETRY_MS, SkipIntro } from "./SkipIntro";

/** A Song clock standing at `time`, which the test moves. */
function clockAt(time: { seconds: number }): SongClock {
  return { songTime: () => time.seconds } as unknown as SongClock;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the Skip intro button", () => {
  it("shows while the Intro plays, counts down to the first Note and skips on a press", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
    const time = { seconds: 2 };
    const onSkip = vi.fn();
    render(
      <SkipIntro
        introEndSeconds={27}
        clock={clockAt(time)}
        playing
        onSkip={onSkip}
      />,
    );
    // The first Note at 0:30.
    expect(screen.getByText("Singing in 0:28")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip intro" }));
    expect(onSkip).toHaveBeenCalledOnce();

    time.seconds = 20;
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByText("Singing in 0:10")).toBeInTheDocument();
    // Shortly before the landing spot, nothing worth skipping is left: it
    // leaves, keeping its last countdown, and is then gone.
    time.seconds = 26;
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByTestId("skip-intro")).toHaveAttribute("data-leaving");
    expect(screen.getByText("Singing in 0:10")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(LEAVE_MS);
    });
    expect(screen.queryByTestId("skip-intro")).toBeNull();
  });

  it("leaves as soon as a Skip intro is sent, and comes back if it did not land", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
    const time = { seconds: 2 };
    const props = {
      introEndSeconds: 27,
      clock: clockAt(time),
      playing: true,
      onSkip: () => {},
    };
    const { rerender } = render(<SkipIntro {...props} skips={0} />);
    rerender(<SkipIntro {...props} skips={1} />);
    expect(screen.getByTestId("skip-intro")).toHaveAttribute("data-leaving");
    act(() => {
      vi.advanceTimersByTime(LEAVE_MS);
    });
    expect(screen.queryByTestId("skip-intro")).toBeNull();
    // Still in the Intro once the retry time is up: it is offered again.
    act(() => {
      vi.advanceTimersByTime(SKIP_RETRY_MS);
    });
    expect(screen.getByTestId("skip-intro")).not.toHaveAttribute(
      "data-leaving",
    );
  });

  it("does not show without an Intro, or while the Song does not play", () => {
    const time = { seconds: 2 };
    const { rerender } = render(
      <SkipIntro
        introEndSeconds={null}
        clock={clockAt(time)}
        playing
        onSkip={() => {}}
      />,
    );
    expect(screen.queryByTestId("skip-intro")).toBeNull();
    rerender(
      <SkipIntro
        introEndSeconds={27}
        clock={clockAt(time)}
        playing={false}
        onSkip={() => {}}
      />,
    );
    expect(screen.queryByTestId("skip-intro")).toBeNull();
  });
});
