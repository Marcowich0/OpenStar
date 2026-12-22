import { describe, expect, it } from "vitest";

import type { Job } from "../generated/Job";
import type { JobState } from "../generated/JobState";
import { downloadActivity, downloadsByUsdbId, RECENT_MS } from "./activity";

const NOW = 1_800_000_000_000;

function download(
  id: number,
  state: JobState,
  endedMs?: number,
  usdbId = 100 + id,
): Job {
  return {
    id,
    kind: "download",
    state,
    ...(endedMs === undefined ? {} : { endedMs }),
    download: {
      usdbId,
      artist: "Placeholder Band",
      title: `Tune ${String(id)}`,
      browser: "some-phone",
      rate: null,
      song: null,
    },
  };
}

const ids = (jobs: readonly Job[]) => jobs.map((job) => job.id);

describe("downloadActivity", () => {
  it("lists running Downloads first, then the waiting ones in their order", () => {
    const { active, recent } = downloadActivity(
      [
        download(1, { type: "queued" }),
        download(2, { type: "running", percent: 4 }),
        download(3, { type: "queued" }),
      ],
      NOW,
    );
    expect(ids(active)).toEqual([2, 1, 3]);
    expect(recent).toEqual([]);
  });

  it("keeps what ended in the last day, the newest end first, and drops the rest", () => {
    const { active, recent } = downloadActivity(
      [
        // Ended before the server kept the time.
        download(1, { type: "done" }),
        download(2, { type: "done" }, NOW - RECENT_MS),
        download(3, { type: "done" }, NOW - RECENT_MS + 1),
        download(4, { type: "done" }, NOW - 1000),
        download(
          5,
          { type: "failed", reason: { code: "jobCancelled" } },
          NOW - 5000,
        ),
      ],
      NOW,
    );
    expect(active).toEqual([]);
    expect(ids(recent)).toEqual([4, 5, 3]);
  });

  it("leaves out jobs that bring no new Song", () => {
    const { active, recent } = downloadActivity(
      [
        { id: 1, kind: "loudness", state: { type: "running", percent: 3 } },
        { id: 2, kind: "conversion", state: { type: "done" }, endedMs: NOW },
      ],
      NOW,
    );
    expect([...active, ...recent]).toEqual([]);
  });
});

describe("downloadsByUsdbId", () => {
  it("takes the newest Download of a song that was tried again", () => {
    const newest = downloadsByUsdbId(
      downloadActivity(
        [
          download(
            1,
            { type: "failed", reason: { code: "jobCancelled" } },
            NOW - 10,
            7,
          ),
          download(2, { type: "running", percent: 12 }, undefined, 7),
        ],
        NOW,
      ),
    );
    expect(newest.get(7)?.id).toBe(2);
  });
});
