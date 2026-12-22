// The Downloads page's Activity view (v1 spec #47, #196; Marc asked,
// 2026-12-22, for it out of the way of the search and without the old ones):
// the Downloads and the Songs being made from a video that run or wait now,
// with their percent, speed and time left, and those that ended in the last
// day (`downloads/activity.ts`): in the Library, failed with the reason, or
// cancelled. It reads `GET /api/jobs` and then follows the
// `jobChanged` messages, which the server sends to every browser. Anyone
// may cancel a waiting or running Download: no PIN. Once a Download is in
// the Library, the browser that started it (#197) offers "Add to Queue" for
// the new Song, also with no PIN.

import { useId, useState, type ReactNode } from "react";
import { Button as AriaButton, ProgressBar } from "react-aria-components";

import { api } from "../api/api";
import { downloadActivity } from "../downloads/activity";
import { relativeTime, useNow } from "../downloads/when";
import type { DownloadDetails } from "../generated/DownloadDetails";
import type { DownloadRate } from "../generated/DownloadRate";
import type { Job } from "../generated/Job";
import type { MakeSongStep } from "../generated/MakeSongStep";
import { userMessageText } from "../i18n/serverText";
import { t, type MessageKey } from "../i18n/t";
import type { IconName } from "../icons/icons";
import type { SongId } from "../generated/SongId";
import type { UserMessage } from "../generated/UserMessage";
import { browserStorage, liveStore } from "../live/browserLive";
import type { LiveStore } from "../live/liveStore";
import { phoneId } from "../live/phoneId";
import { request } from "../phone/joinRequests";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { useLiveJobs } from "./useLiveJobs";

/** How many ended ones show before "Show all". */
const RECENT_SHOWN = 8;

/** A Download, or a Song being made from a video: what its row shows. */
interface Row {
  job: Job;
  title: string;
  artist: string | null;
  /** The browser that started it. */
  browser: string;
  /** The new Song, once it is in the Library. */
  song: SongId | null;
  /** What a running one says besides its percent. */
  running: string[];
  done: string;
}

function rowOf(job: Job): Row | null {
  const { download, makeSong } = job;
  if (job.kind === "download" && download !== undefined)
    return {
      job,
      title: songName(download),
      artist: download.artist,
      browser: download.browser,
      song: download.song,
      running: rateText(download.rate),
      done: t("admin.downloads.job.done"),
    };
  if (job.kind === "makeSong" && makeSong !== undefined)
    return {
      job,
      title: makeSong.title,
      artist: makeSong.artist,
      browser: makeSong.browser,
      song: makeSong.song,
      running: makeSong.step === null ? [] : [t(STEP_TEXT[makeSong.step])],
      done: t("admin.makeSong.job.done"),
    };
  return null;
}

const STEP_TEXT: Record<MakeSongStep, MessageKey> = {
  fetching: "admin.makeSong.job.fetching",
  listening: "admin.makeSong.job.listening",
};

export function DownloadList({
  store,
}: {
  /** The browser's own live store by default. */
  store?: LiveStore | undefined;
}) {
  const live = store ?? liveStore();
  const jobs = useLiveJobs(live);
  const now = useNow();
  const [all, setAll] = useState(false);
  const thisBrowser = phoneId(browserStorage());
  if (jobs === undefined) return null;

  const activity = downloadActivity(jobs, now);
  const active = activity.active.map(rowOf).filter((row) => row !== null);
  const recent = activity.recent.map(rowOf).filter((row) => row !== null);
  const rowsOf = (rows: Row[]) =>
    rows.map((row) => (
      <DownloadRow
        key={row.job.id}
        row={row}
        now={now}
        store={live}
        startedHere={row.browser === thisBrowser}
      />
    ));
  return (
    <div className="flex flex-col gap-5">
      {active.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-card-sm bg-surface px-6 py-10 text-center shadow-ledge-lg">
          <Disc icon="download" className="size-16 bg-passed text-ink-2" />
          <p className="text-2xl font-bold text-ink">
            {t("admin.downloads.activity.idle")}
          </p>
          <p className="max-w-md text-base text-ink-2">
            {t("admin.downloads.activity.idleHint")}
          </p>
        </div>
      ) : (
        <Group title={t("admin.downloads.activity.now")} count={active.length}>
          {rowsOf(active)}
        </Group>
      )}
      {recent.length === 0 ? null : (
        <Group
          title={t("admin.downloads.activity.recent")}
          count={recent.length}
          after={
            recent.length > RECENT_SHOWN ? (
              <Button
                size="small"
                fill="cream"
                className="self-center"
                onPress={() => {
                  setAll((open) => !open);
                }}
              >
                {all
                  ? t("admin.downloads.showFewer")
                  : t("admin.downloads.showAll", { count: recent.length })}
              </Button>
            ) : null
          }
        >
          {rowsOf(all ? recent : recent.slice(0, RECENT_SHOWN))}
        </Group>
      )}
    </div>
  );
}

/** One group of the view: its heading with a count, and its rows. */
function Group({
  title,
  count,
  children,
  after,
}: {
  title: string;
  count: number;
  children: ReactNode;
  after?: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="flex flex-col gap-4 rounded-card-sm bg-surface p-5 shadow-ledge-lg">
      <h3 className="flex items-baseline gap-2.5 text-2xl font-bold text-ink">
        <span id={titleId}>{title}</span>
        <span className="text-lg font-semibold text-ink-2 tabular-nums">
          {t("admin.downloads.count", { count })}
        </span>
      </h3>
      <ul
        aria-labelledby={titleId}
        className="grid gap-x-8 gap-y-4 @4xl:grid-cols-2"
      >
        {children}
      </ul>
      {after}
    </section>
  );
}

/** A round icon that says where a Download stands before its text is read. */
function Disc({ icon, className }: { icon: IconName; className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
    >
      <Icon name={icon} className="size-1/2" />
    </span>
  );
}

function look({ state, kind }: Job): { icon: IconName; className: string } {
  const working: IconName = kind === "makeSong" ? "wand" : "download";
  switch (state.type) {
    case "queued":
      return { icon: working, className: "bg-passed text-ink-2" };
    case "running":
      return { icon: working, className: "bg-blue text-white" };
    case "done":
      return { icon: "check", className: "bg-green text-white" };
    case "failed":
      return state.reason.code === "jobCancelled"
        ? { icon: "close", className: "bg-passed text-ink-2" }
        : { icon: "alert", className: "bg-warn-bg text-warn-fg" };
  }
}

function songName(details: DownloadDetails): string {
  if (details.title === null)
    return t("admin.downloads.job.unknownSong", {
      id: String(details.usdbId),
    });
  return details.title;
}

function speedText(bytesPerSecond: number): string {
  const kib = bytesPerSecond / 1024;
  if (kib < 1024)
    return t("admin.downloads.job.speedKiB", { speed: Math.round(kib) });
  return t("admin.downloads.job.speedMiB", {
    speed: Math.round((kib / 1024) * 10) / 10,
  });
}

function etaText(seconds: number): string {
  return t("admin.downloads.job.eta", {
    minutes: Math.floor(seconds / 60),
    seconds: String(seconds % 60).padStart(2, "0"),
  });
}

function rateText(rate: DownloadRate | null): string[] {
  if (rate === null) return [];
  return [
    ...(rate.bytesPerSecond === null ? [] : [speedText(rate.bytesPerSecond)]),
    ...(rate.etaSeconds === null ? [] : [etaText(rate.etaSeconds)]),
  ];
}

function stateText({ job, running, done }: Row, now: number): string {
  const ended =
    job.endedMs === undefined
      ? []
      : [relativeTime(Math.min(job.endedMs, now), now)];
  switch (job.state.type) {
    case "queued":
      return t("admin.downloads.job.waiting");
    case "running":
      return job.state.percent === null
        ? t("admin.downloads.job.starting")
        : [
            t("admin.downloads.job.percent", { percent: job.state.percent }),
            ...running,
          ].join(" · ");
    case "done":
      return [done, ...ended].join(" · ");
    case "failed":
      return job.state.reason.code === "jobCancelled"
        ? [t("admin.downloads.job.cancelled"), ...ended].join(" · ")
        : t("admin.downloads.job.failed", {
            reason: userMessageText(job.state.reason),
          });
  }
}

/** `reason` is `null` when the socket dropped before the answer. */
type QueueResult = { ok: true } | { ok: false; reason: UserMessage | null };

/**
 * Adds a Request for `songId` at the end of the Queue, with this browser's
 * Party member as its adder and Player (the server's default). Succeeds once
 * the Queue holds a new Request for the Song (Request ids only grow).
 */
function queueSong(store: LiveStore, songId: SongId): Promise<QueueResult> {
  const before = store.getSnapshot().stage?.party?.queue ?? [];
  const newest = Math.max(0, ...before.map((r) => r.requestId));
  return request<QueueResult>(
    store,
    { type: "addRequest", songId, requestedPlayers: null },
    (state) =>
      state.stage?.party?.queue.some(
        (r) => r.requestId > newest && r.songId === songId,
      )
        ? { ok: true }
        : undefined,
    (reason) => ({ ok: false, reason }),
    { ok: false, reason: null },
  );
}

const ROW_BUTTON =
  "inline-flex min-h-12 shrink-0 cursor-pointer items-center rounded-full px-5 text-lg font-semibold outline-none transition-transform duration-200 data-disabled:cursor-default data-disabled:opacity-50 data-focus-visible:outline-6 data-focus-visible:outline-yellow data-pressed:scale-95";

function DownloadRow({
  row,
  now,
  store,
  startedHere,
}: {
  row: Row;
  now: number;
  store: LiveStore;
  /** Whether this browser started it: only it may offer "Add to Queue". */
  startedHere: boolean;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const { job } = row;
  const running = job.state.type === "running";
  const cancellable = job.state.type === "queued" || running;
  const percent = job.state.type === "running" ? job.state.percent : null;
  const newSong = startedHere && job.state.type === "done" ? row.song : null;
  const [queueing, setQueueing] = useState(false);
  const [queued, setQueued] = useState(false);
  const [queueFailed, setQueueFailed] = useState<QueueResult | null>(null);
  const { icon, className } = look(job);

  const addToQueue = async (songId: SongId) => {
    setQueueing(true);
    setQueueFailed(null);
    const result = await queueSong(store, songId);
    setQueueing(false);
    if (result.ok) setQueued(true);
    else setQueueFailed(result);
  };

  const cancel = async () => {
    setCancelling(true);
    setCancelFailed(false);
    try {
      await api("POST /api/downloads/{id}/cancel", {
        params: { id: String(job.id) },
      });
    } catch {
      setCancelFailed(true);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <li className="flex min-w-0 items-start gap-3.5">
      <Disc icon={icon} className={`size-12 ${className}`} />
      <div className="flex min-w-0 grow flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex min-w-0 grow flex-col gap-0.5">
            <h4 className="truncate text-lg leading-tight font-semibold text-ink">
              {row.title}
            </h4>
            {row.artist === null ? null : (
              <span className="truncate text-sm text-ink-2">{row.artist}</span>
            )}
            <span
              className={`text-sm font-semibold tabular-nums ${job.state.type === "failed" && job.state.reason.code !== "jobCancelled" ? "text-warn-fg" : "text-ink-2"}`}
            >
              {stateText(row, now)}
            </span>
          </div>
          {cancellable ? (
            <AriaButton
              isDisabled={cancelling}
              onPress={() => {
                void cancel();
              }}
              className={`${ROW_BUTTON} bg-cream text-ink shadow-ledge-sm`}
            >
              {t("admin.downloads.job.cancel")}
            </AriaButton>
          ) : null}
          {newSong !== null && !queued ? (
            <AriaButton
              isDisabled={queueing}
              onPress={() => {
                void addToQueue(newSong);
              }}
              className={`${ROW_BUTTON} bg-green text-white shadow-ledge-green`}
            >
              {t("admin.downloads.job.addToQueue")}
            </AriaButton>
          ) : null}
        </div>
        {queued ? (
          <p role="status" className="text-sm font-semibold text-ink-2">
            {t("admin.downloads.job.addedToQueue")}
          </p>
        ) : null}
        {queueFailed !== null && !queueFailed.ok ? (
          <p role="alert" className="text-sm font-semibold text-warn-fg">
            {queueFailed.reason === null
              ? t("request.noAnswer")
              : userMessageText(queueFailed.reason)}
          </p>
        ) : null}
        {running ? (
          <ProgressBar
            aria-label={row.title}
            value={percent ?? 0}
            isIndeterminate={percent === null}
            className="h-2 w-full overflow-hidden rounded-full bg-passed"
          >
            {({ percentage }) => (
              <div
                className="h-full rounded-full bg-green transition-[width] duration-300"
                style={{ width: `${String(percentage ?? 0)}%` }}
              />
            )}
          </ProgressBar>
        ) : null}
        {cancelFailed ? (
          <p role="alert" className="text-sm font-semibold text-warn-fg">
            {t("admin.downloads.job.cancelFailed")}
          </p>
        ) : null}
      </div>
    </li>
  );
}
