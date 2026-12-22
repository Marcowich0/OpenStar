// What the Downloads page's Activity view shows of the server's kept jobs:
// the Downloads and Songs being made that wait or run now, and those that
// ended in the last day. The server keeps every job for good, so without
// this the list only ever grows (Marc asked, 2026-12-22). A day back from
// now, not since midnight: a Party that runs past twelve keeps its evening.

import type { Job } from "../generated/Job";

/** How long an ended Download stays listed. */
export const RECENT_MS = 24 * 60 * 60 * 1000;

export interface DownloadActivity {
  /** Running ones first, then the waiting ones in the order they start. */
  active: Job[];
  /** Ended in the last day, the newest end first. */
  recent: Job[];
}

/** Whether it fetches or makes a new Song: what the Activity view lists. */
function makesSong(job: Job): boolean {
  return job.download !== undefined || job.makeSong !== undefined;
}

export function isActive(job: Job): boolean {
  return job.state.type === "queued" || job.state.type === "running";
}

/** Whether it is one of the Activity view's active ones. */
export function isDownloading(job: Job): boolean {
  return makesSong(job) && isActive(job);
}

/** `jobs` oldest first, as the server lists them. */
export function downloadActivity(
  jobs: readonly Job[],
  nowMs: number,
): DownloadActivity {
  const ours = jobs.filter(makesSong);
  return {
    active: [
      ...ours.filter((job) => job.state.type === "running"),
      ...ours.filter((job) => job.state.type === "queued"),
    ],
    recent: ours
      .filter(
        (job) =>
          !isActive(job) &&
          job.endedMs !== undefined &&
          nowMs - job.endedMs < RECENT_MS,
      )
      .sort((a, b) => (b.endedMs ?? 0) - (a.endedMs ?? 0)),
  };
}

/**
 * The newest listed Download of each USDB song, by USDB id: what its row in
 * the search results says.
 */
export function downloadsByUsdbId({
  active,
  recent,
}: DownloadActivity): ReadonlyMap<number, Job> {
  const newest = new Map<number, Job>();
  for (const job of [...active, ...recent]) {
    if (job.download === undefined) continue;
    const known = newest.get(job.download.usdbId);
    if (known === undefined || known.id < job.id)
      newest.set(job.download.usdbId, job);
  }
  return newest;
}
