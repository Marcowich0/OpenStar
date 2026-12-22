// The trash, in the Admin area's Songs section (v1 spec #46, "Deleting,
// trash and restore"): every trashed Song folder with its original path,
// when it was deleted and how many days it has left. Restoring one needs an Unlock and writes the Library,
// so it goes through `useGuardedAction`, confirmed by a press and hold. The
// row goes with the `library` notice; a refusal (a folder of that name is in
// the Library now) shows why under the button, and nothing was moved. The
// server purges a folder 30 days after its delete.

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { ApiFailure, api } from "../api/api";
import { trashQuery } from "../api/queries";
import type { TrashedSong } from "../generated/TrashedSong";
import { useGuardedAction } from "../guarded/useGuardedAction";
import { userMessageText } from "../i18n/serverText";
import { momentText, relativeTime, useNow } from "../downloads/when";
import { t } from "../i18n/t";
import { HoldButton } from "../ui/HoldButton";

/** How long a deleted Song is kept (`TRASH_KEPT` on the server). */
const DAY_MS = 24 * 60 * 60 * 1000;
const KEPT_MS = 30 * DAY_MS;

export function Trash() {
  const list = useQuery(trashQuery);
  const now = useNow();

  return (
    <div className="flex flex-col gap-4">
      <p>{t("admin.songs.trash.kept")}</p>
      {list.data ? (
        list.data.songs.length === 0 ? (
          <p className="py-4 text-center">{t("admin.songs.trash.empty")}</p>
        ) : (
          <ul
            aria-label={t("admin.songs.trash.list")}
            className="flex flex-col gap-1.5"
          >
            {list.data.songs.map((song) => (
              <TrashRow key={song.id} song={song} now={now} />
            ))}
          </ul>
        )
      ) : (
        <p role="status" className="py-2">
          {t(
            list.isError
              ? "admin.songs.trash.failed"
              : "admin.songs.trash.loading",
          )}
        </p>
      )}
    </div>
  );
}

function TrashRow({ song, now }: { song: TrashedSong; now: number }) {
  const [failure, setFailure] = useState<string | null>(null);
  const restore = useGuardedAction(
    () =>
      api("POST /api/library/trash/{id}/restore", {
        params: { id: String(song.id) },
      }),
    { writesLibrary: true },
  );

  function onHold() {
    setFailure(null);
    restore.run().catch((error: unknown) => {
      setFailure(failureText(error));
    });
  }

  return (
    <li className="flex min-w-0 flex-wrap items-center gap-3 rounded-[22px] bg-cream px-4 py-2.5">
      <div className="flex min-w-0 grow basis-0 flex-col gap-0.5">
        <span className="text-lg leading-tight font-semibold break-words text-ink">
          {song.originalPath}
        </span>
        <span className="text-sm text-ink-2" title={momentText(song.deletedMs)}>
          {[
            t("admin.songs.trash.deleted", {
              when: relativeTime(Math.min(song.deletedMs, now), now),
            }),
            t("admin.songs.trash.daysLeft", {
              count: Math.max(
                0,
                Math.ceil((song.deletedMs + KEPT_MS - now) / DAY_MS),
              ),
            }),
          ].join(" · ")}
        </span>
      </div>
      <div className="flex max-w-full flex-col items-end gap-1">
        <HoldButton
          fill="white"
          size="small"
          aria-label={t("admin.songs.trash.restore", {
            path: song.originalPath,
          })}
          onHold={onHold}
          isDisabled={restore.isDisabled}
          className="w-36 shrink-0"
        >
          {t("admin.songs.trash.restoreShort")}
        </HoldButton>
        {failure === null ? null : (
          <p
            role="alert"
            className="max-w-72 text-right font-semibold text-red"
          >
            {failure}
          </p>
        )}
        {restore.dialog}
      </div>
    </li>
  );
}

function failureText(error: unknown): string {
  if (error instanceof ApiFailure && error.failure.kind === "refused")
    return userMessageText(error.failure.error);
  return t("admin.songs.trash.restoreFailed");
}
