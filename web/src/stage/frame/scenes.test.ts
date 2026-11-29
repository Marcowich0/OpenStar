import { describe, expect, it } from "vitest";

import type { PartySnapshot } from "../../generated/PartySnapshot";
import type { StageState } from "../../live/liveState";
import { SCENE_RULES, browsedScene, pickScene } from "./scenes";

const party = (over: Partial<PartySnapshot> = {}): PartySnapshot => ({
  partyId: "p",
  stageId: "main",
  joinCode: "4821",
  startedAtMs: 1,
  members: [],
  phones: [],
  queue: [],
  head: null,
  lineUp: null,
  playing: null,
  results: null,
  localMics: [],
  ...over,
});

const stage = (over: Partial<StageState> = {}): StageState => ({
  stageId: "main",
  party: party(),
  isStage: true,
  stageMoved: false,
  ...over,
});

const request = {
  requestId: 1,
  kind: "song" as const,
  songId: 1,
  requestedPlayers: [],
  adder: null,
};

describe("pickScene", () => {
  it("rests on the song browser with an empty Queue", () => {
    expect(pickScene(stage())).toBe("songBrowser");
  });

  it("shows the song browser before the server has told the state", () => {
    expect(pickScene(null)).toBe("songBrowser");
    expect(pickScene(stage({ party: null }))).toBe("songBrowser");
  });

  it("shows the Line-up once the Queue has a head", () => {
    expect(
      pickScene(stage({ party: party({ queue: [request], head: 1 }) })),
    ).toBe("lineUp");
  });

  it("shows the sing screen while the head's Song plays, paused or not", () => {
    const playing = { requestId: 1, songId: 1, paused: false };
    expect(
      pickScene(
        stage({ party: party({ queue: [request], head: 1, playing }) }),
      ),
    ).toBe("sing");
    expect(
      pickScene(
        stage({
          party: party({
            queue: [request],
            head: 1,
            playing: { ...playing, paused: true },
          }),
        }),
      ),
    ).toBe("sing");
  });

  it("shows the results once the Song ended, before any Line-up", () => {
    const results = {
      requestId: 1,
      songId: 1,
      ended: "played" as const,
      players: [],
    };
    expect(pickScene(stage({ party: party({ results }) }))).toBe("results");
    expect(
      pickScene(
        stage({ party: party({ results, queue: [request], head: 1 }) }),
      ),
    ).toBe("results");
  });

  it("shows Stage moved here on a browser that stopped being the Stage", () => {
    expect(
      pickScene(
        stage({
          isStage: false,
          stageMoved: true,
          party: party({ queue: [request], head: 1 }),
        }),
      ),
    ).toBe("stageMoved");
  });
});

describe("browsedScene", () => {
  const waiting = stage({ party: party({ queue: [request], head: 1 }) });
  const browse = (s: StageState | null, browsing: number | null) =>
    browsedScene(pickScene(s), s, browsing);

  it("shows the server's scene when the Stage browses nothing", () => {
    expect(browse(waiting, null)).toEqual({ scene: "lineUp", browsing: null });
    expect(browse(stage(), null)).toEqual({
      scene: "songBrowser",
      browsing: null,
    });
  });

  it("shows the song browser over the same head's waiting Line-up", () => {
    expect(browse(waiting, 1)).toEqual({ scene: "songBrowser", browsing: 1 });
  });

  it("stays on the song browser over the head the browser's + Queue made", () => {
    expect(browsedScene(pickScene(waiting), waiting, null, true)).toEqual({
      scene: "songBrowser",
      browsing: 1,
    });
    // Until that head appears, the song browser shows as usual.
    expect(browsedScene(pickScene(stage()), stage(), null, true)).toEqual({
      scene: "songBrowser",
      browsing: null,
    });
  });

  it("brings the Line-up back once the head is a different Request", () => {
    const next = stage({
      party: party({ queue: [{ ...request, requestId: 2 }], head: 2 }),
    });
    expect(browse(next, 1)).toEqual({ scene: "lineUp", browsing: null });
  });

  it("ends when the Queue empties, a Song plays, results show or the Stage moved", () => {
    expect(browse(stage(), 1)).toEqual({
      scene: "songBrowser",
      browsing: null,
    });
    const playing = { requestId: 1, songId: 1, paused: false };
    expect(
      browse(
        stage({ party: party({ queue: [request], head: 1, playing }) }),
        1,
      ),
    ).toEqual({ scene: "sing", browsing: null });
    const results = {
      requestId: 1,
      songId: 1,
      ended: "played" as const,
      players: [],
    };
    expect(
      browse(
        stage({ party: party({ queue: [request], head: 1, results }) }),
        1,
      ),
    ).toEqual({ scene: "results", browsing: null });
    expect(browse({ ...waiting, stageMoved: true }, 1)).toEqual({
      scene: "stageMoved",
      browsing: null,
    });
  });
});

describe("SCENE_RULES", () => {
  it("hides the pill row and refuses overlays during a Song", () => {
    expect(SCENE_RULES.sing).toEqual({
      pillRow: false,
      setup: false,
      overlays: false,
    });
  });

  it("holds Setup in the pill row on the song browser and the Line-up only", () => {
    expect(SCENE_RULES.songBrowser.setup).toBe(true);
    expect(SCENE_RULES.lineUp.setup).toBe(true);
    expect(SCENE_RULES.results.setup).toBe(false);
    expect(SCENE_RULES.results.pillRow).toBe(true);
  });

  it("gives the old Stage no controls but its own", () => {
    expect(SCENE_RULES.stageMoved).toEqual({
      pillRow: false,
      setup: false,
      overlays: false,
    });
  });
});
