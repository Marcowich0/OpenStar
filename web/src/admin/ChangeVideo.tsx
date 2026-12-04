// Change a Song's video: on every Song in the Admin area's Songs section,
// "Video" opens the video picker (`VideoPicker.tsx`) with the videos the
// Song could take instead (`GET /api/songs/{id}/videos`), its current one
// marked, and a field to paste a link. "Use this video" starts a Video
// change (`POST /api/songs/{id}/video`), which needs an Unlock and writes
// the Library, so it goes through `useGuardedAction`. The row then follows
// the job: waiting, its percent, waiting for the Song to stop playing on
// the Stage, and how it ended; anyone may cancel it while it waits or runs.

import { useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";

import { api } from "../api/api";
import type { Job } from "../generated/Job";
import type { JobId } from "../generated/JobId";
import type { SongSummary } from "../generated/SongSummary";
import { useGuardedAction } from "../guarded/useGuardedAction";
import { userMessageText } from "../i18n/serverText";
import { t } from "../i18n/t";
import { browserStorage } from "../live/browserLive";
import { phoneId } from "../live/phoneId";
import { type VideoPick, VideoPicker } from "./VideoPicker";

/** The percent a Video change has once its video is fetched. */
const FETCHED = 90;

const PILL =
  "inline-flex min-h-12 shrink-0 cursor-pointer items-center rounded-full px-5 text-lg font-semibold outline-none transition-transform duration-200 data-disabled:cursor-default data-disabled:opacity-50 data-focus-visible:outline-6 data-focus-visible:outline-yellow data-pressed:scale-95";

/** The Video change of `song` to show: one waiting or running, else the
 * one this row started. */
function shownJob(
  jobs: readonly Job[],
  song: SongSummary,
  startedHere: JobId | null,
): Job | undefined {
  return jobs
    .filter(
      (job) =>
        job.kind === "videoChange" &&
        job.videoChange?.song === song.id &&
        (job.id === startedHere ||
          job.state.type === "queued" ||
          job.state.type === "running"),
    )
    .at(-1);
}

function stateText(job: Job, playing: boolean): string {
  switch (job.state.type) {
    case "queued":
      return t("admin.songs.video.waiting");
    case "running":
      if (job.state.percent !== null && job.state.percent >= FETCHED && playing)
        return t("admin.songs.video.waitsForStage");
      return job.state.percent === null
        ? t("admin.songs.video.changing")
        : t("admin.songs.video.percent", { percent: job.state.percent });
    case "done":
      return t("admin.songs.video.done");
    case "failed":
      return job.state.reason.code === "jobCancelled"
        ? t("admin.songs.video.cancelled")
        : t("admin.songs.video.failed", {
            reason: userMessageText(job.state.reason),
          });
  }
}

export function ChangeVideo({
  song,
  jobs,
  playing = false,
}: {
  song: SongSummary;
  /** Every kept job, live (`useLiveJobs`). */
  jobs: readonly Job[];
  /** The Song plays on the Stage now: a fetched video waits for its end. */
  playing?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const [startedHere, setStartedHere] = useState<JobId | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // The video the guarded action sends: set just before it runs.
  const chosen = useRef<VideoPick>({ url: "", picture: null });
  const start = useGuardedAction(
    () =>
      api("POST /api/songs/{id}/video", {
        params: { id: String(song.id) },
        body: {
          videoUrl: chosen.current.url,
          picture: chosen.current.picture,
          browser: phoneId(browserStorage()),
        },
      }),
    { writesLibrary: true },
  );
  const job = shownJob(jobs, song, startedHere);
  const active =
    job !== undefined &&
    (job.state.type === "queued" || job.state.type === "running");

  const cancel = async (id: JobId) => {
    setCancelling(true);
    try {
      await api("POST /api/downloads/{id}/cancel", {
        params: { id: String(id) },
      });
    } catch {
      // The job ended meanwhile; its row says how.
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {active ? (
          <AriaButton
            isDisabled={cancelling}
            onPress={() => {
              void cancel(job.id);
            }}
            className={`${PILL} bg-surface text-ink shadow-ledge`}
          >
            {t("admin.songs.video.cancel")}
          </AriaButton>
        ) : (
          <AriaButton
            aria-label={t("admin.songs.videoOf", { title: song.title })}
            onPress={() => {
              setPicking(true);
            }}
            className={`${PILL} bg-surface text-ink shadow-ledge`}
          >
            {t("admin.songs.video")}
          </AriaButton>
        )}
      </div>
      {job === undefined ? null : (
        <p
          role="status"
          className={`text-sm font-semibold ${job.state.type === "failed" && job.state.reason.code !== "jobCancelled" ? "text-warn-fg" : "text-ink-2"}`}
        >
          {stateText(job, playing)}
        </p>
      )}
      <VideoPicker
        song={{ songId: song.id, title: song.title, artist: song.artist }}
        isOpen={picking}
        onOpenChange={setPicking}
        isPickDisabled={start.isDisabled}
        pickLabel={t("admin.songs.video.use")}
        pickFailedText={t("admin.songs.video.startFailed")}
        onPick={async (pick) => {
          chosen.current = pick;
          const outcome = await start.run();
          if (outcome.kind === "done") {
            setStartedHere(outcome.value.jobId);
            setPicking(false);
          }
        }}
      />
      {start.dialog}
    </div>
  );
}
