// The sing scene (#164): the head's Song playing on the sing screen, as the
// Stage's playing Song (`stageSong.ts`) runs it. The scene hands it the one
// media element (the video under the lanes, or an `<audio>`), shows the
// pause menu and the 3-2-1 countdown over the frozen frame (#217), and sends
// Space or Esc as Pause, and the menu's choices, through the server like any
// Remote. The menu shows whenever the Song is paused, whoever paused it; on
// the menu Esc resumes. While the Song plays its Intro or a Break, the Skip
// intro or Skip break button shows in the top band, and Enter skips it too. The results are
// #175/#182's. Each Player's running Score goes straight into their lane
// header (#165). The pause menu's Fix the timing opens the Song's Timing
// editor (`adminEntry.ts`).

import { useCallback, useEffect, useRef, useState } from "react";

import { useOpenAdmin } from "../../../adminEntry";
import { t } from "../../../i18n/t";
import type { LiveState } from "../../../live/liveState";
import { useLive } from "../../../live/useLive";
import { skipOffer } from "../../../playback/breakSkip";
import { Button } from "../../../ui/Button";
import { useStageFrame, useStageKeys } from "../../frame/stageFrameContext";
import { ResumeCountdown } from "../../playback/ResumeCountdown";
import { PauseMenu, type PauseMenuControl } from "./PauseMenu";
import { SkipAhead } from "./SkipAhead";
import { SingBackdrop } from "../../sing/SingBackdrop";
import { SingScreen } from "../../sing/SingScreen";
import { useStageAvOffset } from "../../output/useStageAvOffset";
import { useStagePerf } from "../../perf/stagePerf";
import type { StageSong, StageSongView } from "./stageSong";
import { writeLaneScore } from "./laneScore";
import { useStageSong, useStageSongView } from "./useStageSong";

const selectPlaying = (live: LiveState) => live.stage?.party?.playing ?? null;

/** Within this long, a second Skip intro or Skip break press is the same press. */
const SKIP_ONCE_MS = 1000;

export function SingScene() {
  const { store } = useStageFrame();
  const song = useStageSong(store);
  const view = useStageSongView(song);
  const playing = useLive(selectPlaying, store);
  const openAdmin = useOpenAdmin();

  // Space or Esc: Pause (or Resume, while the server already says paused but
  // the menu is not up yet), through the server. On the pause menu, a layer
  // above the scene, these bindings do not fire: Esc resumes there.
  const toggle = () => {
    if (!playing) return true;
    store.send({
      type: "controlSong",
      requestId: playing.requestId,
      control: playing.paused ? "resume" : "pause",
    });
    return true;
  };
  // Skip intro or Skip break, from the button or Enter, while one is
  // offered. A press that reaches both (Enter on the focused button) is sent
  // once.
  const skipSentAt = useRef(Number.NEGATIVE_INFINITY);
  // Each sent skip: the button leaves at once, not at the next tick.
  const [skips, setSkips] = useState(0);
  const skipAhead = () => {
    if (!playing || playing.paused || view.kind !== "singing") return false;
    if (view.controls.phase !== "playing" || view.ended !== null) return false;
    if (view.playFailed) return false;
    const offer = skipOffer(
      view.introEndSeconds,
      view.breaks,
      view.clock.songTime(),
    );
    if (!offer) return false;
    const now = performance.now();
    if (now - skipSentAt.current < SKIP_ONCE_MS) return true;
    skipSentAt.current = now;
    setSkips((n) => n + 1);
    store.send({
      type: "controlSong",
      requestId: playing.requestId,
      control: offer.kind === "intro" ? "skipIntro" : "skipBreak",
    });
    return true;
  };
  useStageKeys({ " ": toggle, Escape: toggle, Enter: skipAhead });

  const control = (choice: PauseMenuControl) => {
    if (!playing) return;
    store.send({
      type: "controlSong",
      requestId: playing.requestId,
      control: choice,
    });
  };

  // The pause menu's Fix the timing: the Song's Timing editor in this tab.
  const title = view.kind === "singing" ? view.detail.song.headers.title : "";
  const fixTiming = playing
    ? () => {
        openAdmin({
          kind: "timing",
          song: { id: playing.songId, title },
        });
      }
    : undefined;

  if (view.kind !== "singing") return <SingMessage view={view} />;
  return (
    <Singing
      view={view}
      song={song}
      onControl={control}
      {...(fixTiming ? { onFixTiming: fixTiming } : {})}
      skips={skips}
      onSkipAhead={() => {
        skipAhead();
      }}
    />
  );
}

function SingMessage({
  view,
}: {
  view: Exclude<StageSongView, { kind: "singing" }>;
}) {
  const text =
    view.kind === "loading"
      ? t("stage.sing.loading")
      : view.kind === "failed"
        ? t("stage.sing.failed")
        : t("stage.sing.notPlaying");
  return (
    <section
      data-sing-scene={view.kind}
      className="flex h-full items-center justify-center bg-ink-fill text-white"
    >
      <h1 className="text-7xl font-bold">{text}</h1>
    </section>
  );
}

function Singing({
  view,
  song,
  onControl,
  onFixTiming,
  skips,
  onSkipAhead,
}: {
  view: Extract<StageSongView, { kind: "singing" }>;
  song: StageSong;
  onControl: (control: PauseMenuControl) => void;
  /** The pause menu's Fix the timing. */
  onFixTiming?: () => void;
  /** How many skips were sent: each one sends the button away. */
  skips: number;
  onSkipAhead: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // This Stage browser's A/V offset at its current output: the lanes, Notes,
  // playhead, lyric fill and Pitch traces are drawn this much behind.
  const avOffset = useStageAvOffset();
  // `?perf`: the frame-time overlay; `?perf&lanes=8`: synthetic lanes drawn
  // instead of the Line-up's, which then show no real Player's Score (#227).
  const perf = useStagePerf(view);
  // Chosen at Start (#263) from Backstage › Options and the Song's media: the
  // video, the background image, or the blobs. Without the Song video, the
  // video still plays hidden when it carries the sound.
  const background = view.state.background;
  const synthetic = perf.state !== null;
  useEffect(
    () =>
      song.onScoring((change) => {
        if (root.current && !synthetic) {
          writeLaneScore(root.current, change.player, change.score.total);
        }
      }),
    [song, synthetic],
  );
  const attach = useCallback(
    (element: HTMLMediaElement | null) => {
      song.attach(element);
    },
    [song],
  );
  const attachVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      song.attachVideo(element);
    },
    [song],
  );
  const video = view.plan.element === "video";
  // Separate audio and video files (#212): the audio plays, the muted video
  // follows it and shows once its position reached 0.
  const videoRef = video ? attach : view.plan.follow ? attachVideo : undefined;
  return (
    <div
      ref={root}
      data-sing-scene="singing"
      data-ended={view.ended ?? undefined}
      className="h-full"
    >
      <SingScreen
        state={perf.state ?? view.state}
        clock={view.clock}
        avOffset={avOffset.seconds}
        pump={song.pump}
        backdrop={
          <SingBackdrop
            media={view.detail.media}
            showVideo={
              view.videoShown && (background?.kind ?? "video") === "video"
            }
            {...(background ? { background: background.kind } : {})}
            {...(videoRef ? { videoRef } : {})}
          />
        }
      >
        {!video && (
          <audio ref={attach} src={view.plan.url} preload="auto">
            <track kind="captions" />
          </audio>
        )}
        <SkipAhead
          introEndSeconds={view.introEndSeconds}
          breaks={view.breaks}
          clock={view.clock}
          playing={
            view.controls.phase === "playing" &&
            view.ended === null &&
            !view.playFailed
          }
          skips={skips}
          onSkip={onSkipAhead}
        />
        <ResumeCountdown state={view.controls} />
        {view.controls.phase === "paused" && view.ended === null && (
          <PauseMenu
            onControl={onControl}
            {...(onFixTiming ? { onFixTiming } : {})}
          />
        )}
        {perf.overlay}
        {view.playFailed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-10">
            <p className="rounded-card bg-surface/90 px-12 py-6 text-5xl text-ink">
              {t("stage.sing.playFailed")}
            </p>
            <div data-stage-default>
              <Button
                onPress={() => {
                  song.retryPlay();
                }}
              >
                {t("stage.sing.play")}
              </Button>
            </div>
          </div>
        )}
      </SingScreen>
    </div>
  );
}
