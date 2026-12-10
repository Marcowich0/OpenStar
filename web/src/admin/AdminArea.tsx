// `/admin`: the Admin area (v1 spec #45). Anyone may open it and look at every
// section; only a guarded action asks for the Admin PIN (`guarded/`). While
// the browser holds an Unlock it shows Lock, and while it is visible it keeps
// the Unlock alive with the heartbeat.
//
// On the Stage computer its sections are Backstage's, in place on the Stage
// (`backstage/BackstageShell.tsx`; Marc asked, 2026-11-30, that nothing on
// the Stage computer needs an address typed). The one thing the Stage leaves
// for is a Song's Timing editor, a desktop page here: Backstage's Songs
// section, and Fix the timing on the pause menu and the results screen, open
// it in the Stage's own tab (`adminEntry.ts`, `noStageEntry.test.ts`).
//
// The way back: the header's Stage (`/stage`) and Phone (`/`) take the owner
// from the Admin area back to the game (spec #241). A tab that came from the
// Stage shows Back to the Stage first, filled, so the way back is plain. On
// the Stage computer the Stage may be open in another tab, and `/stage` in a
// remembered Stage browser takes the Stage at once, mid-Song too; so Stage
// first asks that tab (`stageTab.ts`) and, if it answers, says so.

import { Link, Outlet, useMatchRoute } from "@tanstack/react-router";
import { useState } from "react";

import { cameFromStage, forgetFromStage } from "../adminEntry";
import { useUnlockHeartbeat } from "../guarded/useUnlockHeartbeat";
import type { IconName } from "../icons/icons";
import { t } from "../i18n/t";
import { stageTabOpen } from "../stageTab";
import { Icon } from "../ui/Icon";
import { LockButton } from "./LockButton";

/**
 * The sections, as Backstage orders them on the Stage. The Library problems
 * and the trash are filters of Songs.
 */
export const ADMIN_SECTIONS = [
  { to: "/admin/songs", label: "admin.songs", icon: "music" },
  { to: "/admin/downloads", label: "admin.downloads", icon: "download" },
  { to: "/admin/profiles", label: "admin.profiles", icon: "people" },
] as const satisfies readonly { to: string; label: string; icon: IconName }[];

/** The ways out of the Admin area, in its header. */
const WAYS_OUT = [
  { to: "/stage", label: "admin.toStage" },
  { to: "/", label: "admin.toPhone" },
] as const;

const WAY_OUT =
  "inline-flex min-h-12 items-center rounded-full px-5 text-xl font-semibold outline-none focus-visible:outline-6 focus-visible:outline-yellow";

export function AdminArea() {
  useUnlockHeartbeat();
  // The Timing editor is a desktop view: it takes the window's full width.
  // The Downloads page sets its filters beside its results on a wide screen,
  // the Songs section a Song's panel beside its list.
  const matchRoute = useMatchRoute();
  const timing = matchRoute({ to: "/admin/songs/$song/timing" }) !== false;
  const downloads = matchRoute({ to: "/admin/downloads" }) !== false;
  const songs = matchRoute({ to: "/admin/songs" }) !== false;
  const [stageElsewhere, setStageElsewhere] = useState(false);
  // Read once: the tab came here from the Stage's own buttons.
  const [fromStage] = useState(() => cameFromStage());
  return (
    <main
      className={`mx-auto flex w-full flex-col gap-6 px-4 py-6 ${timing ? "max-w-[1800px]" : downloads ? "max-w-[1400px]" : songs ? "max-w-6xl" : "max-w-3xl"}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/admin"
          className="flex items-center gap-2 rounded-full text-4xl font-bold outline-none focus-visible:outline-6 focus-visible:outline-yellow"
        >
          <Icon name="lock" className="size-8" />
          {t("admin.title")}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <nav aria-label={t("admin.waysOut")}>
            <ul className="flex items-center gap-2">
              {WAYS_OUT.map(({ to, label }) => {
                const backToStage = fromStage && to === "/stage";
                return (
                  <li key={to}>
                    <Link
                      to={to}
                      onClick={(event: React.MouseEvent) => {
                        if (to !== "/stage") {
                          forgetFromStage();
                          return;
                        }
                        event.preventDefault();
                        void stageTabOpen().then((open) => {
                          setStageElsewhere(open);
                          if (open) return;
                          forgetFromStage();
                          // A full load: the Stage connects and starts as
                          // the Stage only from a page load of `/stage`.
                          window.location.assign("/stage");
                        });
                      }}
                      className={`${WAY_OUT} ${backToStage ? "bg-ink-fill text-white shadow-ledge-ink" : "bg-surface text-ink shadow-ledge-sm"}`}
                    >
                      {backToStage ? (
                        <>
                          <Icon name="tv" className="mr-2 size-6" />
                          {t("admin.backToStage")}
                        </>
                      ) : (
                        t(label)
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <LockButton />
        </div>
        {stageElsewhere ? (
          <p role="status" className="w-full text-lg font-semibold text-ink-2">
            {t("admin.stageOpenElsewhere")}
          </p>
        ) : null}
      </header>
      <nav aria-label={t("admin.sections")}>
        <ul className="grid grid-cols-3 gap-3">
          {ADMIN_SECTIONS.map(({ to, label, icon }) => (
            <li key={to} className="min-w-0">
              <Link
                to={to}
                className="flex min-h-14 items-center justify-center gap-2 rounded-full bg-surface px-3 text-center text-lg font-semibold text-ink shadow-ledge outline-none focus-visible:outline-6 focus-visible:outline-yellow data-[status=active]:bg-ink-fill data-[status=active]:text-white data-[status=active]:shadow-ledge-ink"
              >
                <Icon name={icon} className="size-5.5 shrink-0 max-sm:hidden" />
                {t(label)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet />
    </main>
  );
}
