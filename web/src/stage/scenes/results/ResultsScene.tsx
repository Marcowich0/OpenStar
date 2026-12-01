// The results scene (v1 spec #55, "Results screen and Rank titles"): the end
// of a Song as a podium. One rising bar per Player in their Party colour,
// ranked by total, with the total, the Rank title and the avatar above it and
// where the points came from under it; a sticker for a new High score, a
// hatched bar and an "unfinished" stamp for a Player who did not finish; and
// "Next: <Song>" (or Done) leading on, with Fix the timing beside it (the
// sung Song's Timing editor, `adminEntry.ts`), and the Join chip in the bottom-left
// corner (#250). While a next Song waits, ◀ Song browser (or Esc) closes the
// results for the song browser instead of its Line-up, which waits behind
// the Up next banner; with an empty Queue, Done and Esc both go there. It
// sounds the bars rising (`resultsRise`), their landing (`fanfare`) and the
// first sticker (`highScore`), #262.

import { useQuery } from "@tanstack/react-query";

import { useOpenAdmin } from "../../../adminEntry";
import { useEffect, useState } from "react";

import { songsQuery } from "../../../api/queries";
import type { SongResults } from "../../../generated/SongResults";
import type { SongSummary } from "../../../generated/SongSummary";
import { rankTitle } from "../../../i18n/rankTitles";
import { difficultyName } from "../../../i18n/seatNames";
import { t } from "../../../i18n/t";
import type { LiveState } from "../../../live/liveState";
import { useLive } from "../../../live/useLive";
import { tokenVar } from "../../../theme/tokens";
import { Avatar } from "../../../ui/Avatar";
import { Button } from "../../../ui/Button";
import { Icon } from "../../../ui/Icon";
import { Score } from "../../../ui/Score";
import { useStageFrame, useStageKeys } from "../../frame/stageFrameContext";
import { KeyHint } from "../../input/KeyHint";
import { StageJoinChip } from "../../joinCard/StageJoinCard";
import { useStageSounds } from "../../sound/StageSounds";
import { resultsView, type BarView } from "./resultsView";
import "./results.css";

const selectParty = (live: LiveState) => live.stage?.party ?? null;

export function ResultsScene() {
  const { store, browseAfterResults } = useStageFrame();
  const party = useLive(selectParty, store);
  const songs = useQuery(songsQuery()).data?.songs;
  const [closing, setClosing] = useState(false);
  const openAdmin = useOpenAdmin();
  // Closes the results once: on to the next Line-up, or the song browser.
  const close = (toSongBrowser: boolean) => {
    if (closing) return;
    setClosing(true);
    if (toSongBrowser) browseAfterResults();
    store.send({ type: "closeResults" });
  };
  useStageKeys({
    Escape: () => {
      close(true);
      return true;
    },
  });
  const results = party?.results;
  if (!party || !results) return null;
  const songOf = (id: number | undefined): SongSummary | undefined =>
    songs?.find((s) => s.id === id);
  // The sung Request has left the Queue: its first Request is the next one.
  const next = party.queue[0];
  return (
    <>
      <ResultsBody
        results={results}
        song={songOf(results.songId) ?? null}
        next={next ? (songOf(next.songId)?.title ?? "") : null}
        onNext={() => {
          close(false);
        }}
        onSongBrowser={() => {
          close(true);
        }}
        onFixTiming={() => {
          openAdmin({
            kind: "timing",
            song: {
              id: results.songId,
              title: songOf(results.songId)?.title ?? "",
            },
          });
        }}
      />
      <StageJoinChip />
    </>
  );
}

export interface ResultsBodyProps {
  results: SongResults;
  /** The sung Song, while the Library knows it. */
  song: Pick<SongSummary, "title" | "artist"> | null;
  /** The next Request's Song title, or `null` with an empty Queue (Done). */
  next: string | null;
  onNext: () => void;
  /**
   * Closes the results for the song browser; shown only beside a next Song
   * (Done already goes there).
   */
  onSongBrowser?: () => void;
  /** Opens the sung Song's Timing editor; no button without it. */
  onFixTiming?: () => void;
}

/** The results screen in the 1920 × 1080 reference frame. */
export function ResultsBody({
  results,
  song,
  next,
  onNext,
  onSongBrowser,
  onFixTiming,
}: ResultsBodyProps) {
  const view = resultsView(results.players);
  const duet = results.players.some((p) => p.voice !== null);
  useResultsSounds(view.landMs, view.highScoreMs);
  return (
    <section className="relative h-full">
      {/* The head ends above the toast band (150 px from the top), so a toast
          shows between the head and the bars instead of over the artist. */}
      <header className="absolute inset-x-0 top-[30px] text-center">
        <h1 className="text-[72px] leading-none font-bold">
          {song?.title ?? ""}
        </h1>
        <p
          className={`mt-2 text-[30px] ${view.endedEarly ? "font-semibold text-warn-fg" : "text-ink-2"}`}
        >
          {view.endedEarly ? t("stage.results.endedEarly") : song?.artist}
        </p>
      </header>

      <Legend />

      <ol
        data-testid="results-players"
        aria-label={t("stage.results.players")}
        className="absolute inset-x-[120px] top-[230px] bottom-[220px] flex items-end justify-center gap-[50px]"
      >
        {view.bars.map((bar) => (
          <Bar key={bar.player.memberId} bar={bar} duet={duet} />
        ))}
      </ol>

      <div className="absolute right-[60px] bottom-[60px] flex items-center gap-6">
        {onSongBrowser && next !== null && (
          <Button onPress={onSongBrowser}>
            {t("stage.browse.songs")}
            <KeyHint keyName="Esc" />
          </Button>
        )}
        {onFixTiming && (
          <Button onPress={onFixTiming}>
            <Icon name="timing" />
            {t("stage.results.fixTiming")}
          </Button>
        )}
        <div data-stage-default>
          <Button fill="green" onPress={onNext}>
            {/* A long title stays clear of the Join chip, beside
                ◀ Song browser and Fix the timing too. */}
            <span className="max-w-[560px] truncate">
              {next === null
                ? t("stage.results.done")
                : t("stage.results.next", { song: next })}
            </span>
          </Button>
        </div>
      </div>
    </section>
  );
}

/** The bars rise now, land at `landMs` and the first sticker pops at `highScoreMs`. */
function useResultsSounds(landMs: number | null, highScoreMs: number | null) {
  const sounds = useStageSounds();
  useEffect(() => {
    if (landMs === null) return;
    // Every sound on a timer, the rise too, so a cleanup (StrictMode's
    // first mount) cancels them all and none plays twice.
    const timers = [
      setTimeout(() => {
        sounds.resultsRise();
      }, 0),
      setTimeout(() => {
        sounds.fanfare();
      }, landMs),
    ];
    if (highScoreMs !== null) {
      timers.push(
        setTimeout(() => {
          sounds.highScore();
        }, highScoreMs),
      );
    }
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [sounds, landMs, highScoreMs]);
}

function Legend() {
  const swatch = "inline-block h-5 w-[26px] rounded-[6px] mr-2.5 align-[-3px]";
  return (
    <ul
      aria-label={t("stage.results.legend")}
      className="absolute top-[60px] left-[60px] flex flex-col gap-2 text-xl font-semibold text-ink-2"
    >
      <li>
        <span aria-hidden="true" className={`${swatch} bg-slate`} />
        {t("stage.results.notes")}
      </li>
      <li>
        <span aria-hidden="true" className={`${swatch} bg-yellow`} />
        {t("stage.results.golden")}
      </li>
      <li>
        <span aria-hidden="true" className={`${swatch} bg-slate`}>
          <span className="block size-full rounded-[6px] bg-white/45" />
        </span>
        {t("stage.results.lineBonus")}
      </li>
    </ul>
  );
}

// "Bo · Hard · Guest": each part after the first gets its dot from CSS.
const DETAIL =
  "whitespace-nowrap before:mx-2 before:content-['·'] first:before:content-none";

function Bar({ bar, duet }: { bar: BarView; duet: boolean }) {
  const { player, parts } = bar;
  const colour = tokenVar(player.colour);
  return (
    <li className="relative flex h-full w-[250px] flex-col items-center justify-end">
      <Score
        value={player.total}
        className="mb-1.5 text-[64px] leading-none font-bold"
      />
      <span className="mb-3 rounded-full bg-ink-fill px-[18px] py-1.5 text-2xl font-bold whitespace-nowrap text-white">
        {rankTitle(player.rankTitleBand)}
      </span>
      <Avatar
        name={player.name}
        avatar={player.avatar}
        colour={player.colour}
        size={120}
        className="relative z-[2] -mb-[30px]"
      />

      {/* The bar takes up to 62 % of the column; the rest holds the total,
          the Rank title and the avatar. It never gets lower than the avatar's
          overlap and the place number need. */}
      <div
        className="relative min-h-[130px] w-full"
        style={{ height: `${String(bar.height * 62)}%` }}
      >
        <div
          className="results-bar absolute inset-0 flex flex-col-reverse overflow-hidden rounded-[40px_40px_18px_18px] border-6 border-white shadow-ledge-lg"
          style={{
            backgroundColor: colour,
            animationDelay: `${String(bar.growDelayMs)}ms`,
          }}
        >
          <i className="block" style={{ flexGrow: parts.notes }} />
          <i className="block bg-yellow" style={{ flexGrow: parts.golden }} />
          <i
            className="block bg-white/45"
            style={{ flexGrow: parts.lineBonus }}
          />
          {bar.hatched && <i className="results-hatch absolute inset-0" />}
          <span className="results-place absolute inset-x-0 bottom-5 text-center text-[72px] leading-none font-bold">
            <span className="sr-only">
              {t("stage.results.place", { place: player.place })}
            </span>
            <span aria-hidden="true">{player.place}</span>
          </span>
        </div>

        {bar.hatched && (
          <span className="absolute bottom-[max(40%,100px)] left-1/2 z-[3] -translate-x-1/2 -rotate-12 rounded-[14px] border-4 border-warn-fg bg-surface px-3.5 py-1.5 text-2xl font-bold whitespace-nowrap text-warn-fg">
            {t("stage.results.unfinished")}
          </span>
        )}
        {bar.sticker && (
          <span
            className="results-sticker absolute -top-[70px] -right-[60px] z-[3] flex size-[120px] rotate-12 animate-pop-in items-center justify-center rounded-full bg-yellow p-3 text-center text-on-bright text-xl leading-[1.05] font-bold shadow-ledge-yellow"
            style={{ animationDelay: `${String(bar.stickerDelayMs)}ms` }}
          >
            {t("stage.results.newHighScore")}
          </span>
        )}

        <div className="absolute -inset-x-5 top-[calc(100%+24px)] text-center text-[22px] leading-[1.3] font-medium text-ink-2">
          <p>
            <b className={`font-bold text-ink ${DETAIL}`}>{player.name}</b>
            {duet && player.voice !== null && (
              <span className={DETAIL}>
                {t("stage.results.voice", { voice: player.voice + 1 })}
              </span>
            )}
            <span className={DETAIL}>{difficultyName(player.difficulty)}</span>
            {player.player.kind === "guest" && (
              <span className={DETAIL}>{t("stage.results.guest")}</span>
            )}
          </p>
          <p className="tabular-nums">
            {t("stage.results.parts", {
              notes: String(player.notes),
              golden: String(player.golden),
              lineBonus: String(player.lineBonus),
            })}
          </p>
          {player.micLost && (
            <p className="font-semibold text-warn-fg">
              {t("stage.results.micLost")}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}
