import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import {
  libraryProblemsQuery,
  profilesQuery,
  songsQuery,
  usdbMirrorQuery,
} from "../api/queries";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Icon } from "../ui/Icon";
import { ADMIN_SECTIONS } from "./AdminArea";
import { adminTestSlot } from "./adminTestSlot";

const COLOURS: Record<(typeof ADMIN_SECTIONS)[number]["to"], string> = {
  "/admin/songs": "bg-purple",
  "/admin/downloads": "bg-blue",
  "/admin/profiles": "bg-party-bubblegum",
};

/**
 * `/admin` with no section chosen: what the Admin area is, and its sections,
 * each saying what it holds, so nobody opens one to find out.
 */
export function AdminHome() {
  const songs = useQuery(songsQuery()).data?.songs.length;
  const rejected = useQuery(libraryProblemsQuery).data?.filter(
    (problem) => problem.severity === "rejection",
  ).length;
  const profiles = useQuery(profilesQuery).data?.length;
  const usdb = useQuery(usdbMirrorQuery).data?.songs;
  const status: Record<(typeof ADMIN_SECTIONS)[number]["to"], string | null> = {
    "/admin/songs":
      songs === undefined
        ? null
        : rejected === undefined || rejected === 0
          ? t("admin.home.songs", { count: songs })
          : t("admin.home.songsRejected", { count: songs, rejected }),
    "/admin/downloads":
      usdb === undefined || usdb === 0
        ? null
        : t("admin.home.downloads", { count: usdb }),
    "/admin/profiles":
      profiles === undefined
        ? null
        : t("admin.home.profiles", { count: profiles }),
  };
  return (
    <div className="flex flex-col gap-4">
      <p className="text-lg text-ink-2">{t("admin.intro")}</p>
      <ul className="grid gap-3 lg:grid-cols-3">
        {ADMIN_SECTIONS.map(({ to, label, icon }) => (
          <li key={to}>
            <Link
              to={to}
              className="block rounded-card-sm outline-none focus-visible:outline-6 focus-visible:outline-yellow"
            >
              <Card radius="small" className="flex items-center gap-4 p-5">
                <span
                  className={`inline-flex size-14 shrink-0 items-center justify-center rounded-full text-white ${COLOURS[to]}`}
                >
                  <Icon name={icon} className="size-7" />
                </span>
                <span className="flex min-w-0 grow flex-col">
                  <span className="text-2xl font-semibold">{t(label)}</span>
                  {status[to] === null ? null : (
                    <span className="text-base text-ink-2">{status[to]}</span>
                  )}
                </span>
                <Icon name="chevron" className="size-6 shrink-0 text-mute" />
              </Card>
            </Link>
          </li>
        ))}
      </ul>
      {adminTestSlot()}
    </div>
  );
}
