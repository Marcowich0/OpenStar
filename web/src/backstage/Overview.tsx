// Backstage's Overview: one tile a section, each saying what state it is in,
// so nobody opens a section to find out there was nothing to do there.

import { useQuery } from "@tanstack/react-query";

import { useLiveJobs } from "../admin/useLiveJobs";
import { profilesQuery, songsQuery, usdbMirrorQuery } from "../api/queries";
import type { IconName } from "../icons/icons";
import { t } from "../i18n/t";
import type { LiveState } from "../live/liveState";
import { useLive } from "../live/useLive";
import type { OverlayId } from "../stage/frame/overlayIds";
import { useStageFrame } from "../stage/frame/stageFrameContext";
import { Icon } from "../ui/Icon";
import { SECTION_LOOK, useNeedsALook } from "./BackstageShell";

const selectParty = (live: LiveState) => live.stage?.party ?? null;

function Tile({
  to,
  icon,
  colour,
  title,
  status,
  flag,
}: {
  to: OverlayId;
  icon: IconName;
  colour: string;
  title: string;
  status: string;
  /** What needs doing here, on a white sticker in the corner. */
  flag?: string | undefined;
}) {
  const { openOverlay } = useStageFrame();
  return (
    <button
      type="button"
      data-testid={`backstage-tile-${to}`}
      onClick={() => {
        openOverlay(to);
      }}
      className={`relative flex h-[400px] cursor-pointer flex-col overflow-hidden rounded-card-lg p-8 pb-10 text-left shadow-[inset_0_-12px_0_var(--color-ledge)] ${colour}`}
    >
      <span
        aria-hidden="true"
        className="absolute -top-24 -right-16 size-[300px] rounded-full bg-white opacity-15"
      />
      <span className="relative inline-flex size-21 items-center justify-center rounded-full bg-white/25">
        <Icon name={icon} className="size-11" />
      </span>
      {flag === undefined ? null : (
        <span className="absolute top-7 right-7 inline-flex h-11 items-center gap-2 rounded-full bg-white px-4.5 text-xl font-bold text-on-bright">
          <span className="size-3.5 rounded-full bg-yellow" />
          {flag}
        </span>
      )}
      <span className="relative mt-auto text-[44px] leading-tight font-bold">
        {title}
      </span>
      <span className="relative text-2xl font-semibold">{status}</span>
    </button>
  );
}

export function Overview() {
  const { store } = useStageFrame();
  const party = useLive(selectParty, store);
  const songs = useQuery(songsQuery()).data?.songs;
  const profiles = useQuery(profilesQuery).data;
  const mirror = useQuery(usdbMirrorQuery).data;
  const jobs = useLiveJobs(store) ?? [];
  const downloading = jobs.filter(
    (job) =>
      job.download !== undefined &&
      (job.state.type === "queued" || job.state.type === "running"),
  ).length;
  const needsALook = useNeedsALook();
  return (
    <div className="grid grid-cols-3 gap-7">
      <Tile
        to="songs"
        icon={SECTION_LOOK.songs.icon}
        colour={SECTION_LOOK.songs.colour}
        title={
          songs === undefined
            ? t("backstage.songs")
            : t("backstage.tile.songs", { count: songs.length })
        }
        status={
          needsALook === 0
            ? t("backstage.tile.songs.fine")
            : t("backstage.tile.songs.problems", { count: needsALook })
        }
        flag={
          needsALook === 0
            ? undefined
            : t("backstage.tile.toFix", { count: needsALook })
        }
      />
      <Tile
        to="downloads"
        icon={SECTION_LOOK.downloads.icon}
        colour={SECTION_LOOK.downloads.colour}
        title={t("stage.overlay.downloads")}
        status={
          downloading > 0
            ? t("backstage.tile.downloading", { count: downloading })
            : mirror === undefined || mirror.songs === 0
              ? t("backstage.tile.downloads.search")
              : t("backstage.tile.downloads.usdb", { count: mirror.songs })
        }
      />
      <Tile
        to="mics"
        icon={SECTION_LOOK.mics.icon}
        colour={SECTION_LOOK.mics.colour}
        title={t("backstage.soundCheck")}
        status={t("backstage.tile.soundCheck")}
      />
      <Tile
        to="profiles"
        icon={SECTION_LOOK.profiles.icon}
        colour={SECTION_LOOK.profiles.colour}
        title={t("backstage.profiles")}
        status={
          profiles === undefined
            ? t("backstage.tile.profiles.intro")
            : t("backstage.tile.profiles", { count: profiles.length })
        }
      />
      <Tile
        to="options"
        icon={SECTION_LOOK.options.icon}
        colour={SECTION_LOOK.options.colour}
        title={t("stage.overlay.options")}
        status={t("backstage.tile.options")}
      />
      <Tile
        to="people"
        icon="people"
        colour="bg-yellow text-on-bright"
        title={
          party === null
            ? t("stage.overlay.people")
            : t("backstage.tile.join", { code: party.joinCode })
        }
        status={t("backstage.tile.people", {
          count: party?.members.length ?? 0,
        })}
      />
    </div>
  );
}
