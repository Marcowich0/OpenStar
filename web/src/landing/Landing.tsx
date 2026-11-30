import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { profilesQuery, songsQuery } from "../api/queries";
import { t } from "../i18n/t";
import { Logo } from "../phone/Logo";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { Icon } from "../ui/Icon";
import { coverWallColumns } from "./coverWall";
import { CoverWall } from "./CoverWall";

export interface LandingProps {
  /** "Start the Stage": takes this browser to `/stage`. */
  onStartStage: () => void;
  /** "Join a Party": the Join code pad, as on a Phone. */
  onJoin: () => void;
  /** The cover wall's shuffle source (tests pass a fixed one). */
  random?: () => number;
}

/**
 * The desktop landing page: what `/` shows a wide screen that is in no
 * Party. On the left what OpenStar is, the Library's size and the two ways
 * in; on the right a wall of the Library's covers scrolling by. A Phone
 * gets the Join code pad straight away instead.
 */
export function Landing({
  onStartStage,
  onJoin,
  random = Math.random,
}: LandingProps) {
  const songs = useQuery(songsQuery()).data?.songs;
  const profiles = useQuery(profilesQuery).data;
  const columns = useMemo(
    () => (songs ? coverWallColumns(songs, random) : []),
    [songs, random],
  );
  const duets = songs?.filter((song) => song.duet).length ?? 0;
  const counts = [
    songs && songs.length > 0
      ? t("landing.songs", { count: songs.length })
      : null,
    duets > 0 ? t("landing.duets", { count: duets }) : null,
    profiles && profiles.length > 0
      ? t("landing.profiles", { count: profiles.length })
      : null,
  ].filter((count) => count !== null);

  return (
    <main className="relative min-h-dvh overflow-hidden">
      <CoverWall columns={columns} />
      <div className="relative flex min-h-dvh w-[56%] flex-col pr-[2vw] pl-[6vw] pt-10 pb-12">
        <Logo />
        <div className="my-auto flex flex-col items-start pt-12">
          <h1 className="text-[clamp(2.75rem,4.4vw,6rem)] leading-[1.05] font-bold">
            {t("landing.title")}
          </h1>
          <p className="mt-6 max-w-[38rem] text-[clamp(1.25rem,1.6vw,1.75rem)] leading-snug text-ink-2">
            {t("landing.lede")}
          </p>
          {counts.length > 0 ? (
            <ul className="mt-8 flex flex-wrap gap-3">
              {counts.map((count) => (
                <li key={count}>
                  <Chip className="text-xl">{count}</Chip>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-12 flex flex-wrap gap-5">
            <Button fill="green" onPress={onStartStage}>
              <Icon name="tv" className="size-9" />
              {t("landing.startStage")}
            </Button>
            <Button onPress={onJoin}>
              <Icon name="people" className="size-8" />
              {t("landing.join")}
            </Button>
          </div>
          <a
            href="/admin"
            className="mt-10 rounded-full py-2 text-xl font-semibold text-ink-2 underline outline-none focus-visible:outline-6 focus-visible:outline-yellow"
          >
            {t("landing.admin")}
          </a>
        </div>
      </div>
    </main>
  );
}
