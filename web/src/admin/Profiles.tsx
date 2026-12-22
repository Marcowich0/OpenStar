// The Admin area's Profiles section (v1 spec #48, "Profiles"; #45), also
// Backstage's on the Stage: every Profile with its avatar, name and last
// sung, refreshed by the `profiles` change notice.
//
// A row is one line, as in Songs; choosing it opens the Profile's panel
// (Marc asked, 2026-12-22: three buttons on every row, a red Delete among
// them, read as a wall): beside the list on a wide screen and on the Stage,
// under the row on a narrow one. The panel holds the Profile's page with its
// stats (spec #244), Edit, which swaps the page for the Phone's "Change
// name, look or colour" form (not guarded: anyone may edit any Profile, spec
// #244), and Delete. It is the only place a Profile is deleted: a guarded
// action (it deletes kept data, the Profile's Score records with it)
// confirmed by a press and hold. Without an Unlock the Admin PIN pad comes
// first.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";

import { api, ApiFailure, type Refusal } from "../api/api";
import { profilesQuery } from "../api/queries";
import type { Profile } from "../generated/Profile";
import type { ProfileId } from "../generated/ProfileId";
import type { ProfileEdit } from "../generated/ProfileEdit";
import type { UserMessage } from "../generated/UserMessage";
import { useGuardedAction } from "../guarded/useGuardedAction";
import { userMessageText } from "../i18n/serverText";
import { t } from "../i18n/t";
import type { LiveStore } from "../live/liveStore";
import { liveStore } from "../live/useLive";
import { formatDay } from "../profile/formatDay";
import { LookForm } from "../profile/LookForm";
import { ProfilePage } from "../profile/ProfilePage";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { HoldButton } from "../ui/HoldButton";
import { Icon } from "../ui/Icon";
import { AdminSection } from "./AdminSection";
import { useRoomForSplit } from "./useRoomForSplit";

export function Profiles({
  store = liveStore(),
  showTitle = true,
  split: splitAsked,
}: {
  /** The live state the edit form checks tonight's Guest names against. */
  store?: LiveStore;
  /** Shows the heading; off where a frame around the section names it (Backstage). */
  showTitle?: boolean;
  /**
   * The Profile's panel beside the list rather than under its row. By default
   * the window decides; Backstage, drawn in the Stage's frame, says.
   */
  split?: boolean;
} = {}) {
  const list = useQuery(profilesQuery);
  const roomForSplit = useRoomForSplit();
  const split = splitAsked ?? roomForSplit;
  const [chosen, setChosen] = useState<ProfileId | null>(null);
  // Beside the list a panel always shows: the first Profile's until one is
  // chosen, and again once the chosen one is deleted.
  const open =
    list.data?.find((profile) => profile.id === chosen) ??
    (split ? list.data?.[0] : undefined);
  const panel = (profile: Profile) => (
    <ProfilePanel key={profile.id} profile={profile} store={store} />
  );

  return (
    <AdminSection title={t("admin.profiles")} showTitle={showTitle}>
      {list.data ? (
        list.data.length === 0 ? (
          <p className="py-4 text-center">{t("admin.profiles.empty")}</p>
        ) : (
          <div
            className={
              split
                ? "grid grid-cols-[minmax(0,1fr)_28rem] items-start gap-5"
                : ""
            }
          >
            <ul
              aria-label={t("admin.profiles.list")}
              className="flex min-w-0 flex-col gap-1.5"
            >
              {list.data.map((profile) => (
                <AdminProfileRow
                  key={profile.id}
                  profile={profile}
                  open={open?.id === profile.id}
                  onChoose={() => {
                    // Under its row a second press folds the panel away.
                    setChosen(
                      !split && open?.id === profile.id ? null : profile.id,
                    );
                  }}
                  below={
                    !split && open?.id === profile.id
                      ? panel(profile)
                      : undefined
                  }
                />
              ))}
            </ul>
            {split && open ? (
              <div className="sticky top-0">{panel(open)}</div>
            ) : null}
          </div>
        )
      ) : (
        <p role="status" className="py-4 text-center">
          {t(list.isError ? "admin.profiles.failed" : "admin.profiles.loading")}
        </p>
      )}
    </AdminSection>
  );
}

/** What a failed delete shows on its row. */
type Problem = { kind: "refused"; refusal: Refusal } | { kind: "failed" };

function problemOf(error: unknown): Problem {
  return error instanceof ApiFailure && error.failure.kind === "refused"
    ? { kind: "refused", refusal: error.failure.error }
    : { kind: "failed" };
}

function problemText(problem: Problem): string {
  if (problem.kind === "failed") return t("admin.profiles.deleteFailed");
  return userMessageText(problem.refusal);
}

/**
 * Saves an Admin edit; resolves to a problem to show, or `null` once saved
 * (the `profiles` notice refreshes every list and every Phone showing it).
 */
async function saveProfile(
  profile: Profile,
  edit: ProfileEdit,
): Promise<UserMessage | null> {
  try {
    await api("PATCH /api/profiles/{id}", {
      params: { id: String(profile.id) },
      body: edit,
    });
    return null;
  } catch (error: unknown) {
    const problem = problemOf(error);
    return problem.kind === "refused"
      ? problem.refusal
      : { code: "serverError" };
  }
}

/** One Profile: its avatar, name and last sung; choosing it opens its panel. */
function AdminProfileRow({
  profile,
  open,
  onChoose,
  below,
}: {
  profile: Profile;
  /** Its panel shows. */
  open: boolean;
  onChoose: () => void;
  /** The Profile's panel, under its row on a narrow screen. */
  below?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={onChoose}
        className={`flex min-h-16 w-full min-w-0 cursor-pointer items-center gap-3 rounded-[22px] px-2 py-1.5 text-left outline-none focus-visible:outline-6 focus-visible:outline-yellow ${open ? "bg-cream ring-3 ring-ink" : "hover:bg-cream"}`}
      >
        <span aria-hidden="true" className="flex shrink-0">
          <Avatar
            name={profile.name}
            avatar={profile.avatar}
            colour={profile.favouriteColour}
            size={48}
          />
        </span>
        <span className="flex min-w-0 grow flex-col gap-0.5">
          <span className="truncate text-lg leading-tight font-semibold text-ink">
            {profile.name}
          </span>
          <span className="text-sm text-ink-2">
            {profile.lastSungAt === null
              ? t("admin.profiles.neverSung")
              : t("admin.profiles.lastSung", {
                  date: formatDay(profile.lastSungAt),
                })}
          </span>
        </span>
        <Icon
          name="chevron"
          className={`size-5 shrink-0 text-mute ${below === undefined ? "" : "rotate-90"}`}
        />
      </button>
      {below}
    </li>
  );
}

/** A Profile's panel: Edit and Delete, and its page or the Edit form. */
function ProfilePanel({
  profile,
  store,
}: {
  profile: Profile;
  store: LiveStore;
}) {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [editing, setEditing] = useState(false);
  const deleteHelpId = useId();
  const remove = useGuardedAction(() =>
    api("DELETE /api/profiles/{id}", { params: { id: String(profile.id) } }),
  );

  function onHold() {
    setProblem(null);
    remove.run().then(
      (outcome) => {
        // The `profiles` notice refreshes every list; this one need not wait.
        if (outcome.kind === "done")
          void queryClient.invalidateQueries(profilesQuery);
      },
      (error: unknown) => {
        setProblem(problemOf(error));
      },
    );
  }

  return (
    <section
      aria-label={t("admin.profiles.panel", { name: profile.name })}
      className="mb-2 flex min-w-0 flex-col gap-5 rounded-card-sm bg-cream p-4"
    >
      {editing ? (
        <LookForm
          kind="profile"
          level={3}
          title={t("admin.profiles.editTitle", { name: profile.name })}
          store={store}
          profile={profile}
          onSave={async (edit) => {
            const refusal = await saveProfile(profile, edit);
            if (refusal === null) {
              void queryClient.invalidateQueries(profilesQuery);
              setEditing(false);
            }
            return refusal;
          }}
        />
      ) : (
        <ProfilePage profileId={profile.id} headingLevel={3} />
      )}
      <div className="flex flex-col gap-2 rounded-[22px] bg-surface px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="small"
            fill="cream"
            className="grow"
            aria-label={
              editing
                ? t("admin.profiles.editClose")
                : t("admin.profiles.edit", { name: profile.name })
            }
            onPress={() => {
              setEditing(!editing);
            }}
          >
            {t(
              editing ? "admin.profiles.editClose" : "admin.profiles.editShort",
            )}
          </Button>
          <HoldButton
            fill="outline-red"
            size="small"
            aria-label={t("admin.profiles.delete", { name: profile.name })}
            aria-describedby={deleteHelpId}
            onHold={onHold}
            // As wide as the hint under it, so the hint stays in the panel.
            className="min-w-36 grow"
          >
            {t("admin.profiles.deleteShort")}
          </HoldButton>
        </div>
        {/* Below the hold's own "Hold for a moment" hint. */}
        <p id={deleteHelpId} className="pt-7 text-sm text-ink-2">
          {t("admin.profiles.deleteHelp")}
        </p>
        {problem ? (
          <p role="alert" className="font-semibold text-red">
            {problemText(problem)}
          </p>
        ) : null}
      </div>
      {remove.dialog}
    </section>
  );
}
