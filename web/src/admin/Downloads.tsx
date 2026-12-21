// The Downloads page (v1 spec #47, #193), a section of the Admin area and
// full screen on the Stage
// (`stage/overlays/DownloadsOverlay.tsx`): OpenStar's mirror of USDB's song
// list and where it stands (`downloads/MirrorPanel.tsx`), the started
// Downloads (`DownloadList`, #196), and the search over the mirror with its
// sort and filters (`downloads/UsdbBrowser.tsx`). Its notices say how to
// set the USDB credentials, that the login failed, and why the last mirror
// run failed. Opening the page asks for a fresh mirror (the server updates
// it only when it is more than a day old). Nothing here needs the Admin PIN
// except starting a Download, which the video picker asks for.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { api } from "../api/api";
import { usdbMirrorQuery, usdbStatusQuery } from "../api/queries";
import { MirrorPanel } from "../downloads/MirrorPanel";
import { UsdbBrowser } from "../downloads/UsdbBrowser";
import type { UsdbMirrorStatus } from "../generated/UsdbMirrorStatus";
import type { UsdbState } from "../generated/UsdbState";
import { LibraryReadOnlyNotice } from "../guarded/LibraryReadOnlyNotice";
import { userMessageText } from "../i18n/serverText";
import { t } from "../i18n/t";
import type { LiveStore } from "../live/liveStore";
import { OwnerFold } from "../ui/OwnerFold";
import { DownloadList } from "./DownloadList";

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
      <DownloadList store={store} />
      <UsdbBrowser foldOwnerDetail={foldOwnerDetail} />
      {/* Below the search: the list's upkeep is not what the page is for. */}
      <MirrorPanel status={status} mirror={mirror} />
    </section>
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
