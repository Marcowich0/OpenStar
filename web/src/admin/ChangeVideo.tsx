// Change a Song's video: on every Song in the Admin area's Songs section,
// "Video" opens the video picker (`VideoPicker.tsx`) with the videos the
// Song could take its audio and video from instead
// (`GET /api/songs/{id}/videos`), its current one marked, and a field to
// paste a link; "Use this video" starts a Video change
// (`POST /api/songs/{id}/video`). "Picture" (`mode="picture"`) opens it
// for the picture alone: the Song keeps its audio, and "Use this picture"
// starts a picture-only change (`POST /api/songs/{id}/picture`), which the
// server lines up with the audio by its sound. Both need an Unlock and
// write the Library, so they go through `useGuardedAction`. The row then
// follows its job: waiting, its percent, lining up, waiting for the Song to
// stop playing on the Stage, and how it ended (for a picture, whether it
// lined up); anyone may cancel it while it waits or runs.

import { useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";

import { api } from "../api/api";
import type { Job } from "../generated/Job";
import type { JobId } from "../generated/JobId";
import type { SongSummary } from "../generated/SongSummary";
import { useGuardedAction } from "../guarded/useGuardedAction";
import { userMessageText } from "../i18n/serverText";
import { type MessageKey, t } from "../i18n/t";
import { browserStorage } from "../live/browserLive";
import { phoneId } from "../live/phoneId";
import { type PickerMode, type VideoPick, VideoPicker } from "./VideoPicker";

/** The percent a Video change has once its video is fetched (and, for a
 * picture, lined up). */
const FETCHED = 90;

/** The percent a picture-only change has once its video is fetched; it
 * lines the picture up from there to {@link FETCHED}. */
const PICTURE_FETCHED = 80;

const PILL =
  "inline-flex min-h-12 shrink-0 cursor-pointer items-center rounded-full px-5 text-lg font-semibold outline-none transition-transform duration-200 data-disabled:cursor-default data-disabled:opacity-50 data-focus-visible:outline-6 data-focus-visible:outline-yellow data-pressed:scale-95";

/** Each mode's words. */
const TEXT: Record<
  PickerMode,
  {
    button: MessageKey;
    buttonFor: (title: string) => string;
    use: MessageKey;
    startFailed: MessageKey;
    waiting: MessageKey;
    changing: MessageKey;
    percent: (percent: number) => string;
    cancelled: MessageKey;
    failed: (reason: string) => string;
    cancel: MessageKey;
  }
> = {
  media: {
    button: "admin.songs.video",
    buttonFor: (title) => t("admin.songs.videoOf", { title }),
    use: "admin.songs.video.use",
    startFailed: "admin.songs.video.startFailed",
    waiting: "admin.songs.video.waiting",
    changing: "admin.songs.video.changing",
    percent: (percent) => t("admin.songs.video.percent", { percent }),
    cancelled: "admin.songs.video.cancelled",
    failed: (reason) => t("admin.songs.video.failed", { reason }),
    cancel: "admin.songs.video.cancel",
  },
  picture: {
    button: "admin.songs.picture",
    buttonFor: (title) => t("admin.songs.pictureOf", { title }),
    use: "admin.songs.picture.use",
    startFailed: "admin.songs.picture.startFailed",
    waiting: "admin.songs.picture.waiting",
    changing: "admin.songs.picture.changing",
    percent: (percent) => t("admin.songs.picture.percent", { percent }),
    cancelled: "admin.songs.picture.cancelled",
    failed: (reason) => t("admin.songs.picture.failed", { reason }),
    cancel: "admin.songs.picture.cancel",
  },
};

/** The change of `song` in `mode` to show: one waiting or running, else
 * the one this row started. */
function shownJob(
  jobs: readonly Job[],
  song: SongSummary,
  mode: PickerMode,
  startedHere: JobId | null,
): Job | undefined {
  return jobs
    .filter(
      (job) =>
        job.kind === "videoChange" &&
        job.videoChange?.song === song.id &&
        job.videoChange.pictureOnly === (mode === "picture") &&
        (job.id === startedHere ||
          job.state.type === "queued" ||
          job.state.type === "running"),
    )
    .at(-1);
}

function stateText(job: Job, mode: PickerMode, playing: boolean): string {
  const text = TEXT[mode];
  switch (job.state.type) {
    case "queued":
      return t(text.waiting);
    case "running": {
      const { percent } = job.state;
      if (percent !== null && percent >= FETCHED && playing)
        return t("admin.songs.video.waitsForStage");
      if (mode === "picture" && percent !== null && percent >= PICTURE_FETCHED)
        return t("admin.songs.picture.lining");
      return percent === null ? t(text.changing) : text.percent(percent);
    }
    case "done":
      if (mode === "media") return t("admin.songs.video.done");
      return t(
        job.videoChange?.aligned === false
          ? "admin.songs.picture.doneUnaligned"
          : "admin.songs.picture.doneAligned",
      );
    case "failed":
      return job.state.reason.code === "jobCancelled"
        ? t(text.cancelled)
        : text.failed(userMessageText(job.state.reason));
  }
}

export function ChangeVideo({
  song,
  jobs,
  playing = false,
  mode = "media",
}: {
  song: SongSummary;
  /** Every kept job, live (`useLiveJobs`). */
  jobs: readonly Job[];
  /** The Song plays on the Stage now: a fetched video waits for its end. */
  playing?: boolean;
  /** `media`: the audio and video change; `picture`: only the picture. */
  mode?: PickerMode;
}) {
  const text = TEXT[mode];
  const [picking, setPicking] = useState(false);
  const [startedHere, setStartedHere] = useState<JobId | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // The video the guarded action sends: set just before it runs.
  const chosen = useRef<VideoPick>({ url: "", picture: null });
  const start = useGuardedAction(
    () => {
      const browser = phoneId(browserStorage());
      const params = { id: String(song.id) };
      return mode === "picture"
        ? api("POST /api/songs/{id}/picture", {
            params,
            body: { videoUrl: chosen.current.url, browser },
          })
        : api("POST /api/songs/{id}/video", {
            params,
            body: {
              videoUrl: chosen.current.url,
              picture: chosen.current.picture,
              browser,
            },
          });
    },
    { writesLibrary: true },
  );
  const job = shownJob(jobs, song, mode, startedHere);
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
            className={`${PILL} bg-cream text-ink shadow-ledge-sm`}
          >
            {t(text.cancel)}
          </AriaButton>
        ) : (
          <AriaButton
            aria-label={text.buttonFor(song.title)}
            onPress={() => {
              setPicking(true);
            }}
            className={`${PILL} bg-cream text-ink shadow-ledge-sm`}
          >
            {t(text.button)}
          </AriaButton>
        )}
      </div>
      {job === undefined ? null : (
        <p
          role="status"
          className={`text-sm font-semibold ${job.state.type === "failed" && job.state.reason.code !== "jobCancelled" ? "text-warn-fg" : "text-ink-2"}`}
        >
          {stateText(job, mode, playing)}
        </p>
      )}
      <VideoPicker
        song={{ songId: song.id, title: song.title, artist: song.artist }}
        mode={mode}
        isOpen={picking}
        onOpenChange={setPicking}
        isPickDisabled={start.isDisabled}
        pickLabel={t(text.use)}
        pickFailedText={t(text.startFailed)}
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
