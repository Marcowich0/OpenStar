// The Downloads page (v1 spec #47, #193), a section of the Admin area and
// full screen on the Stage (`stage/overlays/DownloadsOverlay.tsx`). It has
// three views, one at a time (Marc asked, 2026-12-22: the list of every
// Download there ever was stood between the page's top and its search):
//
// - "Find songs": the search over OpenStar's mirror of USDB's song list with
//   its sort and filters (`downloads/UsdbBrowser.tsx`). The page opens on it.
//   A song's own row says how its Download goes, so nobody has to leave.
// - "Activity": the Downloads that run or wait, and those of the last day
//   (`DownloadList`, #196). Its pill counts the active ones.
// - "USDB list": where the mirror stands (`downloads/MirrorPanel.tsx`).
//
// The notices above them say how to set the USDB credentials, that the login
// failed, and why the last mirror run failed. Opening the page asks for a
// fresh mirror (the server updates it only when it is more than a day old).
// Nothing here needs the Admin PIN except starting a Download.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";

import { api } from "../api/api";
import { usdbMirrorQuery, usdbStatusQuery } from "../api/queries";
import { downloadActivity, downloadsByUsdbId } from "../downloads/activity";
import { MirrorPanel } from "../downloads/MirrorPanel";
import { UsdbBrowser } from "../downloads/UsdbBrowser";
import { NO_FILTERS, type UsdbFilters } from "../downloads/usdbFilters";
import { useNow } from "../downloads/when";
import type { UsdbMirrorStatus } from "../generated/UsdbMirrorStatus";
import type { UsdbState } from "../generated/UsdbState";
import { LibraryReadOnlyNotice } from "../guarded/LibraryReadOnlyNotice";
import { userMessageText } from "../i18n/serverText";
import { t, type MessageKey } from "../i18n/t";
import type { IconName } from "../icons/icons";
import type { LiveStore } from "../live/liveStore";
import { Icon } from "../ui/Icon";
import { OwnerFold } from "../ui/OwnerFold";
import { DownloadList } from "./DownloadList";
import { useLiveJobs } from "./useLiveJobs";

type View = "find" | "activity" | "list";

const VIEWS: readonly { view: View; label: MessageKey; icon: IconName }[] = [
  { view: "find", label: "admin.downloads.view.find", icon: "search" },
  {
    view: "activity",
    label: "admin.downloads.view.activity",
    icon: "download",
  },
  { view: "list", label: "admin.downloads.view.list", icon: "list" },
];

export function Downloads({
  store,
  showTitle = true,
  foldOwnerDetail = false,
}: {
  /** The live store the list follows; the browser's own by default. */
  store?: LiveStore | undefined;
  /** Shows the page's heading; the Stage has its own. */
  showTitle?: boolean;
  /**
   * On the Stage: a USDB setup problem shows one friendly line, its variable
   * names folded "For the owner". The Admin area shows them in full.
   */
  foldOwnerDetail?: boolean;
} = {}) {
  const status = useQuery(usdbStatusQuery).data?.state;
  const mirror = useQuery(usdbMirrorQuery).data;
  const jobs = useLiveJobs(store);
  const activity = downloadActivity(jobs ?? [], useNow());
  const [view, setView] = useState<View>("find");
  const [filters, setFilters] = useState<UsdbFilters>(NO_FILTERS);
  useRefreshOnOpen();

  return (
    <section className="@container flex min-w-0 flex-col gap-5">
      {showTitle ? (
        <h2 className="text-3xl font-bold">{t("admin.downloads")}</h2>
      ) : null}
      <div className="flex flex-col gap-3 empty:hidden" data-section-notices>
        <LibraryReadOnlyNotice />
        <UsdbNotices
          status={status}
          mirror={mirror}
          foldOwnerDetail={foldOwnerDetail}
        />
      </div>
      <ViewPicker
        view={view}
        setView={setView}
        active={activity.active.length}
        filling={mirror?.state.type === "filling" ? mirror.state.percent : null}
      />
      {/* Only the shown view is there: the Stage's focus ring would find the
          buttons of a hidden one. */}
      {view === "find" ? (
        <UsdbBrowser
          filters={filters}
          setFilters={setFilters}
          downloads={downloadsByUsdbId(activity)}
          foldOwnerDetail={foldOwnerDetail}
        />
      ) : view === "activity" ? (
        <DownloadList store={store} />
      ) : (
        <MirrorPanel status={status} mirror={mirror} />
      )}
    </section>
  );
}

/** The page's three views as pills, with what goes on in the unseen ones. */
function ViewPicker({
  view,
  setView,
  active,
  filling,
}: {
  view: View;
  setView: (view: View) => void;
  /** How many Downloads run or wait. */
  active: number;
  /** How far the mirror's first fill is; `null` when none runs. */
  filling: number | null;
}) {
  const note: Record<View, string | null> = {
    find: null,
    activity:
      active === 0 ? null : t("admin.downloads.count", { count: active }),
    list:
      filling === null
        ? null
        : t("admin.downloads.view.list.filling", { percent: filling }),
  };
  return (
    <ToggleButtonGroup
      aria-label={t("admin.downloads.views")}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[view]}
      onSelectionChange={(keys) => {
        const next = VIEWS.find((one) => keys.has(one.view));
        if (next !== undefined) setView(next.view);
      }}
      className="flex max-w-full gap-1 self-start rounded-full bg-surface p-1.5 shadow-ledge-lg"
    >
      {VIEWS.map(({ view: id, label, icon }) => (
        <ToggleButton
          key={id}
          id={id}
          className="inline-flex min-h-12 min-w-0 cursor-pointer items-center gap-2 rounded-full px-3 text-base font-semibold whitespace-nowrap text-ink-2 outline-none transition-colors duration-150 data-focus-visible:outline-6 data-focus-visible:outline-yellow data-hovered:text-ink data-selected:bg-ink-fill data-selected:text-white @xl:px-5 @xl:text-lg"
        >
          {/* The words alone where the three just fit: a Phone. */}
          <span className="hidden @xl:inline-flex">
            <Icon name={icon} className="size-5" />
          </span>
          {t(label)}{" "}
          {note[id] === null ? null : (
            <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-blue px-2 text-base font-bold text-white tabular-nums">
              {note[id]}
            </span>
          )}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

/** Asks the server for a fresh mirror once, when the page opens. */
function useRefreshOnOpen() {
  const queryClient = useQueryClient();
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    api("POST /api/usdb/mirror/refresh").then(
      (answer) => {
        queryClient.setQueryData(usdbMirrorQuery.queryKey, answer);
      },
      () => {
        // The mirror's status query shows what there is; nothing to add.
      },
    );
  }, [queryClient]);
}

interface UsdbProps {
  status: UsdbState | undefined;
  mirror: UsdbMirrorStatus | undefined;
}

const NOTICE =
  "rounded-card-sm bg-warn-bg px-5 py-3 text-lg font-semibold text-warn-fg";

function Notice({ children }: { children: string }) {
  return <p className={NOTICE}>{children}</p>;
}

/** A setup problem on the Stage: one friendly line, the detail folded. */
function FoldedNotice({ line, detail }: { line: string; detail: string }) {
  return (
    <div className={`flex flex-col gap-2 ${NOTICE}`}>
      <p>{line}</p>
      <OwnerFold className="text-base">
        <p className="text-lg font-medium">{detail}</p>
      </OwnerFold>
    </div>
  );
}

/** The Stage's friendly line for the login states whose text is for the owner. */
function stageLine(status: UsdbState | undefined): string | null {
  switch (status) {
    case "credentialsMissing":
      return t("admin.downloads.stage.notSetUp");
    case "loginFailed":
      return t("admin.downloads.stage.loginFailed");
    case undefined:
    case "loggedIn":
    case "checking":
    case "unreachable":
    case "gaveUp":
      return null;
  }
}

function loginNotice(status: UsdbState | undefined): string | null {
  switch (status) {
    case undefined:
    case "loggedIn":
      return null;
    case "credentialsMissing":
      return t("admin.downloads.credentialsMissing");
    case "checking":
      return t("admin.downloads.checking");
    case "loginFailed":
      return t("admin.downloads.loginFailed");
    case "unreachable":
      return t("admin.downloads.unreachable");
    case "gaveUp":
      return t("admin.downloads.gaveUp");
  }
}

function UsdbNotices({
  status,
  mirror,
  foldOwnerDetail,
}: UsdbProps & { foldOwnerDetail: boolean }) {
  const login = loginNotice(status);
  const line = foldOwnerDetail ? stageLine(status) : null;
  return (
    <>
      {login === null ? null : line === null ? (
        <Notice>{login}</Notice>
      ) : (
        <FoldedNotice line={line} detail={login} />
      )}
      {mirror?.lastFailure == null ? null : (
        <Notice>
          {t("admin.downloads.lastFailure", {
            reason: userMessageText(mirror.lastFailure),
          })}
        </Notice>
      )}
    </>
  );
}
