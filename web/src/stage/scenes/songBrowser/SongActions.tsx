// The song browser's two actions for the selected Song: the big breathing
// ▶ Sing now (Enter, Ⓐ), which puts it at the front of the
// Queue and opens its Line-up, and the small + Queue beside it (`A`, Ⓧ),
// which adds it at the end and keeps the Stage on the song browser, even
// when it becomes the head (`stayOnSongBrowser`). Both are Requests from
// the Stage, so their Line-up seats everyone who gets a Mic. + Queue says
// where the Song went for a moment ("✓ Number 3"); a refusal shows above
// Sing now until the selection changes. Sing now sits under the Song's title,
// or the pair centres as one row while the join card is hidden.

import { useEffect, useRef, useState } from "react";

import type { SongSummary } from "../../../generated/SongSummary";
import type { UserMessage } from "../../../generated/UserMessage";
import { userMessageText } from "../../../i18n/serverText";
import { t } from "../../../i18n/t";
import type { CommandResult } from "../../../phone/songs/requestCommands";
import { Button } from "../../../ui/Button";
import { Chip } from "../../../ui/Chip";
import { Icon } from "../../../ui/Icon";
import { isTextField } from "../../frame/focusables";
import { useStageFrame, useStageKeys } from "../../frame/stageFrameContext";
import { KeyHint } from "../../input/KeyHint";
import { CAROUSEL_ARROWS } from "./SongCarousel";
import { addStageRequest, singNow } from "./stageRequest";

/** How long + Queue shows where the Song went. */
export const QUEUED_MS = 2500;

export interface SongActions {
  /** Sing now: to the front of the Queue, and on to its Line-up. */
  singNow: (song: SongSummary) => void;
  /** + Queue: to the end of the Queue, staying on the song browser. */
  queue: (song: SongSummary) => void;
  /** The place + Queue put the last Song at, while it shows. */
  queuedAt: number | null;
  /** The server's refusal of the last action, or `null`. */
  refusal: UserMessage | null;
  /** Forgets the last action's outcome (the selection changed). */
  clear: () => void;
}

/** The two actions and their outcome, shared by the carousel and the buttons. */
export function useSongActions(): SongActions {
  const { store, stayOnSongBrowser } = useStageFrame();
  const busy = useRef(false);
  const [queuedAt, setQueuedAt] = useState<number | null>(null);
  const [refusal, setRefusal] = useState<UserMessage | null>(null);

  useEffect(() => {
    if (queuedAt === null) return;
    const timer = setTimeout(() => {
      setQueuedAt(null);
    }, QUEUED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [queuedAt]);

  const run = (
    song: SongSummary,
    send: () => Promise<CommandResult>,
    done: () => void = () => {},
    refused: () => void = () => {},
  ) => {
    if (song.preparing || busy.current) return;
    busy.current = true;
    setRefusal(null);
    setQueuedAt(null);
    void send().then((result) => {
      busy.current = false;
      if (result.ok) {
        done();
      } else {
        refused();
        setRefusal(result.reason);
      }
    });
  };

  return {
    singNow: (song) => {
      run(song, () => singNow(store, song.id));
    },
    queue: (song) => {
      // With no head, the Request becomes it: stay on the song browser.
      const empty = store.getSnapshot().stage?.party?.head == null;
      if (empty && !song.preparing && !busy.current) stayOnSongBrowser(true);
      run(
        song,
        () => addStageRequest(store, song.id),
        () => {
          const queue = store.getSnapshot().stage?.party?.queue ?? [];
          const at = queue.findLastIndex(
            (r) => r.songId === song.id && r.adder === null,
          );
          setQueuedAt(at + 1);
        },
        () => {
          if (empty) stayOnSongBrowser(false);
        },
      );
    },
    queuedAt,
    refusal,
    clear: () => {
      setRefusal(null);
      setQueuedAt(null);
    },
  };
}

/** + Queue's width, fixed so the row can shift by exactly half of it. */
const QUEUE_WIDTH_PX = 240;
const GAP_PX = 24;

export function SongActionButtons({
  song,
  actions,
  centrePair,
  className = "",
}: {
  song: SongSummary;
  actions: SongActions;
  /**
   * Centre the two buttons as one row (the join card hidden, its chip in the
   * bottom-right corner) rather than Sing now under the Song's title, with
   * + Queue beside it (the card showing, the Up next banner bottom left).
   */
  centrePair: boolean;
  className?: string;
}) {
  const { openSongFix } = useStageFrame();
  // `A` (Ⓧ on the pad) is + Queue anywhere on the song browser, and `F` is
  // Fix (the chip under the Song's title, `SongInfo.tsx`), but not while
  // someone types in the search box.
  useStageKeys({
    a: () => {
      if (isTextField(document.activeElement)) return false;
      actions.queue(song);
      return true;
    },
    f: () => {
      if (isTextField(document.activeElement)) return false;
      openSongFix(song);
      return true;
    },
  });
  const { queuedAt, refusal } = actions;
  return (
    // Placed by Sing now; + Queue hangs on its right. ← and → still step
    // the carousel from either button.
    <div {...{ [CAROUSEL_ARROWS]: "" }} className={className}>
      <div
        className="relative duration-600 motion-safe:transition-transform"
        style={{
          transform: centrePair
            ? `translateX(-${String((QUEUE_WIDTH_PX + GAP_PX) / 2)}px)`
            : "none",
        }}
      >
        <Button
          fill="green"
          size="big"
          breathing
          isDisabled={song.preparing}
          onPress={() => {
            actions.singNow(song);
          }}
          className="px-[60px] text-[56px]"
        >
          <Icon name="play" className="size-12" />
          {t("stage.browser.singNow")}
        </Button>
        <span
          className="absolute top-1/2 left-full -translate-y-1/2"
          style={{ marginLeft: GAP_PX }}
        >
          <Button
            isDisabled={song.preparing}
            onPress={() => {
              actions.queue(song);
            }}
            className="px-6"
          >
            <span
              className="inline-flex items-center justify-center gap-3"
              style={{ width: QUEUE_WIDTH_PX - 48 }}
            >
              {queuedAt === null ? (
                <>
                  <Icon name="plus" className="size-8" />
                  <span aria-hidden="true">{t("stage.browser.queue")}</span>
                  <span className="sr-only">{t("stage.browser.queueAdd")}</span>
                  <KeyHint keyName="A" />
                </>
              ) : (
                <span
                  role="status"
                  data-testid="song-queued"
                  className="inline-flex items-center gap-3 motion-safe:animate-pop-in"
                >
                  <Icon name="check" className="size-8 text-green" />
                  {t("stage.browser.queued", { number: queuedAt })}
                </span>
              )}
            </span>
          </Button>
        </span>
        {refusal && (
          // Above Sing now, over the Song's chips: the corners below hold
          // the Up next banner and the join card.
          <span className="absolute bottom-full left-1/2 mb-4 w-max max-w-[720px] -translate-x-1/2 motion-safe:animate-pop-in">
            <Chip tone="warn" className="whitespace-normal!">
              {userMessageText(refusal)}
            </Chip>
          </span>
        )}
      </div>
    </div>
  );
}
