// The Queue overlay (v1 spec #55, "Overlays: Songs, Queue and People"): the
// Requests as rows, the head of the Queue first, ringed in green and marked
// up next. Each row carries the Phone Queue tab's actions under the same
// rules (`phone/queue/queueActions.ts`) as round buttons in the row itself,
// so the arrows reach them without opening anything: Play next, Move up,
// Move down, and Remove, which is a hold. The head never moves, so its row
// shows no move buttons; elsewhere a move that can't happen is greyed and
// shakes. The Request whose Song plays can't be removed here. The singers'
// avatars are the Change singers button: it opens the Party members as a
// pick list, toggled with Enter, up to the seat count. Changes made here
// don't toast: the store keeps no toast for a change the Stage made.

import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { profilesQuery, songQuery } from "../../api/queries";
import type { PartyMemberId } from "../../generated/PartyMemberId";
import type { PartySnapshot } from "../../generated/PartySnapshot";
import type { Profile } from "../../generated/Profile";
import type { QueueMove } from "../../generated/QueueMove";
import type { Request } from "../../generated/Request";
import type { RequestId } from "../../generated/RequestId";
import type { UserMessage } from "../../generated/UserMessage";
import { userMessageText } from "../../i18n/serverText";
import { t } from "../../i18n/t";
import type { LiveState } from "../../live/liveState";
import type { LiveStore } from "../../live/liveStore";
import { SEATS } from "../../live/seats";
import { useLive } from "../../live/useLive";
import { memberLook } from "../../phone/memberLook";
import { headState, requestActions } from "../../phone/queue/queueActions";
import { moveRequest, removeRequest } from "../../phone/queue/queueCommands";
import { memberName } from "../../phone/queue/QueueTab";
import {
  setRequestedPlayers,
  type CommandResult,
} from "../../phone/songs/requestCommands";
import { Avatar } from "../../ui/Avatar";
import { Button } from "../../ui/Button";
import { Cover } from "../../ui/Cover";
import { coverSongOf } from "../../ui/generatedCover";
import { HoldButton } from "../../ui/HoldButton";
import { Icon } from "../../ui/Icon";
import { StagePickList } from "../frame/StagePickList";
import { useStageFrame } from "../frame/stageFrameContext";
import { ByInput } from "../input/KeyHint";

const selectParty = (live: LiveState) => live.stage?.party ?? null;

/** "Bo, Jonas": the requested Players' names, in the catalogue's language. */
const NAMES = new Intl.ListFormat("en", { style: "short", type: "unit" });

/** The buttons of a row, named on the element as `data-queue-action`. */
type RowAction = QueueMove | "singers" | "remove";

/** The row button that last held the focus, to give it back after a move. */
interface FocusedAction {
  requestId: RequestId;
  action: RowAction;
  place: number;
}

export function QueueOverlay() {
  const { store } = useStageFrame();
  const party = useLive(selectParty, store);
  const profiles = useQuery(profilesQuery).data;
  const [singersOf, setSingersOf] = useState<RequestId | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const focused = useRef<FocusedAction | null>(null);
  const queue = party?.queue ?? [];

  // Reordering the rows moves their elements, and a moved or removed element
  // drops the focus. Give it back to the same button on the same Request, or
  // when that Request left, to the same button of the row now in its place.
  useLayoutEffect(() => {
    const last = focused.current;
    const root = list.current;
    if (!last || !root) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const rows = [...root.querySelectorAll<HTMLElement>("[data-request-id]")];
    const row =
      rows.find((r) => r.dataset.requestId === String(last.requestId)) ??
      rows[Math.min(last.place, rows.length - 1)];
    const target =
      row?.querySelector<HTMLElement>(
        `[data-queue-action="${last.action}"] button`,
      ) ?? row?.querySelector<HTMLElement>("[data-queue-action] button");
    target?.focus({ preventScroll: true });
  });

  if (party === null || queue.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center">
        <p className="text-4xl font-bold">{t("queue.empty")}</p>
        <p className="text-2xl text-ink-2">{t("queue.emptyHint")}</p>
      </div>
    );
  }

  return (
    <ol
      ref={list}
      aria-label={t("queue.list")}
      className="flex flex-col gap-5 p-2"
      onFocus={(event) => {
        const slot = event.target.closest<HTMLElement>("[data-queue-action]");
        const row = event.target.closest<HTMLElement>("[data-request-id]");
        if (!slot || !row) return;
        const requestId = Number(row.dataset.requestId);
        focused.current = {
          requestId,
          action: slot.dataset.queueAction as RowAction,
          place: queue.findIndex((r) => r.requestId === requestId),
        };
      }}
    >
      {queue.map((request, place) => (
        <QueueRow
          key={request.requestId}
          store={store}
          party={party}
          request={request}
          place={place}
          profiles={profiles}
          pickingSingers={singersOf === request.requestId}
          onPickSingers={() => {
            setSingersOf(request.requestId);
          }}
          onCloseSingers={() => {
            setSingersOf(null);
          }}
        />
      ))}
    </ol>
  );
}

function QueueRow({
  store,
  party,
  request,
  place,
  profiles,
  pickingSingers,
  onPickSingers,
  onCloseSingers,
}: {
  store: LiveStore;
  party: PartySnapshot;
  request: Request;
  place: number;
  profiles: readonly Profile[] | undefined;
  pickingSingers: boolean;
  onPickSingers: () => void;
  onCloseSingers: () => void;
}) {
  const song = useQuery(songQuery(request.songId)).data;
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<UserMessage | "noAnswer" | null>(null);
  const head = headState(party, request.requestId);
  const actions = requestActions(party, request.requestId);
  const players = request.requestedPlayers.flatMap((id) => {
    const member = party.members.find((m) => m.memberId === id);
    const look = member ? memberLook(member, profiles) : null;
    return member && look ? [{ member, look }] : [];
  });
  const adder = memberName(party.members, profiles, request.adder);
  const who =
    players.length === 0
      ? t("queue.everyone")
      : NAMES.format(players.map((s) => s.look.name));
  const by =
    request.adder === null
      ? t("queue.fromStage")
      : adder === null
        ? ""
        : t("queue.addedBy", { name: adder });
  const line = by === "" ? who : t("queue.whoBy", { who, by });
  const title = song?.song.headers.title ?? "";

  function run(command: Promise<CommandResult>) {
    setPending(true);
    setProblem(null);
    void command.then((result) => {
      setPending(false);
      if (!result.ok) setProblem(result.reason ?? "noAnswer");
    });
  }
  const move = (to: QueueMove) => () => {
    if (!pending) run(moveRequest(store, request.requestId, to));
  };
  const moves: { to: QueueMove; allowed: boolean; icon: ReactNode }[] =
    actions === null
      ? []
      : [
          {
            to: "next",
            allowed: actions.playNext,
            icon: <Icon name="fast-forward" className="size-8" />,
          },
          {
            to: "up",
            allowed: actions.moveUp,
            icon: <Icon name="chevron" className="size-9 -rotate-90" />,
          },
          {
            to: "down",
            allowed: actions.moveDown,
            icon: <Icon name="chevron" className="size-9 rotate-90" />,
          },
        ];
  const moveLabel = {
    next: t("queue.playNext"),
    up: t("queue.moveUp"),
    down: t("queue.moveDown"),
  } as const;

  return (
    <li
      className="relative flex flex-col gap-2"
      data-request-id={request.requestId}
      {...(head ? { "data-head": head } : {})}
    >
      <div
        className={`flex items-center gap-5 rounded-card-sm bg-surface p-4 shadow-ledge-sm ${head ? "ring-6 ring-green" : ""}`}
      >
        <span className="w-12 shrink-0 text-center text-4xl font-bold text-mute tabular-nums">
          {t("queue.place", { place: place + 1 })}
        </span>
        <Cover
          src={song?.media.cover ?? null}
          song={coverSongOf(song)}
          rim={4}
          className="w-24 shrink-0"
        />
        <span className="flex min-w-0 grow flex-col gap-1">
          {head && (
            <span
              className={`self-start rounded-full px-4 text-xl font-semibold ${head === "playing" ? "bg-red text-white" : "bg-green text-white"}`}
            >
              {t(head === "playing" ? "queue.playingNow" : "queue.upNext")}
            </span>
          )}
          <span
            data-testid="queue-row-title"
            className="truncate text-4xl leading-tight font-semibold"
          >
            {title}
          </span>
          <span className="truncate text-2xl text-ink-2">{line}</span>
        </span>
        {actions && (
          <>
            <span className="relative flex shrink-0">
              <Labelled action="singers" label={t("queue.changeSingers")}>
                <button
                  type="button"
                  aria-label={t("queue.changeSingers")}
                  aria-haspopup="menu"
                  aria-expanded={pickingSingers}
                  onClick={() => {
                    setProblem(null);
                    onPickSingers();
                  }}
                  className="flex h-16 min-w-16 cursor-pointer items-center justify-center rounded-full bg-cream px-1.5 shadow-ledge-sm outline-none focus-visible:outline-6 focus-visible:outline-yellow"
                >
                  {players.length === 0 ? (
                    <Icon name="people" className="size-9" />
                  ) : (
                    players.map(({ member, look }) => (
                      <span
                        key={member.memberId}
                        aria-hidden="true"
                        className="-ml-4 rounded-full ring-4 ring-cream first:ml-0"
                      >
                        <Avatar
                          name={look.name}
                          avatar={look.avatar}
                          colour={member.colour}
                          size={52}
                        />
                      </span>
                    ))
                  )}
                </button>
              </Labelled>
              {pickingSingers && (
                <SingersPickList
                  store={store}
                  party={party}
                  request={request}
                  title={title}
                  profiles={profiles}
                  onClose={onCloseSingers}
                />
              )}
            </span>
            <span className="flex shrink-0 items-center gap-3">
              {moves.map(({ to, allowed, icon }) =>
                head ? (
                  // The head never moves: keep the columns, show nothing.
                  <span key={to} aria-hidden="true" className="size-16" />
                ) : (
                  <Labelled key={to} action={to} label={moveLabel[to]}>
                    <Button
                      fill="cream"
                      size="icon"
                      aria-label={moveLabel[to]}
                      isDisabled={!allowed}
                      onPress={move(to)}
                    >
                      {icon}
                    </Button>
                  </Labelled>
                ),
              )}
              <Labelled
                action="remove"
                label={
                  actions.remove === "hold"
                    ? t("stage.queue.holdToRemove")
                    : t("queue.isPlaying")
                }
              >
                <HoldButton
                  fill="outline-red"
                  size="icon"
                  className="w-16"
                  aria-label={t("queue.remove")}
                  isDisabled={actions.remove === "playing"}
                  onHold={() => {
                    if (!pending) run(removeRequest(store, request.requestId));
                  }}
                >
                  <Icon name="trash" className="size-8" />
                </HoldButton>
              </Labelled>
            </span>
          </>
        )}
      </div>
      {problem !== null && <Problem problem={problem} />}
    </li>
  );
}

/**
 * A row button and its name, which shows above it while it has the focus
 * or the mouse: the buttons themselves are only icons.
 */
function Labelled({
  action,
  label,
  children,
}: {
  action: RowAction;
  label: string;
  children: ReactNode;
}) {
  return (
    <span data-queue-action={action} className="group relative flex shrink-0">
      {children}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bottom-full z-menu mb-3 rounded-full bg-ink-fill px-4 py-1 text-xl font-semibold whitespace-nowrap text-white opacity-0 transition-opacity group-hover:opacity-100 group-has-[:focus-visible]:opacity-100"
      >
        {label}
      </span>
    </span>
  );
}

function Problem({ problem }: { problem: UserMessage | "noAnswer" }) {
  return (
    <p role="alert" className="px-4 text-2xl font-semibold text-warn-fg">
      {problem === "noAnswer"
        ? t("request.noAnswer")
        : userMessageText(problem)}
    </p>
  );
}

/** The Party members to toggle as the singers of a Request. */
function SingersPickList({
  store,
  party,
  request,
  title,
  profiles,
  onClose,
}: {
  store: LiveStore;
  party: PartySnapshot;
  request: Request;
  title: string;
  profiles: readonly Profile[] | undefined;
  onClose: () => void;
}) {
  const [problem, setProblem] = useState<UserMessage | "noAnswer" | null>(null);
  const chosen = request.requestedPlayers;
  // Each Enter sends at once, from the singers the snapshot shows.
  const toggle = (memberId: PartyMemberId) => {
    const next = chosen.includes(memberId)
      ? chosen.filter((id) => id !== memberId)
      : [...chosen, memberId];
    if (next.length > SEATS) return;
    setProblem(null);
    void setRequestedPlayers(store, request.requestId, next).then((result) => {
      if (!result.ok) setProblem(result.reason ?? "noAnswer");
    });
  };
  return (
    <StagePickList
      aria-label={t("stage.queue.singers", { song: title })}
      onClose={onClose}
      className="top-full right-0 mt-4"
    >
      <div className="flex max-h-[560px] flex-col gap-3 overflow-y-auto">
        {party.members.map((member) => {
          const look = memberLook(member, profiles);
          const on = chosen.includes(member.memberId);
          const full = !on && chosen.length >= SEATS;
          return (
            <button
              key={member.memberId}
              type="button"
              role="menuitemcheckbox"
              aria-checked={on}
              aria-disabled={full || undefined}
              onClick={() => {
                toggle(member.memberId);
              }}
              className={`flex min-h-19 w-full cursor-pointer items-center gap-4 rounded-full bg-cream px-6 text-left text-3xl font-semibold ${full ? "opacity-45" : ""}`}
            >
              {look && (
                <span aria-hidden="true">
                  <Avatar
                    name={look.name}
                    avatar={look.avatar}
                    colour={member.colour}
                    size={52}
                  />
                </span>
              )}
              <span className="grow">{look?.name}</span>
              <span
                aria-hidden="true"
                className={`inline-flex size-10 items-center justify-center rounded-full ring-4 ring-ink ${on ? "bg-green" : "bg-surface"}`}
              >
                {on && <Icon name="check" className="size-7 text-white" />}
              </span>
            </button>
          );
        })}
      </div>
      <p className="px-2 text-xl text-ink-2">
        <ByInput
          keys={t("stage.queue.singersHint", { seats: SEATS })}
          pad={t("stage.queue.singersHint.pad", { seats: SEATS })}
        />
      </p>
      {problem !== null && <Problem problem={problem} />}
    </StagePickList>
  );
}
