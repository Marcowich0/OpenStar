import { describe, expect, it, vi } from "vitest";

import { ApiFailure } from "../../../api/api";
import type { ClientMessage } from "../../../generated/ClientMessage";
import type { MicId } from "../../../generated/MicId";
import type { PartySnapshot } from "../../../generated/PartySnapshot";
import type { RoundOutcome } from "../../../generated/RoundOutcome";
import type { ServerMessage } from "../../../generated/ServerMessage";
import type { SongControl } from "../../../generated/SongControl";
import type { LiveClientOptions } from "../../../live/liveClient";
import { createLiveStore } from "../../../live/liveStore";
import type {
  PositionReport,
  SongEnding,
} from "../../../playback/mediaPlayback";
import { createPitchRouter } from "../../../pitch/pitchRouter";
import { frame, type SingState } from "../../sing/frame";
import { laneLayout } from "../../sing/laneLayout";
import { createSyntheticLanes } from "../../perf/syntheticLanes";
import { createStageSong, type StageSongOptions } from "./stageSong";
import { PROFILES, testDetail, testParty } from "./testSong";

const PLAYING = { requestId: 5, songId: 7, paused: false };

/** Mia's Phone as relayed readings name it. */
const MIA_MIC: MicId = { kind: "phone", phoneId: "phone-1" };

/**
 * Mia sings Beats `first`–`last` of the test Song (#GAP 1 s, 250 ms Beats)
 * in tune on her Phone (default 100 ms Mic delay), each Beat's readings
 * arriving in a burst 150 ms after it ends; the Song clock started at Stage
 * time `songStartMs`. Before the first Beat the Phone sends one quiet reading
 * during the intro, so it is never silent for the lost-Mic rule's 1 s.
 */
function sing(
  t: ReturnType<typeof setup>,
  first: number,
  last: number,
  songStartMs = 0,
) {
  const receive = (
    captureMs: number,
    pitch: number | null,
    loudness: number,
  ) => {
    t.pitch.receive(MIA_MIC, { captureMs, pitch, clarity: 0.95, loudness });
  };
  t.frames(songStartMs + 600);
  // Silence before the first Beat; only before it, so readings stay in order.
  if (first === 0) receive(songStartMs + 600, null, -90);
  for (let b = first; b <= last; b++) {
    const beatMs = songStartMs + 1000 + 250 * b;
    t.frames(beatMs + 250 + 150);
    for (const offset of [25, 85, 145, 205]) {
      receive(beatMs + offset + 100, 60, -10);
    }
  }
}

/** A playback that records what it was told; `end()` signals like the real one. */
function fakePlayback(onEnded: (how: SongEnding) => void, log: string[]) {
  return {
    clock: { songTime: () => 0 },
    start: vi.fn(() => {
      log.push("start");
      return Promise.resolve();
    }),
    pause: vi.fn(() => {
      log.push("pause");
    }),
    resume: vi.fn(() => {
      log.push("resume");
      return Promise.resolve();
    }),
    restart: vi.fn(() => {
      log.push("restart");
      return Promise.resolve();
    }),
    seek: vi.fn((seconds: number) => {
      log.push(`seek ${String(seconds)}`);
    }),
    end: vi.fn(() => {
      log.push("end");
      onEnded("ended");
    }),
    dispose: vi.fn(() => {
      log.push("dispose");
    }),
  };
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

function setup(over: Partial<StageSongOptions> = {}) {
  let handlers: Pick<LiveClientOptions, "onMessage" | "onConnection"> | null =
    null;
  const sent: ClientMessage[] = [];
  // The store hands readings and closed Mics to the router, as in the browser.
  const pitch = createPitchRouter();
  const store = createLiveStore(
    (given) => {
      handlers = given;
      return {
        send: (message) => {
          sent.push(message);
          return true;
        },
        close: () => {},
      };
    },
    undefined,
    pitch,
  );
  const server = (message: ServerMessage) => {
    handlers?.onMessage(message);
  };
  const connection = (state: "open" | "reconnecting") => {
    handlers?.onConnection(state);
  };
  connection("open");
  server({
    type: "liveState",
    stageId: "main",
    party: testParty(),
    isStage: true,
  });

  const log: string[] = [];
  let ended: ((how: SongEnding) => void) | null = null;
  let report: ((at: PositionReport) => void) | null = null;
  let nowMs = 1_700_000_000_000;
  let resumeLater: (() => void) | null = null;
  const rounds: RoundOutcome[] = [];
  const loadSong = vi.fn(() => Promise.resolve(testDetail()));
  let playback: ReturnType<typeof fakePlayback> | null = null;
  let playbackArgs: Parameters<StageSongOptions["createPlayback"]>[0] | null =
    null;
  let stageMs = 0;
  let nextFrame: (() => void) | null = null;
  const song = createStageSong({
    store,
    loadSong,
    profiles: () => PROFILES,
    pitch,
    createPlayback: (args) => {
      const { onEnded, onReport } = args;
      playbackArgs = args;
      ended = onEnded;
      report = onReport;
      playback = fakePlayback(onEnded, log);
      return playback;
    },
    resumeAudio: () => Promise.resolve(),
    postRound: (outcome) => {
      rounds.push(outcome);
      return Promise.resolve();
    },
    now: () => nowMs,
    wait: () => Promise.resolve(),
    schedule: (run) => {
      resumeLater = run;
      return () => {
        resumeLater = null;
      };
    },
    stageNow: () => stageMs,
    requestFrame: (callback) => {
      nextFrame = callback;
      return 1;
    },
    cancelFrame: () => {
      nextFrame = null;
    },
    micIdFor: (mic) =>
      mic.kind === "phone" && mic.phoneId === "phone-mia" ? MIA_MIC : null,
    ...over,
  });

  const party = (over: Partial<PartySnapshot>) => {
    server({
      type: "partyChanged",
      party: testParty(over),
      change: {
        actor: { kind: "stage" },
        event: {
          code: "songStarted",
          params: { requestId: 5, songId: 7, title: "Test Song" },
        },
      },
    });
  };
  const control = (c: SongControl) => {
    server({ type: "controlSong", requestId: 5, songId: 7, control: c });
  };
  /** Start as the server sends it: the Party says it plays, then the control. */
  const start = async () => {
    party({ playing: PLAYING });
    control("start");
    await flush();
    song.attach({} as HTMLMediaElement);
    await flush();
  };
  const reported = () => rounds.filter((r) => r.ended !== "skipped");

  return {
    song,
    store,
    server,
    party,
    control,
    start,
    sent,
    log,
    rounds,
    pitch,
    loadSong,
    reportedRounds: reported,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    connection,
    playedOut: () => ended?.("played"),
    /** The playback reports where the Song stands (start, pause, ...). */
    report: (at: PositionReport) => report?.(at),
    countdownDone: () => {
      // The countdown's steps and its end are all scheduled; run them all.
      resumeLater?.();
    },
    playback: () => playback,
    /** What the playback was made with. */
    playbackArgs: () => playbackArgs,
    /** Moves the Stage clock to `ms`, running an animation frame every 20 ms. */
    frames(ms: number) {
      while (stageMs < ms) {
        stageMs = Math.min(stageMs + 20, ms);
        nextFrame?.();
      }
    },
    framesRunning: () => nextFrame !== null,
    /** The Stage clock, ms. */
    stageNow: () => stageMs,
  };
}

describe("the Stage plays the head's Request", () => {
  it("loads the head's Song on Start and plays it from #START once the media is there", async () => {
    const t = setup();
    t.party({ playing: PLAYING });
    t.control("start");
    expect(t.song.view().kind).toBe("loading");
    await flush();
    expect(t.loadSong).toHaveBeenCalledWith(7);
    const view = t.song.view();
    expect(view.kind).toBe("singing");
    if (view.kind !== "singing") return;
    expect(view.plan.startSeconds).toBe(0);
    expect(view.state.lanes).toHaveLength(1);
    expect(t.log).toEqual([]);

    t.song.attach({} as HTMLMediaElement);
    await flush();
    expect(t.log).toEqual(["start"]);
  });

  it("starts the Pitch router with one buffer per Player, the lanes reading them", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    expect(t.pitch.buffers()).toHaveLength(1);
    expect(view.state.lanes[0]?.trace?.readings).toBe(t.pitch.buffers()[0]);
  });

  it("fixes the Mic thresholds at the OpenStar volume of Start", async () => {
    const t = setup();
    t.server({ type: "volume", volume: 40, stepped: false });
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    // A Phone's fallback −30 dBFS at volume 80, 40·log10(40/80) dB lower at 40.
    expect(view.state.lanes[0]?.trace?.judged.micThresholdDbfs).toBeCloseTo(
      -30 + 40 * Math.log10(40 / 80),
    );
  });

  it("acts on Pause, Resume (after the 3-2-1 countdown) and Restart from the server", async () => {
    const t = setup();
    await t.start();

    t.control("pause");
    expect(t.log.at(-1)).toBe("pause");
    expect(t.song.view()).toMatchObject({ controls: { phase: "paused" } });

    t.control("resume");
    expect(t.song.view()).toMatchObject({
      controls: { phase: "countdown", count: 3 },
    });
    expect(t.log.at(-1)).toBe("pause");
    t.countdownDone();
    expect(t.log.at(-1)).toBe("resume");

    const buffer = t.pitch.buffers()[0];
    if (!buffer) throw new Error("no buffer");
    const clear = vi.spyOn(buffer, "clear");
    t.control("restart");
    expect(t.log.at(-1)).toBe("restart");
    expect(clear).toHaveBeenCalledOnce();
  });

  it("passes each position report of the playback to the server, with the Song's length", async () => {
    const t = setup();
    await t.start();
    const reports = () =>
      t.sent.filter((message) => message.type === "reportSongPosition");
    expect(reports()).toEqual([]);
    t.report({ positionSeconds: 0, rate: 1 });
    t.report({ positionSeconds: 4.5, rate: 0 });
    expect(reports()).toEqual([
      {
        type: "reportSongPosition",
        requestId: 5,
        positionSeconds: 0,
        rate: 1,
        lengthSeconds: 30,
        introEndSeconds: null,
        breaks: [],
      },
      {
        type: "reportSongPosition",
        requestId: 5,
        positionSeconds: 4.5,
        rate: 0,
        lengthSeconds: 30,
        introEndSeconds: null,
        breaks: [],
      },
    ]);
    // Frames between reports send nothing: no position stream.
    t.frames(5_000);
    expect(reports()).toHaveLength(2);
  });

  it("pumps the Pitch router's sources (the Local mics' reading rings) at the start of every scoring frame", async () => {
    const t = setup();
    await t.start();
    let pumps = 0;
    t.pitch.addSource(() => {
      pumps++;
    });
    t.frames(200);
    expect(pumps).toBe(10);
  });

  it("reports where Skip intro lands, for a Song with an Intro", async () => {
    // The first Note at 20 s: Skip intro lands 3 s before it.
    const t = setup({
      loadSong: () =>
        Promise.resolve(testDetail({ headers: { gapSeconds: 20 } })),
    });
    await t.start();
    const view = t.song.view();
    expect(view.kind === "singing" && view.introEndSeconds).toBe(17);
    t.report({ positionSeconds: 0, rate: 1 });
    expect(t.sent.at(-1)).toMatchObject({
      type: "reportSongPosition",
      introEndSeconds: 17,
    });
  });

  it("stops at #END when the Song has one: the length the Remotes are told", async () => {
    const t = setup({
      loadSong: () =>
        Promise.resolve(testDetail({ headers: { endSeconds: 20 } })),
    });
    await t.start();
    t.report({ positionSeconds: 0, rate: 1 });
    expect(t.sent.at(-1)).toMatchObject({
      type: "reportSongPosition",
      lengthSeconds: 20,
    });
  });

  it("ignores controls for another Request", async () => {
    const t = setup();
    await t.start();
    t.server({
      type: "controlSong",
      requestId: 99,
      songId: 7,
      control: "pause",
    });
    expect(t.log).toEqual(["start"]);
  });

  it("reports the ended round once when End stops it, one Score per seat", async () => {
    const t = setup();
    await t.start();
    t.control("end");
    expect(t.log.at(-1)).toBe("end");
    await flush();
    expect(t.reportedRounds()).toEqual([
      {
        songId: 7,
        requestId: 5,
        noteFingerprint: "f1ng3rpr1nt",
        partyId: "party-1",
        mode: "normal",
        startedAtMs: 1_700_000_000_000,
        ended: "ended",
        scores: [
          expect.objectContaining({
            player: { kind: "profile", profileId: 11 },
            voice: 0,
            difficulty: "hard",
            total: 0,
            micKind: "phone",
            unfinished: true,
            beatRange: { firstBeat: 0, lastBeat: 15 },
          }),
        ],
      },
    ]);
    expect(t.song.view()).toMatchObject({ ended: "ended" });
    // A second End, or the media ending after all, raises nothing more.
    t.control("end");
    t.playedOut();
    await flush();
    expect(t.reportedRounds()).toHaveLength(1);
    expect(t.pitch.buffers()).toHaveLength(0);
  });

  it("reports an End that comes while the Song still loads once it has loaded, nothing sung", async () => {
    const t = setup();
    t.party({ playing: PLAYING });
    t.control("start");
    t.control("end");
    await flush();
    expect(t.reportedRounds()).toEqual([
      expect.objectContaining({
        requestId: 5,
        ended: "ended",
        scores: [
          expect.objectContaining({
            player: { kind: "profile", profileId: 11 },
            total: 0,
            unfinished: true,
            beatValues: Array.from({ length: 16 }, () => ({ kind: "noVoice" })),
          }),
        ],
      }),
    ]);
    t.song.attach({} as HTMLMediaElement);
    await flush();
    expect(t.log).toEqual([]);
  });

  it("reports the played round once when it plays out", async () => {
    const t = setup();
    await t.start();
    t.playedOut();
    t.playedOut();
    await flush();
    expect(t.reportedRounds()).toEqual([
      expect.objectContaining({ requestId: 5, ended: "played" }),
    ]);
    expect(t.song.lastRound()).toMatchObject({
      requestId: 5,
      ended: "played",
      startedAtMs: 1_700_000_000_000,
    });
  });

  it("stops the Song on Skip and reports the skipped round once, with no Scores", async () => {
    const t = setup();
    await t.start();
    t.party({ playing: null });
    t.control("skip");
    await flush();
    expect(t.log.at(-1)).toBe("dispose");
    expect(t.reportedRounds()).toEqual([]);
    expect(t.rounds).toEqual([
      {
        songId: 7,
        requestId: 5,
        noteFingerprint: "f1ng3rpr1nt",
        partyId: "party-1",
        mode: "normal",
        startedAtMs: 1_700_000_000_000,
        ended: "skipped",
        scores: [],
      },
    ]);
    expect(t.song.view().kind).toBe("idle");
    expect(t.pitch.buffers()).toHaveLength(0);
  });

  it("reports a Skip that comes while the Song still loads, once it has loaded", async () => {
    const t = setup();
    t.party({ playing: PLAYING });
    t.control("start");
    t.party({ playing: null });
    t.control("skip");
    await flush();
    expect(t.rounds).toHaveLength(1);
    expect(t.song.view().kind).toBe("idle");
  });

  it("applies a Pause that came while the Song loaded once it plays", async () => {
    const t = setup();
    t.party({ playing: PLAYING });
    t.control("start");
    t.party({ playing: { ...PLAYING, paused: true } });
    t.control("pause");
    await flush();
    t.song.attach({} as HTMLMediaElement);
    await flush();
    expect(t.log).toEqual(["start", "pause"]);
  });

  it("stops and reports nothing when the Stage's connection drops mid-Song", async () => {
    const t = setup();
    await t.start();
    t.connection("reconnecting");
    expect(t.log.at(-1)).toBe("dispose");
    expect(t.reportedRounds()).toEqual([]);
    expect(t.rounds).toEqual([]);
    expect(t.song.view().kind).toBe("idle");
  });

  it("stops when the Party no longer plays the Song (the server dropped it)", async () => {
    const t = setup();
    await t.start();
    t.party({ playing: null });
    expect(t.log.at(-1)).toBe("dispose");
    expect(t.reportedRounds()).toEqual([]);
  });

  it("does not play a Song it never heard Start for (a reloaded Stage)", async () => {
    const t = setup();
    t.party({ playing: PLAYING });
    await flush();
    t.song.attach({} as HTMLMediaElement);
    await flush();
    expect(t.song.view().kind).toBe("idle");
    expect(t.log).toEqual([]);
  });

  it("offers to play again when the browser refused to play", async () => {
    let refuse = true;
    const t = setup({
      resumeAudio: () =>
        refuse ? Promise.reject(new Error("no gesture")) : Promise.resolve(),
    });
    await t.start();
    expect(t.song.view()).toMatchObject({ playFailed: true });
    refuse = false;
    t.song.retryPlay();
    await flush();
    expect(t.song.view()).toMatchObject({ playFailed: false });
    expect(t.log).toEqual(["start"]);
  });

  it("scores Mia live: the running Score reaches her lane, and the round carries the outcome", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    const totals: number[] = [];
    t.song.onScoring((change) => totals.push(change.score.total));
    view.clock.play(); // the media plays from Stage time 0

    sing(t, 0, 3); // each Beat delivered 150 ms after it ends
    // Nothing comes after Beat 3: it is final once the judged point is at
    // its most behind, 2.0 s + 100 ms Mic delay + 400 ms.
    t.frames(2520);
    // 12 scored Beats: 750 points each.
    expect(view.state.lanes[0]?.player?.score).toBe(3000);
    expect(totals.at(-1)).toBe(3000);

    t.playedOut();
    expect(t.framesRunning()).toBe(false);
    const round = t.song.lastRound();
    expect(round?.scoring.noteFingerprint).toBe("f1ng3rpr1nt");
    expect(round?.scoring.players).toEqual([
      expect.objectContaining({
        voice: 0,
        difficulty: "hard",
        micKind: "phone",
        beatRange: { firstBeat: 0, lastBeat: 15 },
        score: { total: 3000, notes: 3000, golden: 0, lineBonus: 0 },
        finished: false,
        micLost: false,
      }),
    ]);
  });

  it("starts the Score over on Restart", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 3);
    t.frames(2520);
    expect(view.state.lanes[0]?.player?.score).toBe(3000);

    t.control("restart");
    view.clock.seek(0); // the media's Restart re-anchors the clock
    expect(view.state.lanes[0]?.player?.score).toBe(0);
    sing(t, 0, 0, 2520); // Song time 0 at the Restart, Stage 2520 ms
    t.frames(4700); // Beat 0 final by 1.25 s + 100 + 400 ms after the Restart
    expect(view.state.lanes[0]?.player?.score).toBe(750);
  });

  it("starts the round when the Song last started from its beginning: after the last Restart", async () => {
    const t = setup();
    t.setNow(1_000);
    await t.start();
    t.setNow(5_000);
    t.control("restart");
    t.setNow(9_000);
    t.control("end");
    await flush();
    expect(t.reportedRounds()).toEqual([
      expect.objectContaining({ startedAtMs: 5_000 }),
    ]);
  });

  it("sends the same outcome again when the answer is lost, and stops on a refusal", async () => {
    const answers: (() => Promise<unknown>)[] = [
      () => Promise.reject(new ApiFailure({ kind: "network" })),
      () => Promise.reject(new ApiFailure({ kind: "unexpected", status: 502 })),
      () => Promise.resolve(),
    ];
    const posted: RoundOutcome[] = [];
    const t = setup({
      postRound: (outcome) => {
        posted.push(outcome);
        return (answers.shift() ?? (() => Promise.resolve()))();
      },
    });
    await t.start();
    t.control("end");
    await flush();
    await flush();
    expect(posted).toHaveLength(3);
    expect(posted[1]).toEqual(posted[0]);
    expect(posted[2]).toEqual(posted[0]);

    const refusedPosts: RoundOutcome[] = [];
    const r = setup({
      postRound: (outcome) => {
        refusedPosts.push(outcome);
        return Promise.reject(
          new ApiFailure({
            kind: "refused",
            status: 409,
            error: { code: "noSongPlaying" },
          }),
        );
      },
    });
    await r.start();
    r.control("end");
    await flush();
    await flush();
    expect(refusedPosts).toHaveLength(1);
  });

  it("greys Mia's lane while her Mic is lost: the Notes go on, the Score freezes, the Song never pauses", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    const scores: { notes: number }[] = [];
    t.song.onScoring((change) => scores.push(change.score));
    view.clock.play();
    sing(t, 0, 3);
    t.frames(2400);
    const lane = view.state.lanes[0];
    expect(lane?.trace?.lostAt).toBeNull();

    // Her Phone's connection closes, and no reading comes for a while.
    t.server({ type: "micClosed", mic: MIA_MIC });
    t.frames(4000);
    // Lost from the first frame after the close, in Song time.
    expect(lane?.trace?.lostAt).toBeGreaterThanOrEqual(2.4);
    expect(lane?.trace?.lostAt).toBeLessThanOrEqual(2.44);
    // No Note points while lost (a Line that ends still gets its bonus).
    expect(scores.at(-1)?.notes).toBe(3000);
    expect(t.song.view()).toMatchObject({ controls: { phase: "playing" } });
    expect(t.log).toEqual(["start"]);
    expect(t.store.getSnapshot().toasts).toEqual([]);
  });

  it("returns Mia's lane when her Mic is back, with a toast saying so", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 1);
    t.server({ type: "micClosed", mic: MIA_MIC });
    t.frames(2000);
    const lane = view.state.lanes[0];
    expect(lane?.trace?.lostAt).not.toBeNull();

    // A reading from her Mic again: it is back.
    t.pitch.receive(MIA_MIC, {
      captureMs: 2000,
      pitch: 60,
      clarity: 0.95,
      loudness: -10,
    });
    t.frames(2040);
    expect(lane?.trace?.lostAt).toBeNull();
    expect(t.store.getSnapshot().toasts).toEqual([
      expect.objectContaining({
        actor: { kind: "member", memberId: 1 },
        event: { code: "backOnMic", params: { memberId: 1, name: "Mia" } },
      }),
    ]);
    // A Restart is not a return: no second toast.
    t.control("restart");
    expect(t.store.getSnapshot().toasts).toHaveLength(1);
  });
});

describe("a Song with separate audio and video files (ticket 212)", () => {
  /** The test Song, its video a separate file that starts 2 s into the audio. */
  function separate() {
    const detail = testDetail();
    return {
      ...detail,
      media: {
        ...detail.media,
        video: {
          kind: "file" as const,
          file: { url: "/api/songs/7/media/video", native: true },
          gapSeconds: -2,
        },
      },
    };
  }

  it("plays once both the audio and the following video are there, and hands the video over", async () => {
    const t = setup({ loadSong: vi.fn(() => Promise.resolve(separate())) });
    t.party({ playing: PLAYING });
    t.control("start");
    await flush();
    t.song.attach({} as HTMLMediaElement);
    await flush();
    expect(t.log).toEqual([]);
    const video = { muted: false } as HTMLVideoElement;
    t.song.attachVideo(video);
    await flush();
    expect(t.log).toEqual(["start"]);
    expect(t.playbackArgs()?.video).toBe(video);
    expect(t.playbackArgs()?.plan.follow).toEqual({
      url: "/api/songs/7/media/video",
      gapSeconds: -2,
    });
  });

  it("shows the background until the playback says the video reached 0", async () => {
    const t = setup({ loadSong: vi.fn(() => Promise.resolve(separate())) });
    t.party({ playing: PLAYING });
    t.control("start");
    await flush();
    t.song.attachVideo({} as HTMLVideoElement);
    t.song.attach({} as HTMLMediaElement);
    await flush();
    const shown = () => {
      const view = t.song.view();
      return view.kind === "singing" ? view.videoShown : null;
    };
    expect(shown()).toBe(false);
    t.playbackArgs()?.onVideoShown(true);
    expect(shown()).toBe(true);
    // A Restart before position 0 puts the background back.
    t.playbackArgs()?.onVideoShown(false);
    expect(shown()).toBe(false);
  });

  it("shows a video in the audio file at once, and needs no second element", async () => {
    const detail = testDetail();
    const t = setup({
      loadSong: vi.fn(() =>
        Promise.resolve({
          ...detail,
          media: { ...detail.media, video: { kind: "inAudio" as const } },
        }),
      ),
    });
    await t.start();
    expect(t.log).toEqual(["start"]);
    const view = t.song.view();
    expect(view.kind === "singing" && view.videoShown).toBe(true);
    expect(t.playbackArgs()?.video).toBeNull();
  });
});

describe("the Score on each seat's Phone", () => {
  const lineScores = (sent: ClientMessage[]) =>
    sent.filter((message) => message.type === "reportLineScore");

  it("reports each Player's running total at each Line end, not between", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();

    sing(t, 0, 3);
    t.frames(2400);
    // Mid-Line: the Score moved, but nothing is reported yet.
    expect(view.state.lanes[0]?.player?.score).toBeGreaterThan(0);
    expect(lineScores(t.sent)).toEqual([]);

    sing(t, 4, 7);
    t.frames(4500); // the first Line ends at Beat 10
    const total = view.state.lanes[0]?.player?.score ?? -1;
    expect(lineScores(t.sent)).toEqual([
      { type: "reportLineScore", requestId: 5, seat: 0, total },
    ]);
  });

  it("reports 0 after a Restart", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 7);
    t.frames(4500);
    t.control("restart");
    expect(lineScores(t.sent).at(-1)).toEqual({
      type: "reportLineScore",
      requestId: 5,
      seat: 0,
      total: 0,
    });
  });
});

describe("Line ratings on the sing screen (ticket 216)", () => {
  const shown = (state: SingState) =>
    frame(state, 0, laneLayout(state.lanes.length)).filter(
      (entry) => entry.type === "lineRating",
    );

  it("pops the rating and throws Perfect! confetti from Mia's header when her Line ends", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();

    sing(t, 0, 3);
    t.frames(2400);
    // Mid-Line: no rating yet.
    expect(shown(view.state)).toEqual([]);
    expect(view.state.particles?.live).toBe(0);

    sing(t, 4, 7);
    t.frames(4500); // the first Line ends at Beat 10, every Note hit
    expect(shown(view.state)).toEqual([
      expect.objectContaining({
        lane: 0,
        word: "sing.lineRating.perfect",
      }),
    ]);
    expect(view.state.particles?.live).toBe(30);
  });

  it("clears the pops and the confetti on Restart", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 7);
    t.frames(4500);
    expect(shown(view.state)).toHaveLength(1);
    t.control("restart");
    expect(shown(view.state)).toEqual([]);
    expect(view.state.particles?.live).toBe(0);
  });
});

describe("synthetic lanes on the sing screen (ticket 227)", () => {
  it("scores and stores nothing from them, only the seated Players", async () => {
    const t = setup();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    // Eight lanes singing the test Song's Notes loudly and in tune.
    const synthetic = createSyntheticLanes({
      base: view.state,
      count: 8,
      runs: [
        {
          kind: "singing",
          micDelayMs: 100,
          readings: Array.from({ length: 600 }, (_, i) => [
            i * 10,
            60,
            0.95,
            -10,
          ]),
        },
      ],
      clock: view.clock,
      now: t.stageNow,
    });
    for (let ms = 20; ms <= 6000; ms += 20) {
      t.frames(ms);
      synthetic.tick();
    }
    t.control("end");
    await flush();

    expect(
      synthetic.state.lanes.every(
        (lane) => (lane.trace?.readings.size ?? 0) > 0,
      ),
    ).toBe(true);
    // Mia, the one seat, sang nothing: her Line ends report 0 and nothing
    // reports a synthetic lane; the round holds her alone, at 0.
    const lineScores = t.sent.filter((m) => m.type === "reportLineScore");
    expect(lineScores.length).toBeGreaterThan(0);
    for (const message of lineScores) {
      expect(message).toMatchObject({ seat: 0, total: 0 });
    }
    expect(t.reportedRounds()).toHaveLength(1);
    expect(t.reportedRounds()[0]?.scores).toEqual([
      expect.objectContaining({ total: 0 }),
    ]);
    expect(view.state.lanes).toHaveLength(1);
  });
});

describe("Skip intro", () => {
  const withIntro = () =>
    Promise.resolve(testDetail({ headers: { gapSeconds: 20 } }));

  it("seeks to just before the first Note while the Song plays its Intro", async () => {
    const t = setup({ loadSong: withIntro, skipIntros: () => false });
    await t.start();
    t.control("skipIntro");
    expect(t.log).toEqual(["start", "seek 17"]);
  });

  it("does nothing while paused or counting down, or for a Song without an Intro", async () => {
    const t = setup({ loadSong: withIntro, skipIntros: () => false });
    await t.start();
    t.control("pause");
    t.control("skipIntro");
    t.control("resume");
    t.control("skipIntro");
    expect(t.log).toEqual(["start", "pause"]);

    const short = setup({ skipIntros: () => false });
    await short.start();
    const view = short.song.view();
    expect(view.kind === "singing" && view.introEndSeconds).toBeNull();
    short.control("skipIntro");
    expect(short.log).toEqual(["start"]);
  });

  it("starts past the Intro with the Stage option on, leaving nothing to skip", async () => {
    const t = setup({ loadSong: withIntro, skipIntros: () => true });
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    // Where the Song starts, and where a Restart goes back to.
    expect(view.plan.startSeconds).toBe(17);
    expect(view.introEndSeconds).toBeNull();
    t.report({ positionSeconds: 17, rate: 1 });
    expect(t.sent.at(-1)).toMatchObject({ introEndSeconds: null });
    t.control("skipIntro");
    expect(t.log).toEqual(["start"]);
  });

  it("leaves a Song without an Intro as it is with the Stage option on", async () => {
    const t = setup({ skipIntros: () => true });
    await t.start();
    const view = t.song.view();
    expect(view.kind === "singing" && view.plan.startSeconds).toBe(0);
  });
});

describe("Skip break", () => {
  /**
   * The test Song with a Note at Beat 100 (26 s) after 21 s of nothing sung:
   * a Break offered from 7 s, landing at 23 s.
   */
  const withBreak = () => {
    const detail = testDetail();
    detail.song.voices[0]?.lines.push({
      notes: [
        {
          kind: "normal",
          start: 100,
          length: 4,
          pitch: 0,
          text: "la ",
          line: 9,
        },
      ],
      end: null,
    });
    return Promise.resolve(detail);
  };

  it("reports the Song's Breaks with every position report", async () => {
    const t = setup({ loadSong: withBreak });
    await t.start();
    const view = t.song.view();
    expect(view.kind === "singing" && view.breaks).toEqual([
      { startSeconds: 7, endSeconds: 23 },
    ]);
    t.report({ positionSeconds: 0, rate: 1 });
    expect(t.sent.at(-1)).toMatchObject({
      type: "reportSongPosition",
      breaks: [{ startSeconds: 7, endSeconds: 23 }],
    });
  });

  it("seeks to just before the next Note while the Song plays in a Break", async () => {
    const t = setup({ loadSong: withBreak });
    await t.start();
    // The fake playback never moves the Song clock: put it in the Break.
    t.playbackArgs()?.clock.seek(12);
    t.control("skipBreak");
    expect(t.log).toEqual(["start", "seek 23"]);
  });

  it("does nothing outside a Break, or while paused or counting down", async () => {
    const t = setup({ loadSong: withBreak });
    await t.start();
    t.control("skipBreak");
    t.playbackArgs()?.clock.seek(12);
    t.control("pause");
    t.control("skipBreak");
    t.control("resume");
    t.control("skipBreak");
    expect(t.log).toEqual(["start", "pause"]);
  });
});

describe("the game sounds of the sing screen (ticket 262)", () => {
  /** The sounds asked for, each with the Stage time it was asked at. */
  function withSounds(over: Partial<StageSongOptions> = {}) {
    const played: { name: string; at: number }[] = [];
    let t: ReturnType<typeof setup> | null = null;
    const record = (name: string) => () => {
      played.push({ name, at: t?.stageNow() ?? 0 });
    };
    t = setup({
      sounds: {
        countdown: record("countdown"),
        go: record("go"),
        linePerfect: record("linePerfect"),
        goldenHit: record("goldenHit"),
      },
      ...over,
    });
    return { t, names: () => played.map((p) => p.name), played };
  }

  it("plays go once the Song starts playing", async () => {
    const { t, names } = withSounds();
    t.party({ playing: PLAYING });
    t.control("start");
    await flush();
    expect(names()).toEqual([]);
    t.song.attach({} as HTMLMediaElement);
    await flush();
    expect(names()).toEqual(["go"]);
  });

  it("blips each number of the resume countdown, then plays go", async () => {
    const runs: (() => void)[] = [];
    const { t, names } = withSounds({
      schedule: (run) => {
        runs.push(run);
        return () => {};
      },
    });
    await t.start();
    t.control("pause");
    t.control("resume");
    expect(names()).toEqual(["go", "countdown"]);
    for (const run of runs) run();
    expect(names()).toEqual([
      "go",
      "countdown",
      "countdown",
      "countdown",
      "go",
    ]);
  });

  it("plays go at once after a pause with no countdown", async () => {
    const { t, names } = withSounds({ countdownFrom: () => 0 });
    await t.start();
    t.control("pause");
    t.control("resume");
    expect(names()).toEqual(["go", "go"]);
  });

  it("plays go once for a Restart, whether playing, paused or counting down", async () => {
    const runs: (() => void)[] = [];
    const { t, names } = withSounds({
      schedule: (run) => {
        runs.push(run);
        return () => {};
      },
    });
    await t.start();
    t.control("restart");
    expect(names()).toEqual(["go", "go"]);
    t.control("pause");
    t.control("restart");
    expect(names()).toEqual(["go", "go", "go"]);
    t.control("pause");
    t.control("resume");
    t.control("restart");
    expect(names()).toEqual(["go", "go", "go", "countdown", "go"]);
  });

  it("plays linePerfect when Mia's Line ends Perfect!", async () => {
    const { t, names } = withSounds();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 3);
    t.frames(2400);
    expect(names()).not.toContain("linePerfect");
    sing(t, 4, 7);
    t.frames(4500);
    expect(names().filter((n) => n === "linePerfect")).toHaveLength(1);
  });

  it("plays no linePerfect for a Line that is not Perfect!", async () => {
    const { t, names } = withSounds();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 1); // half the first Line
    t.frames(4500);
    expect(names()).not.toContain("linePerfect");
  });

  it("glints while Mia hits a golden Note, at most once per 250 ms", async () => {
    const golden = testDetail();
    for (const n of golden.song.voices[0]?.lines[0]?.notes ?? []) {
      n.kind = "golden";
    }
    const { t, played } = withSounds({
      loadSong: () => Promise.resolve(golden),
    });
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 7);
    const glints = played.filter((p) => p.name === "goldenHit");
    expect(glints.length).toBeGreaterThan(1);
    for (let i = 1; i < glints.length; i++) {
      expect(
        (glints[i]?.at ?? 0) - (glints[i - 1]?.at ?? 0),
      ).toBeGreaterThanOrEqual(250);
    }
  });

  it("does not glint on normal Notes", async () => {
    const { t, names } = withSounds();
    await t.start();
    const view = t.song.view();
    if (view.kind !== "singing") throw new Error("not singing");
    view.clock.play();
    sing(t, 0, 7);
    t.frames(4500);
    expect(names()).not.toContain("goldenHit");
  });
});
