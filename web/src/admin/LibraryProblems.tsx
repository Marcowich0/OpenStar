// The Admin area's Library problems section (v1 spec #46, "Library
// problems"): every rejected file, every warning and every hidden duplicate,
// with its path and its reason, and the Rescan button. They stand in a group
// for each severity, the ones that keep a Song from the Players first, and a
// long group shows its first few until asked for all. Nothing here is
// guarded: anyone in the Party can see why a Song they copied in does not
// show up, and rescan.
//
// The list and the scan state refresh only from the server's `library`
// change notice, which a finished scan sends (`QUERIES_BY_TOPIC`); nothing
// polls.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { api } from "../api/api";
import { libraryProblemsQuery, scanStatusQuery } from "../api/queries";
import type { LibraryProblem } from "../generated/LibraryProblem";
import type { ProblemSeverity } from "../generated/ProblemSeverity";
import type { ScanStatus } from "../generated/ScanStatus";
import { problemReasonText } from "../i18n/serverText";
import { type MessageKey, t } from "../i18n/t";
import type { IconName } from "../icons/icons";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { AdminSection } from "./AdminSection";

/**
 * The scan state to keep once the Rescan's answer arrives. The answer is the
 * state when the Rescan started; if the scan's finished notice got here
 * first, the cache already knows a later scan and keeps it.
 */
export function afterRescan(
  cached: ScanStatus | undefined,
  answer: ScanStatus,
): ScanStatus {
  return cached !== undefined && cached.finished > answer.finished
    ? cached
    : answer;
}

export function LibraryProblems() {
  return (
    <AdminSection title={t("admin.libraryProblems")}>
      <LibraryProblemsBody />
    </AdminSection>
  );
}

/** The section's content alone: the Songs section shows it under its filter. */
export function LibraryProblemsBody() {
  const problems = useQuery(libraryProblemsQuery);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="min-w-0 grow basis-64">
          {t("admin.libraryProblems.intro")}
        </p>
        <Rescan />
      </div>
      {problems.data ? (
        <ProblemList problems={problems.data} />
      ) : (
        <p className="py-4 text-center">
          {t(
            problems.isError
              ? "admin.libraryProblems.failed"
              : "admin.libraryProblems.loading",
          )}
        </p>
      )}
    </div>
  );
}

function Rescan() {
  const queryClient = useQueryClient();
  const scan = useQuery(scanStatusQuery);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = starting || scan.data?.running === true;

  const rescan = async () => {
    setStarting(true);
    setFailed(false);
    try {
      const answer = await api("POST /api/library/rescan");
      queryClient.setQueryData(scanStatusQuery.queryKey, (cached) =>
        afterRescan(cached, answer),
      );
    } catch {
      setFailed(true);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button
        fill="cream"
        size="small"
        isDisabled={running}
        onPress={() => {
          void rescan();
        }}
      >
        {t("admin.libraryProblems.rescan")}
      </Button>
      <p role="status" className="font-semibold text-ink">
        {running
          ? t("admin.libraryProblems.scanning")
          : failed
            ? t("admin.libraryProblems.rescanFailed")
            : null}
      </p>
    </div>
  );
}

/** Each severity's group, the one that keeps a Song from the Players first. */
const GROUPS: readonly {
  severity: ProblemSeverity;
  title: MessageKey;
  help: MessageKey;
  icon: IconName;
  look: string;
}[] = [
  {
    severity: "rejection",
    title: "admin.libraryProblems.rejection",
    help: "admin.libraryProblems.rejection.help",
    icon: "alert",
    look: "bg-warn-bg text-warn-fg",
  },
  {
    severity: "warning",
    title: "admin.libraryProblems.warning",
    help: "admin.libraryProblems.warning.help",
    icon: "alert",
    look: "bg-yellow text-on-bright",
  },
  {
    severity: "hidden",
    title: "admin.libraryProblems.hidden",
    help: "admin.libraryProblems.hidden.help",
    icon: "list",
    look: "bg-passed text-ink-2",
  },
];

/** How many problems a group shows before "Show all". */
const SHOWN = 8;

function ProblemList({ problems }: { problems: LibraryProblem[] }) {
  if (problems.length === 0)
    return (
      <p className="py-4 text-center">{t("admin.libraryProblems.none")}</p>
    );
  return GROUPS.map((group) => {
    const own = problems.filter(({ severity }) => severity === group.severity);
    return own.length === 0 ? null : (
      <ProblemGroup key={group.severity} group={group} problems={own} />
    );
  });
}

function ProblemGroup({
  group,
  problems,
}: {
  group: (typeof GROUPS)[number];
  problems: LibraryProblem[];
}) {
  const titleId = useId();
  const [all, setAll] = useState(false);
  const shown = all ? problems : problems.slice(0, SHOWN);
  return (
    <section className="flex flex-col gap-3 rounded-card-sm bg-cream p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className={`inline-flex size-11 shrink-0 items-center justify-center rounded-full ${group.look}`}
        >
          <Icon name={group.icon} className="size-6" />
        </span>
        <div className="flex min-w-0 flex-col">
          <h3 className="flex items-baseline gap-2 text-xl leading-tight font-bold text-ink">
            <span id={titleId}>{t(group.title)}</span>
            <span className="text-base font-semibold text-ink-2 tabular-nums">
              {t("admin.songs.filter.count", { count: problems.length })}
            </span>
          </h3>
          <p className="text-base text-ink-2">{t(group.help)}</p>
        </div>
      </div>
      <ul aria-labelledby={titleId} className="flex flex-col gap-1.5">
        {shown.map((problem, index) => (
          <li
            // A file can have several problems, and the list has no ids.
            key={`${problem.path}#${String(index)}`}
            className="flex min-w-0 flex-col gap-0.5 rounded-[18px] bg-surface px-4 py-2.5"
          >
            <span className="text-base leading-snug font-semibold [overflow-wrap:anywhere] text-ink">
              {problem.path}
            </span>
            <span className="text-base leading-snug [overflow-wrap:anywhere]">
              {problemReasonText(problem.reason)}
            </span>
          </li>
        ))}
      </ul>
      {problems.length <= SHOWN ? null : (
        <Button
          size="small"
          className="self-center"
          onPress={() => {
            setAll(!all);
          }}
        >
          {all
            ? t("admin.libraryProblems.showFewer")
            : t("admin.libraryProblems.showAll", { count: problems.length })}
        </Button>
      )}
    </section>
  );
}
