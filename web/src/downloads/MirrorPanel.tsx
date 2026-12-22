// Where OpenStar's copy of USDB's song list stands: the Downloads page's
// "USDB list" view, out of the search's way, for it is upkeep. It shows
// one line for its state (filling with a progress bar, updating, up to
// date, a day old), how many songs it holds against how many USDB lists,
// when it was last updated, USDB's newest change in it, and when the next
// weekly full refetch is due. "Check for new songs" starts an update and
// "Fetch the whole list again" a full refetch; neither asks for the Admin
// PIN (the mirror is a copy of USDB, not kept data).

import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button as AriaButton, ProgressBar } from "react-aria-components";

import { api } from "../api/api";
import { usdbMirrorQuery } from "../api/queries";
import type { UsdbMirrorStatus } from "../generated/UsdbMirrorStatus";
import type { UsdbState } from "../generated/UsdbState";
import { t } from "../i18n/t";
import { dayText, momentText, relativeTime, useNow } from "./when";

/** The state line: what the mirror is doing, or how fresh it is. */
function stateText(mirror: UsdbMirrorStatus): string | null {
  const count = mirror.songs;
  switch (mirror.state.type) {
    case "unavailable":
      return null;
    case "filling":
      return mirror.state.percent === null
        ? t("admin.downloads.fillingStarted", { count })
        : t("admin.downloads.filling", {
            count,
            percent: mirror.state.percent,
          });
    case "empty":
      return t("admin.downloads.mirror.empty");
    case "refreshing":
      return t(
        mirror.state.full
          ? "admin.downloads.mirror.refetching"
          : "admin.downloads.mirror.updating",
      );
    case "incomplete":
      return t("admin.downloads.mirror.incomplete", { count });
    case "fresh":
      return t("admin.downloads.mirror.fresh", { count });
    case "stale":
      return t("admin.downloads.mirror.stale", { count });
  }
}

/** The percent to draw while a run goes, `null` when none runs. */
function runPercent(mirror: UsdbMirrorStatus): number | null {
  const state = mirror.state;
  if (state.type !== "filling" && state.type !== "refreshing") return null;
  return state.percent ?? 0;
}

const BUTTON =
  "inline-flex min-h-12 shrink-0 cursor-pointer items-center rounded-full px-5 text-lg font-semibold outline-none transition-transform duration-200 data-disabled:cursor-default data-disabled:opacity-50 data-focus-visible:outline-6 data-focus-visible:outline-yellow data-pressed:scale-95";

export function MirrorPanel({
  status,
  mirror,
}: {
  status: UsdbState | undefined;
  mirror: UsdbMirrorStatus | undefined;
}) {
  const queryClient = useQueryClient();
  const titleId = useId();
  const now = useNow();
  const [starting, setStarting] = useState<"update" | "refetch" | null>(null);
  const [failed, setFailed] = useState<"update" | "refetch" | null>(null);
  const percent = mirror === undefined ? null : runPercent(mirror);
  const disabled =
    starting !== null || percent !== null || status !== "loggedIn";

  const start = async (run: "update" | "refetch") => {
    setStarting(run);
    setFailed(null);
    try {
      const answer = await api(
        run === "update"
          ? "POST /api/usdb/mirror/update"
          : "POST /api/usdb/mirror/refetch",
      );
      queryClient.setQueryData(usdbMirrorQuery.queryKey, answer);
    } catch {
      setFailed(run);
    } finally {
      setStarting(null);
    }
  };

  const line =
    failed === "update"
      ? t("admin.downloads.updateFailed")
      : failed === "refetch"
        ? t("admin.downloads.refetchFailed")
        : mirror === undefined
          ? null
          : stateText(mirror);

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-4 rounded-card-sm bg-surface p-5 text-ink shadow-ledge-lg"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 grow basis-64 flex-col gap-1">
          <h3 id={titleId} className="text-2xl font-bold">
            {t("admin.downloads.mirror.title")}
          </h3>
          <p role="status" className="text-lg font-semibold text-ink-2">
            {line}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <AriaButton
            isDisabled={disabled}
            onPress={() => {
              void start("update");
            }}
            className={`${BUTTON} bg-ink-fill text-white shadow-ledge-ink`}
          >
            {t("admin.downloads.update")}
          </AriaButton>
          <AriaButton
            isDisabled={disabled}
            onPress={() => {
              void start("refetch");
            }}
            className={`${BUTTON} bg-cream text-ink shadow-ledge-sm`}
          >
            {t("admin.downloads.refetch")}
          </AriaButton>
        </div>
      </div>

      {percent === null ? null : (
        <ProgressBar
          aria-label={t("admin.downloads.progress")}
          value={percent}
          className="h-3 w-full overflow-hidden rounded-full bg-passed"
        >
          {({ percentage }) => (
            <div
              className="h-full rounded-full bg-green transition-[width] duration-500"
              style={{ width: `${String(percentage ?? 0)}%` }}
            />
          )}
        </ProgressBar>
      )}

      {mirror === undefined || mirror.state.type === "unavailable" ? null : (
        <dl className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
          <Stat
            label={t("admin.downloads.stat.songs")}
            value={t("admin.downloads.count", { count: mirror.songs })}
            detail={
              mirror.usdbSongs === null
                ? null
                : t("admin.downloads.stat.ofUsdb", { total: mirror.usdbSongs })
            }
          />
          <Stat
            label={t("admin.downloads.stat.updated")}
            value={
              mirror.lastRefreshedMs === null
                ? t("admin.downloads.stat.never")
                : relativeTime(mirror.lastRefreshedMs, now)
            }
            title={
              mirror.lastRefreshedMs === null
                ? undefined
                : momentText(mirror.lastRefreshedMs)
            }
          />
          <Stat
            label={t("admin.downloads.stat.newest")}
            value={
              mirror.newestChangeMs === null
                ? t("admin.downloads.stat.unknown")
                : dayText(mirror.newestChangeMs)
            }
          />
          <Stat
            label={t("admin.downloads.stat.nextFull")}
            value={
              mirror.nextFullMs === null
                ? t("admin.downloads.stat.afterFill")
                : relativeTime(Math.max(mirror.nextFullMs, now), now)
            }
            title={
              mirror.nextFullMs === null
                ? undefined
                : momentText(mirror.nextFullMs)
            }
          />
        </dl>
      )}
    </section>
  );
}

function Stat({
  label,
  value,
  detail = null,
  title,
}: {
  label: string;
  value: string;
  detail?: string | null;
  title?: string | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-card-sm bg-cream px-4 py-3">
      <dt className="truncate text-sm font-semibold text-ink-2">{label}</dt>
      <dd className="truncate text-xl font-bold text-ink" title={title}>
        {value}
      </dd>
      {detail === null ? null : (
        <dd className="truncate text-sm text-ink-2">{detail}</dd>
      )}
    </div>
  );
}
