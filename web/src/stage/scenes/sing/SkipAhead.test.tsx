import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SongClock } from "../../../clock/songClock";
import { LEAVE_MS, SKIP_RETRY_MS, SkipAhead } from "./SkipAhead";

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
      <SkipAhead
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
    expect(screen.getByTestId("skip-ahead")).toHaveAttribute("data-leaving");
    expect(screen.getByText("Singing in 0:10")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(LEAVE_MS);
    });
    expect(screen.queryByTestId("skip-ahead")).toBeNull();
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
    const { rerender } = render(<SkipAhead {...props} skips={0} />);
    rerender(<SkipAhead {...props} skips={1} />);
    expect(screen.getByTestId("skip-ahead")).toHaveAttribute("data-leaving");
    act(() => {
      vi.advanceTimersByTime(LEAVE_MS);
    });
    expect(screen.queryByTestId("skip-ahead")).toBeNull();
    // Still in the Intro once the retry time is up: it is offered again.
    act(() => {
      vi.advanceTimersByTime(SKIP_RETRY_MS);
    });
    expect(screen.getByTestId("skip-ahead")).not.toHaveAttribute(
      "data-leaving",
    );
  });

  it("does not show without an Intro, or while the Song does not play", () => {
    const time = { seconds: 2 };
    const { rerender } = render(
      <SkipAhead
        introEndSeconds={null}
        clock={clockAt(time)}
        playing
        onSkip={() => {}}
      />,
    );
    expect(screen.queryByTestId("skip-ahead")).toBeNull();
    rerender(
      <SkipAhead
        introEndSeconds={27}
        clock={clockAt(time)}
        playing={false}
        onSkip={() => {}}
      />,
    );
    expect(screen.queryByTestId("skip-ahead")).toBeNull();
  });
});

describe("the Skip break button", () => {
  it("shows inside a Break, counts down to the next Note and keeps its label while it leaves", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
    // A Break offered from 0:40, landing at 1:00 (the next Note at 1:03).
    const breaks = [{ startSeconds: 40, endSeconds: 60 }];
    const time = { seconds: 30 };
    const onSkip = vi.fn();
    render(
      <SkipAhead
        introEndSeconds={null}
        breaks={breaks}
        clock={clockAt(time)}
        playing
        onSkip={onSkip}
      />,
    );
    // Still singing the Line before the Break.
    expect(screen.queryByTestId("skip-ahead")).toBeNull();

    time.seconds = 45;
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByTestId("skip-ahead")).toHaveAttribute(
      "data-kind",
      "break",
    );
    expect(screen.getByText("Singing in 0:18")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip break" }));
    expect(onSkip).toHaveBeenCalledOnce();

    time.seconds = 59.5;
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByTestId("skip-ahead")).toHaveAttribute("data-leaving");
    expect(screen.getByRole("button", { name: "Skip break" })).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(LEAVE_MS);
    });
    expect(screen.queryByTestId("skip-ahead")).toBeNull();
  });

  it("offers Skip intro in the Intro and Skip break in a later Break", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
    const time = { seconds: 2 };
    render(
      <SkipAhead
        introEndSeconds={27}
        breaks={[{ startSeconds: 80, endSeconds: 100 }]}
        clock={clockAt(time)}
        playing
        onSkip={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Skip intro" })).toBeVisible();
    time.seconds = 85;
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByRole("button", { name: "Skip break" })).toBeVisible();
  });
});
