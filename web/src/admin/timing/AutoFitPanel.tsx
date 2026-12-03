// The Timing editor's Auto-fit actions (v1 spec #57, "Auto-fit on the
// desktop"): Fit to the singing, the smaller offset only, the fit in plain
// words (`fit/describeFit.ts`, the same words a Phone shows) and the Lines
// still off, each with Go and Apply. A fit the search is not sure of is not
// applied: the panel says so, names the guess and offers "Try it anyway".

import { Button as AriaButton } from "react-aria-components";

import {
  describeLineSuggestion,
  fitText,
  lineSuggestionText,
  unsureText,
  type FitDescription,
} from "../../fit/describeFit";
import type { LineSuggestion } from "../../fit/fit";
import type { ParsedSong } from "../../generated/ParsedSong";
import { t } from "../../i18n/t";
import type { FittedAutoFit } from "../../timing/fitEdits";

/** What the last fit found: its words and the Lines still off. */
export type FitOutcome =
  | {
      readonly kind: "described";
      readonly description: FitDescription;
      readonly suggestions: readonly LineSuggestion[];
    }
  | {
      /** The fit was not sure: nothing was applied; `guess` is what it would do. */
      readonly kind: "unsure";
      readonly guess: FittedAutoFit;
      /** Whether the fit set the tempo too (not offset only). */
      readonly tempo: boolean;
      /** The Lines still off on the timing as it is. */
      readonly suggestions: readonly LineSuggestion[];
    };

const BIG_BUTTON =
  "rounded-full bg-green px-5 py-2 text-xl font-bold text-on-bright shadow-ledge-sm outline-none focus-visible:outline-6 focus-visible:outline-yellow disabled:opacity-40";
const SMALL_BUTTON =
  "rounded-full bg-surface px-3.5 py-1.5 text-base font-semibold text-ink shadow-ledge-sm outline-none focus-visible:outline-6 focus-visible:outline-yellow disabled:opacity-40";

export function AutoFitPanel({
  ready,
  playing = false,
  outcome,
  song,
  onFit,
  onTryGuess,
  onGo,
  onApply,
}: {
  /** Whether the Pitch track is ready: until then both actions are disabled. */
  ready: boolean;
  /** The Song plays on the Stage now: both actions are disabled (#225). */
  playing?: boolean;
  outcome: FitOutcome | null;
  /** The Song as edited, for the Lines' lyrics. */
  song: Pick<ParsedSong, "voices">;
  onFit: (options: { tempo: boolean }) => void;
  /** Applies the guess of a fit that was not sure (`tempo` as that fit ran). */
  onTryGuess: (tempo: boolean) => void;
  onGo: (suggestion: LineSuggestion) => void;
  onApply: (suggestion: LineSuggestion) => void;
}) {
  return (
    <section aria-label={t("timing.fit.title")} className="flex flex-col gap-3">
      <span className="text-lg font-semibold">{t("timing.fit.title")}</span>
      <div className="flex flex-wrap items-center gap-2">
        <AriaButton
          className={BIG_BUTTON}
          isDisabled={!ready || playing}
          onPress={() => {
            onFit({ tempo: true });
          }}
        >
          {t("timing.fit.run")}
        </AriaButton>
        <AriaButton
          className={SMALL_BUTTON}
          isDisabled={!ready || playing}
          onPress={() => {
            onFit({ tempo: false });
          }}
        >
          {t("timing.fit.offsetOnly")}
        </AriaButton>
      </div>
      {playing ? (
        <p className="text-sm text-ink-2">{t("song.playingNow.reason")}</p>
      ) : ready ? null : (
        <p className="text-sm text-ink-2">{t("timing.fit.pending")}</p>
      )}
      {outcome ? (
        <>
          {outcome.kind === "unsure" ? (
            <UnsureWords
              guess={outcome.guess}
              disabled={playing}
              onTry={() => {
                onTryGuess(outcome.tempo);
              }}
            />
          ) : (
            <FitWords description={outcome.description} />
          )}
          <LinesStillOff
            suggestions={outcome.suggestions}
            song={song}
            onGo={onGo}
            onApply={onApply}
          />
        </>
      ) : null}
    </section>
  );
}

function FitWords({ description }: { description: FitDescription }) {
  const [first, second] = fitText(description);
  return (
    <div role="status" className="flex flex-col gap-1">
      <p className="font-semibold">{first}</p>
      {second === undefined ? null : (
        <p>
          {second} {t("timing.fit.check")}
        </p>
      )}
    </div>
  );
}

function UnsureWords({
  guess,
  disabled,
  onTry,
}: {
  guess: FittedAutoFit;
  disabled: boolean;
  onTry: () => void;
}) {
  const [unsure, guessed] = unsureText(guess.description);
  return (
    <div role="status" className="flex flex-col gap-2">
      <p className="font-semibold">{unsure}</p>
      <p>
        {guessed} {t("timing.fit.unsureCheck")}
      </p>
      <div>
        <AriaButton
          className={SMALL_BUTTON}
          isDisabled={disabled}
          onPress={onTry}
        >
          {t("timing.fit.tryGuess")}
        </AriaButton>
      </div>
    </div>
  );
}

function LinesStillOff({
  suggestions,
  song,
  onGo,
  onApply,
}: {
  suggestions: readonly LineSuggestion[];
  song: Pick<ParsedSong, "voices">;
  onGo: (suggestion: LineSuggestion) => void;
  onApply: (suggestion: LineSuggestion) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-lg font-semibold">
        {t("timing.fit.linesStillOff")}
      </span>
      {suggestions.length === 0 ? (
        <p className="text-ink-2">{t("timing.fit.noLineStandsOut")}</p>
      ) : (
        <ul
          aria-label={t("timing.fit.linesStillOff")}
          className="flex max-h-56 flex-col gap-2 overflow-y-auto"
        >
          {suggestions.map((s) => (
            <li
              key={`${String(s.voice)}:${String(s.line)}`}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="min-w-0 grow tabular-nums">
                {lineSuggestionText(describeLineSuggestion(s, song))}
              </span>
              <AriaButton
                className={SMALL_BUTTON}
                onPress={() => {
                  onGo(s);
                }}
              >
                {t("timing.fit.go")}
              </AriaButton>
              <AriaButton
                className={SMALL_BUTTON}
                onPress={() => {
                  onApply(s);
                }}
              >
                {t("timing.fit.apply")}
              </AriaButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
