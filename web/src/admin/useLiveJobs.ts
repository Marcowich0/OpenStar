// The kept background jobs (`GET /api/jobs`), kept current by the
// `jobChanged` messages the server sends to every browser. The Downloads
// list and the Songs section's Video changes follow their jobs through it.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { jobsQuery } from "../api/queries";
import type { Job } from "../generated/Job";
import type { JobList } from "../generated/JobList";
import { liveStore } from "../live/browserLive";
import type { LiveStore } from "../live/liveStore";

/** `list` with `job` in its place (or added at the end), oldest first. */
export function upsert(
  list: JobList | undefined,
  job: Job,
): JobList | undefined {
  if (list === undefined) return list;
  const jobs = list.jobs.some((kept) => kept.id === job.id)
    ? list.jobs.map((kept) => (kept.id === job.id ? job : kept))
    : [...list.jobs, job];
  return { jobs };
}

/** Every kept job, oldest first; `undefined` until the list is read. */
export function useLiveJobs(store?: LiveStore): Job[] | undefined {
  const live = store ?? liveStore();
  const queryClient = useQueryClient();
  const jobs = useQuery(jobsQuery).data?.jobs;
  useEffect(
    () =>
      live.onJobChanged((job) => {
        queryClient.setQueryData(jobsQuery.queryKey, (list) =>
          upsert(list, job),
        );
      }),
    [live, queryClient],
  );
  return jobs;
}
