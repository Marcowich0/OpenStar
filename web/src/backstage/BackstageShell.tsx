// Backstage (Marc asked, 2026-12-10): the one place on the Stage for
// everything that is not singing. It replaces the Stage's Menu and, on the
// Stage computer, the Admin area: a rail of sections on the left, the chosen
// section on the right. It is an overlay that fills the reference frame, so
// `/stage` is never navigated away from and the live Party keeps running.
//
// Each section is an overlay id (`BACKSTAGE_SECTIONS`), and all of them share
// this shell: the rail switches the section in place, with no new overlay
// springing in. Guarded actions stay guarded: a section's own guarded-action
// flow opens the Admin PIN pad, and the server decides.

import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { useLiveJobs } from "../admin/useLiveJobs";
import { libraryProblemsQuery } from "../api/queries";
import { isDownloading } from "../downloads/activity";
import type { IconName } from "../icons/icons";
import { t, type MessageKey } from "../i18n/t";
import {
  BACKSTAGE_SECTIONS,
  type BackstageSection,
} from "../stage/frame/overlayIds";
import { useStageFrame } from "../stage/frame/stageFrameContext";
import { Icon } from "../ui/Icon";

/** Each section's name, icon and colour, in the rail and on the Overview. */
export const SECTION_LOOK: Record<
  BackstageSection,
  { label: MessageKey; icon: IconName; colour: string }
> = {
  backstage: {
    label: "backstage.overview",
    icon: "home",
    colour: "bg-ink-fill text-white",
  },
  songs: {
    label: "backstage.songs",
    icon: "music",
    colour: "bg-purple text-white",
  },
  downloads: {
    label: "stage.overlay.downloads",
    icon: "download",
    colour: "bg-blue text-white",
  },
  mics: {
    label: "backstage.soundCheck",
    icon: "mic",
    colour: "bg-green text-white",
  },
  profiles: {
    label: "backstage.profiles",
    icon: "people",
    colour: "bg-party-bubblegum text-white",
  },
  options: {
    label: "stage.overlay.options",
    icon: "sliders",
    colour: "bg-party-tangerine text-white",
  },
};

/** How many Library files were rejected: what Backstage's badges count. */
export function useNeedsALook(): number {
  const problems = useQuery(libraryProblemsQuery).data;
  // Not a list while the server answers with something else (it is starting).
  if (!Array.isArray(problems)) return 0;
  return problems.filter((problem) => problem.severity === "rejection").length;
}

/** How many Downloads, and Songs being made from a video, run or wait. */
export function useActiveDownloads(): number {
  const { store } = useStageFrame();
  return (useLiveJobs(store) ?? []).filter(isDownloading).length;
}

/**
 * A count on a pill or a rail entry; nothing at 0. Red asks for a look, blue
 * only tells what goes on.
 */
export function CountBadge({
  count,
  fill = "red",
}: {
  count: number;
  fill?: "red" | "blue";
}) {
  if (count === 0) return null;
  return (
    <span
      className={`inline-flex h-9 min-w-9 items-center justify-center rounded-full px-2.5 text-xl font-bold text-white ${fill === "red" ? "bg-red" : "bg-blue"}`}
    >
      {t("backstage.count", { count })}
    </span>
  );
}

export function BackstageShell({
  section,
  headingId,
  title,
  children,
}: {
  section: BackstageSection;
  /** The id of the section's heading, which names the dialog. */
  headingId: string;
  title: string;
  children: ReactNode;
}) {
  const { openOverlay, closeOverlay } = useStageFrame();
  const needsALook = useNeedsALook();
  const downloading = useActiveDownloads();
  return (
    <div className="flex h-full gap-10 p-10">
      <nav
        aria-label={t("backstage.sections")}
        className="flex w-[392px] shrink-0 flex-col gap-2.5 rounded-card bg-surface px-4 py-7 shadow-ledge-lg"
      >
        <p className="flex items-center gap-3.5 px-3 pb-4 text-[42px] leading-none font-bold">
          <span className="inline-flex size-14 items-center justify-center rounded-full bg-ink-fill text-white">
            <Icon name="settings" className="size-8" />
          </span>
          {t("backstage.title")}
        </p>
        {BACKSTAGE_SECTIONS.map((id) => {
          const { label, icon, colour } = SECTION_LOOK[id];
          const current = id === section;
          return (
            <button
              key={id}
              type="button"
              aria-current={current ? "page" : undefined}
              {...(current ? { "data-stage-default": "" } : {})}
              onClick={() => {
                openOverlay(id);
              }}
              className={`flex min-h-19 w-full cursor-pointer items-center gap-3 rounded-full px-3.5 text-left text-[28px] font-semibold ${current ? "bg-ink-fill text-white shadow-ledge-ink" : "text-ink"}`}
            >
              <span
                className={`inline-flex size-12 shrink-0 items-center justify-center rounded-full ${colour}`}
              >
                <Icon name={icon} className="size-7" />
              </span>
              <span className="grow whitespace-nowrap">{t(label)}</span>
              {id === "songs" && <CountBadge count={needsALook} />}
              {id === "downloads" && (
                <CountBadge count={downloading} fill="blue" />
              )}
            </button>
          );
        })}
        <button
          type="button"
          data-stage-back
          onClick={closeOverlay}
          className="mt-auto flex min-h-19 w-full cursor-pointer items-center justify-center gap-3 rounded-full bg-green px-4 text-2xl font-semibold whitespace-nowrap text-white shadow-ledge-green"
        >
          <Icon name="chevron" className="size-7 rotate-180" />
          {t("backstage.back")}
        </button>
      </nav>
      <section className="flex min-w-0 grow flex-col gap-6">
        <h2 id={headingId} className="pt-2 text-6xl leading-none font-bold">
          {title}
        </h2>
        <div
          className="-m-3 min-h-0 grow overflow-auto p-3 pb-6"
          onFocus={(event) => {
            // The frame moves the focus without scrolling; the section
            // scrolls. (jsdom has no scrollIntoView.)
            const target: Partial<Pick<HTMLElement, "scrollIntoView">> =
              event.target;
            target.scrollIntoView?.({ block: "nearest" });
          }}
        >
          {children}
        </div>
      </section>
    </div>
  );
}
