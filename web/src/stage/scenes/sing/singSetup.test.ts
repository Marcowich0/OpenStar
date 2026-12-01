import { describe, expect, it } from "vitest";

import type { Effects } from "../../../generated/Effects";

import { PitchBuffer } from "../../../pitch/pitchBuffer";
import {
  MIC_THRESHOLD,
  type StoredMicSettings,
} from "../../../mics/micSettings";
import { stageMicSettings } from "../../../mics/stageMicSettings";
import { STAGE_OPTIONS } from "../../../stageOptions/stageOptions";
import { createFirstSongMemory } from "./pauseHint";
import { singSetup } from "./singSetup";
import {
  LEO_SEAT,
  MIA_SEAT,
  PROFILES,
  testDetail,
  testLineUp,
  testParty,
} from "./testSong";

describe("the sing screen's state, built from the Line-up fixed at Start", () => {
  it("gives each seat a lane in its Party colour, on its Voice, at its Difficulty", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const setup = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
    });

    expect(setup.players).toEqual([
      expect.objectContaining({ memberId: 1, colour: "cherry", voice: 0 }),
      expect.objectContaining({ memberId: 2, colour: "sky", voice: 1 }),
    ]);
    const state = setup.state(setup.players.map(() => new PitchBuffer(8)));
    expect(state.voices).toHaveLength(2);
    expect(state.lanes.map((lane) => [lane.colour, lane.voice])).toEqual([
      ["cherry", 0],
      ["sky", 1],
    ]);
    expect(state.lanes.map((lane) => lane.player)).toEqual([
      {
        name: "Mia",
        avatar: { kind: "builtIn", key: "star" },
        guest: false,
        score: 0,
      },
      {
        name: "Leo",
        avatar: { kind: "builtIn", key: "cat" },
        guest: true,
        score: 0,
      },
    ]);
    expect(state.lanes.map((lane) => lane.trace?.difficulty)).toEqual([
      "hard",
      "easy",
    ]);
    expect(state.lengthSeconds).toBe(30);
    expect(state.particles).toBeDefined();
  });

  it("chooses the background at Start: blobs without a video or a background image, moving", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT], false) });
    const setup = singSetup({
      detail: testDetail(),
      party,
      profiles: PROFILES,
      reducedMotion: false,
    });
    expect(setup.state([new PitchBuffer(8)]).background).toEqual({
      kind: "blobs",
      still: false,
    });
  });

  it("shows the video, or the background image with Song video off", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT], false) });
    const detail = testDetail();
    detail.media = {
      ...detail.media,
      video: { kind: "inAudio" },
      background: "/api/songs/7/media/background",
    };
    const background = (songVideo: boolean) =>
      singSetup({
        detail,
        party,
        profiles: PROFILES,
        display: { ...STAGE_OPTIONS.defaults, songVideo },
        reducedMotion: false,
      }).state([new PitchBuffer(8)]).background?.kind;
    expect(background(true)).toBe("video");
    expect(background(false)).toBe("image");
  });

  it("keeps the blobs still with Effects off or reduced motion", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT], false) });
    const still = (effects: Effects, reducedMotion: boolean) =>
      singSetup({
        detail: testDetail(),
        party,
        profiles: PROFILES,
        display: { ...STAGE_OPTIONS.defaults, effects },
        reducedMotion,
      }).state([new PitchBuffer(8)]).background?.still;
    expect(still("full", false)).toBe(false);
    expect(still("calm", false)).toBe(false);
    expect(still("off", false)).toBe(true);
    expect(still("full", true)).toBe(true);
  });

  it("leaves out the effects and the Line rating words the Stage options switch off", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT], false) });
    const shown = singSetup({
      detail: testDetail(),
      party,
      profiles: PROFILES,
    });
    const state = shown.state([new PitchBuffer(8)]);
    expect(state.particles).toBeDefined();
    expect(state.ratings).toBeDefined();
    const hidden = singSetup({
      detail: testDetail(),
      party,
      profiles: PROFILES,
      display: {
        ...STAGE_OPTIONS.defaults,
        effects: "off",
        lineRatings: false,
      },
    });
    const bare = hidden.state([new PitchBuffer(8)]);
    expect(bare.particles).toBeUndefined();
    expect(bare.ratings).toBeUndefined();
  });

  it("gives the sing screen the Lyric size, Show next Line and Lane frosting options of Start", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT], false) });
    const plain = singSetup({
      detail: testDetail(),
      party,
      profiles: PROFILES,
    });
    expect(plain.state([new PitchBuffer(8)]).look).toEqual({
      lyricSize: "m",
      showNextLine: true,
      laneFrostingPercent: 66,
    });
    const set = singSetup({
      detail: testDetail(),
      party,
      profiles: PROFILES,
      display: {
        ...STAGE_OPTIONS.defaults,
        lyricSize: "xl",
        showNextLine: false,
        laneFrostingPercent: 40,
      },
    });
    expect(set.state([new PitchBuffer(8)]).look).toEqual({
      lyricSize: "xl",
      showNextLine: false,
      laneFrostingPercent: 40,
    });
  });

  it("keeps a particle pool for sparkles with Effects calm or full, and carries the Effects into the state", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT], false) });
    for (const effects of ["off", "calm", "full"] as const) {
      const state = singSetup({
        detail: testDetail(),
        party,
        profiles: PROFILES,
        display: { ...STAGE_OPTIONS.defaults, effects, lineRatings: true },
      }).state([new PitchBuffer(8)]);
      expect(state.effectsMode, effects).toBe(effects);
      expect(state.particles !== undefined, effects).toBe(effects !== "off");
    }
  });

  it("puts each Player's own buffer in their lane's trace, with the Mic threshold fixed at Start", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const setup = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
    });
    const buffers = [new PitchBuffer(8), new PitchBuffer(8)];
    const state = setup.state(buffers);

    expect(state.lanes[0]?.trace?.readings).toBe(buffers[0]);
    expect(state.lanes[1]?.trace?.readings).toBe(buffers[1]);
    // Nothing stored: the defaults at the reference volume.
    expect(state.lanes[0]?.trace?.judged.micThresholdDbfs).toBe(
      MIC_THRESHOLD.phoneFallbackDbfs,
    );
    expect(state.lanes[1]?.trace?.judged.micThresholdDbfs).toBe(
      MIC_THRESHOLD.localMicDefaultDbfs,
    );
    expect(state.lanes.map((lane) => lane.trace?.lostAt)).toEqual([null, null]);
  });

  it("sings a one-Voice Song's every seat on that Voice", () => {
    const party = testParty({
      lineUp: testLineUp([MIA_SEAT, { ...LEO_SEAT, voice: "p1" }]),
    });
    const setup = singSetup({
      detail: testDetail(),
      party,
      profiles: PROFILES,
    });
    expect(setup.players.map((p) => p.voice)).toEqual([0, 0]);
  });

  it("routes each seated Mic it can name on the wire to its Player", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const setup = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
      micIdFor: (mic) =>
        mic.kind === "localMic" ? { kind: "phone", phoneId: "phone-9" } : null,
    });
    expect(setup.mics).toEqual([[{ kind: "phone", phoneId: "phone-9" }, 1]]);
  });

  it("routes a seated Phone's readings by its Phone id and a seated Local mic's by its Local mic id", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const setup = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
    });
    expect(setup.mics).toEqual([
      [{ kind: "phone", phoneId: "phone-mia" }, 0],
      [{ kind: "localMic", localMicId: "browser:s:dongle:0" }, 1],
    ]);
  });

  it("gives each Player their Mic kind and the buffers' capacity", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const setup = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
    });
    expect(setup.players.map((p) => p.micKind)).toEqual(["phone", "localMic"]);
    expect(setup.capacity).toBeGreaterThan(0);
  });

  it("sings uncalibrated Mics on the defaults: a Phone 100 ms and −30 dBFS, a Local mic 0 ms and −40 dBFS at volume 80", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const setup = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
      storedFor: () => undefined,
      volume: 80,
    });
    expect(
      setup.players.map((p) => [p.micDelayMs, p.micThresholdDbfs]),
    ).toEqual([
      [100, -30],
      [0, -40],
    ]);
  });

  it("gives an uncalibrated Local mic its reported input delay as its Mic delay until it is calibrated", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const reportedInputDelayFor = (localMicId: string) =>
      localMicId === "browser:s:dongle:0" ? 9.5 : null;
    const uncalibrated = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
      storedFor: () => undefined,
      reportedInputDelayFor,
      volume: 80,
    });
    // A Phone has no reported input delay; it keeps its 100 ms default.
    expect(uncalibrated.players.map((p) => p.micDelayMs)).toEqual([100, 9.5]);
    const calibrated = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
      storedFor: (mic): StoredMicSettings | undefined =>
        mic.kind === "localMic"
          ? { calibration: { micDelayMs: 14, bleedLevelDbfs: -60 } }
          : undefined,
      reportedInputDelayFor,
      volume: 80,
    });
    expect(calibrated.players[1]?.micDelayMs).toBe(14);
  });

  it("reads the Local mics' reported input delays the Stage holds by default", () => {
    const party = testParty({ lineUp: testLineUp([LEO_SEAT]) });
    stageMicSettings().setReportedInputDelays(
      new Map([["browser:s:dongle:0", 7]]),
    );
    try {
      const setup = singSetup({
        detail: testDetail(),
        party,
        profiles: PROFILES,
        storedFor: () => undefined,
        volume: 80,
      });
      expect(setup.players[0]?.micDelayMs).toBe(7);
    } finally {
      stageMicSettings().setReportedInputDelays(new Map());
    }
  });

  it("gives each seated Mic its values stored at the current Stage output, at the volume of Start", () => {
    const party = testParty({ lineUp: testLineUp([MIA_SEAT, LEO_SEAT], true) });
    const setup = singSetup({
      detail: testDetail({ duet: true }),
      party,
      profiles: PROFILES,
      storedFor: (mic): StoredMicSettings | undefined =>
        mic.kind === "phone"
          ? { calibration: { micDelayMs: 180, bleedLevelDbfs: -42 } }
          : {
              calibration: { micDelayMs: 12, bleedLevelDbfs: -60 },
              micThreshold: { referenceDbfs: -54, setBy: "calibration" },
            },
      volume: 40,
    });
    const level = 40 * Math.log10(40 / 80);
    expect(setup.players[0]?.micDelayMs).toBe(180);
    expect(setup.players[0]?.micThresholdDbfs).toBeCloseTo(-36 + level);
    expect(setup.players[1]?.micDelayMs).toBe(12);
    expect(setup.players[1]?.micThresholdDbfs).toBeCloseTo(-54 + level);
    // The trace colours its hits by the same threshold the scorer gets.
    const state = setup.state(setup.players.map(() => new PitchBuffer(8)));
    expect(
      state.lanes.map((lane) => lane.trace?.judged.micThresholdDbfs),
    ).toEqual(setup.players.map((p) => p.micThresholdDbfs));
  });

  it("reads the Stage's loaded Mic settings by default", () => {
    stageMicSettings().set({
      stageOutput: "Speakers",
      mics: [
        {
          mic: { kind: "phone", phoneId: "phone-mia" },
          settings: { calibration: { micDelayMs: 150, bleedLevelDbfs: -50 } },
        },
      ],
    });
    try {
      const setup = singSetup({
        detail: testDetail(),
        party: testParty(),
        profiles: PROFILES,
        volume: 80,
      });
      expect(setup.players[0]?.micDelayMs).toBe(150);
      expect(setup.players[0]?.micThresholdDbfs).toBe(-44);
    } finally {
      stageMicSettings().set(null);
    }
  });

  it("counts the top band from #START to #END, where playback starts and stops", () => {
    const detail = testDetail();
    const state = (startSeconds: number | null, endSeconds: number | null) =>
      singSetup({
        detail: {
          ...detail,
          lengthSeconds: 200,
          song: {
            ...detail.song,
            headers: { ...detail.song.headers, startSeconds, endSeconds },
          },
        },
        party: testParty(),
        profiles: PROFILES,
      }).state([new PitchBuffer(8)]);
    expect(state(20, 150)).toMatchObject({
      startSeconds: 20,
      lengthSeconds: 150,
    });
    // Without #START and #END: from 0 to the audio's end.
    expect(state(null, null)).toMatchObject({
      startSeconds: 0,
      lengthSeconds: 200,
    });
  });

  it("gives the title card the Song's title, artist and cover", () => {
    const state = singSetup({
      detail: {
        ...testDetail(),
        media: { ...testDetail().media, cover: "/api/songs/7/cover" },
      },
      party: testParty(),
      profiles: PROFILES,
    }).state([new PitchBuffer(8)]);
    expect(state.song).toEqual({
      id: testDetail().id,
      title: "Test Song",
      artist: "Test Artist",
      cover: "/api/songs/7/cover",
      tileColour: "navy",
      letter: null,
    });
  });

  it("gives the title card the generated cover without a cover, its letter left for the canvas (ticket 259)", () => {
    const state = singSetup({
      detail: {
        ...testDetail(),
        media: { ...testDetail().media, cover: null },
      },
      party: testParty(),
      profiles: PROFILES,
    }).state([new PitchBuffer(8)]);
    const cover = state.song?.cover ?? "";
    expect(cover.startsWith("data:image/svg+xml")).toBe(true);
    // Drawn without its letter: the painter draws "T" in Fredoka over it.
    expect(decodeURIComponent(cover)).not.toContain("<text");
    expect(state.song).toMatchObject({ tileColour: "navy", letter: "T" });
  });

  it("shows the pause hint on the first Song since the Party started only", () => {
    const memory = createFirstSongMemory(null);
    const hint = (partyId: string, head: number) =>
      singSetup({
        detail: testDetail(),
        party: testParty({ partyId, head }),
        profiles: PROFILES,
        isFirstSong: memory.isFirstSong,
      }).state([new PitchBuffer(8)]).pauseHint;
    expect(hint("party-1", 5)).toBe("keyboard");
    // A Restart of that Song builds its state again: still the first.
    expect(hint("party-1", 5)).toBe("keyboard");
    expect(hint("party-1", 6)).toBeNull();
    expect(hint("party-2", 9)).toBe("keyboard");
  });

  it("refuses a Party with no Line-up", () => {
    expect(() =>
      singSetup({
        detail: testDetail(),
        party: testParty({ lineUp: null }),
        profiles: PROFILES,
      }),
    ).toThrow();
  });
});
