// The video picker (v1 spec #47, #194): a sheet listing the videos a Song in
// the Library can take instead (`GET /api/songs/{id}/videos`), in the
// server's order, the media the text was timed to first: for a USDB Song,
// the text's `#VIDEO` tags (its `a=` audio with its `v=` video as the
// picture, then the `v=` video alone), then comment links and yt-dlp search
// hits; for any other Song, search hits. Each shows its thumbnail, title
// and duration next to the Song's length; a search hit's details come with
// the list, the others are read one by one (the server runs those lookups
// one at a time). A link can also be pasted. The video the Song has now is
// marked, preselected, and cannot be picked again.
//
// Two modes. `media` (Video): the pick replaces the Song's audio and video.
// `picture` (Picture): the Song keeps its audio and only its picture
// changes, so every candidate is offered as the video it shows (the `a=`
// tag's picture as the `v=` video), and the server lines it up with the
// audio by its sound.
//
// Opening the picker is free; the button sends the pick through `onPick`
// (guarded), and shows why it was refused. On a read-only Library it is
// disabled, with the notice.

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Input,
  Label,
  RadioButton,
  RadioField,
  RadioGroup,
  TextField,
} from "react-aria-components";

import { ApiFailure } from "../api/api";
import { songVideoCandidatesQuery, videoDetailsQuery } from "../api/queries";
import { LibraryReadOnlyNotice } from "../guarded/LibraryReadOnlyNotice";
import type { VideoCandidate } from "../generated/VideoCandidate";
import type { VideoPicture } from "../generated/VideoPicture";
import type { VideoSource } from "../generated/VideoSource";
import { userMessageText } from "../i18n/serverText";
import { type MessageKey, t } from "../i18n/t";
import { songLength } from "../phone/songs/SongTags";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";

/** What the picker sends: where the audio (and video) comes from, and the
 * picture that plays beside it instead, when there is one. */
export interface VideoPick {
  url: string;
  picture: VideoPicture | null;
}

/** Whose videos the picker lists. */
export interface PickerSong {
  songId: number;
  title: string;
  artist: string;
}

/** What the pick replaces: the audio and video, or the picture alone. */
export type PickerMode = "media" | "picture";

export interface VideoPickerProps {
  song: PickerSong;
  mode?: PickerMode;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** Sends the chosen video; until it is given, the button is disabled. A
   * rejection is shown as the refusal. */
  onPick?: (pick: VideoPick) => Promise<void>;
  /** The pick cannot be sent (the Library is read-only). */
  isPickDisabled?: boolean;
  /** The button's text. */
  pickLabel: string;
  /** What a failure that is not a refusal says. */
  pickFailedText: string;
}

const SOURCE_TEXT: Record<VideoSource, MessageKey> = {
  audioTag: "admin.downloads.picker.source.audioTag",
  videoTag: "admin.downloads.picker.source.videoTag",
  comment: "admin.downloads.picker.source.comment",
  search: "admin.downloads.picker.source.search",
};

export function VideoPicker({
  song,
  mode = "media",
  isOpen,
  onOpenChange,
  onPick,
  isPickDisabled = false,
  pickLabel,
  pickFailedText,
}: VideoPickerProps) {
  return (
    <Sheet
      label={t(
        mode === "picture"
          ? "admin.songs.picture.picker"
          : "admin.downloads.picker",
        { title: song.title },
      )}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    >
      {isOpen ? (
        <PickerBody
          song={song}
          mode={mode}
          onPick={isPickDisabled ? undefined : onPick}
          pickLabel={pickLabel}
          pickFailedText={pickFailedText}
        />
      ) : null}
    </Sheet>
  );
}

/** Whether `url` is a link the server takes: `http://` or `https://`. */
export function isWebLink(url: string): boolean {
  return /^https?:\/\/\S+$/i.test(url);
}

/** One radio value per pick: the audio's link and the picture's (links
 * never hold a space). */
function pickKey(url: string, picture: string | null | undefined): string {
  return picture ? `${url} ${picture}` : url;
}

/** The candidates as the picture mode offers them: each one's picture (the
 * `a=` tag's is its `v=` video), once. */
function asPictures(candidates: readonly VideoCandidate[]): VideoCandidate[] {
  const out: VideoCandidate[] = [];
  for (const c of candidates) {
    const shown: VideoCandidate = c.picture
      ? { url: c.picture.url, source: "videoTag", details: null, picture: null }
      : c;
    if (!out.some((o) => o.url === shown.url)) out.push(shown);
  }
  return out;
}

/** The Song's candidates for `mode`, and the key of the one it has now. */
function useCandidates(song: PickerSong, mode: PickerMode) {
  const found = useQuery(songVideoCandidatesQuery(song.songId));
  const data = found.data;
  const candidates = data
    ? mode === "picture"
      ? asPictures(data.candidates)
      : data.candidates
    : [];
  const current =
    data === undefined
      ? null
      : mode === "picture"
        ? (data.currentPicture ?? data.current)
        : data.current === null
          ? null
          : pickKey(data.current, data.currentPicture);
  return { found, candidates, current };
}

function PickerBody({
  song,
  mode,
  onPick,
  pickLabel,
  pickFailedText,
}: {
  song: PickerSong;
  mode: PickerMode;
  onPick: ((pick: VideoPick) => Promise<void>) | undefined;
  pickLabel: string;
  pickFailedText: string;
}) {
  const { found, candidates, current } = useCandidates(song, mode);
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // `null` until the admin picks one: the video the Song has now is
  // preselected.
  const [picked, setPicked] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const keyOf = (c: VideoCandidate) => pickKey(c.url, c.picture?.url);
  const listed = picked ?? current;
  const link = pasted.trim();
  const listedPick = candidates.find((c) => keyOf(c) === listed);
  const chosen: VideoPick | null =
    link !== ""
      ? isWebLink(link)
        ? { url: link, picture: null }
        : null
      : listedPick
        ? { url: listedPick.url, picture: listedPick.picture }
        : null;
  const canPick =
    chosen !== null && pickKey(chosen.url, chosen.picture?.url) !== current;

  return (
    <div className="flex flex-col gap-3">
      <header className="flex min-w-0 flex-col">
        <h2 className="truncate text-2xl font-semibold">{song.title}</h2>
        <span className="truncate text-ink-2">{song.artist}</span>
        {mode === "picture" ? (
          <span className="text-sm text-ink-2">
            {t("admin.songs.picture.explain")}
          </span>
        ) : null}
        {found.data ? (
          <span className="text-base font-semibold">
            {found.data.songLengthSeconds === null
              ? t("admin.downloads.picker.songLengthUnknown")
              : t("admin.downloads.picker.songLength", {
                  length: songLength(found.data.songLengthSeconds),
                })}
          </span>
        ) : null}
      </header>
      {found.isError ? (
        <p role="alert" className="rounded-card-sm bg-surface p-3">
          {failureText(found.error)}
        </p>
      ) : !found.data ? (
        <p role="status" className="py-4 text-center">
          {t("admin.downloads.picker.loading")}
        </p>
      ) : (
        <>
          {found.data.searchFailure ? (
            <p role="status" className="rounded-card-sm bg-surface p-3">
              {t("admin.downloads.picker.searchFailed")}
            </p>
          ) : null}
          {candidates.length === 0 ? (
            <p className="py-4 text-center">
              {t("admin.downloads.picker.none")}
            </p>
          ) : (
            <RadioGroup
              value={link === "" ? listed : null}
              onChange={(key) => {
                setPicked(key);
                setPasted("");
              }}
              className="flex flex-col gap-2"
            >
              <Label className="sr-only">
                {t("admin.downloads.picker.candidates")}
              </Label>
              {candidates.map((candidate) => (
                <CandidateOption
                  key={keyOf(candidate)}
                  value={keyOf(candidate)}
                  candidate={candidate}
                  isCurrent={keyOf(candidate) === current}
                />
              ))}
            </RadioGroup>
          )}
        </>
      )}
      <TextField
        value={pasted}
        onChange={setPasted}
        isInvalid={link !== "" && !isWebLink(link)}
        className="flex flex-col gap-1"
      >
        <Label className="text-sm font-semibold text-ink-2">
          {t("admin.downloads.picker.paste")}
        </Label>
        <Input
          inputMode="url"
          autoComplete="off"
          className="h-12 rounded-full bg-surface px-4 text-lg text-ink ring-2 ring-ledge outline-none placeholder:text-mute focus-visible:ring-yellow data-invalid:ring-red"
        />
      </TextField>
      <LibraryReadOnlyNotice />
      {refusal !== null ? (
        <p role="alert" className="rounded-card-sm bg-surface p-3">
          {refusal}
        </p>
      ) : null}
      <Button
        fill="green"
        isDisabled={!canPick || onPick === undefined || starting}
        onPress={() => {
          if (!canPick || onPick === undefined) return;
          setStarting(true);
          setRefusal(null);
          onPick(chosen).then(
            () => {
              setStarting(false);
            },
            (error: unknown) => {
              setStarting(false);
              setRefusal(refusalText(error, pickFailedText));
            },
          );
        }}
        className="w-full"
      >
        {pickLabel}
      </Button>
    </div>
  );
}

function CandidateOption({
  value,
  candidate,
  isCurrent,
}: {
  value: string;
  candidate: VideoCandidate;
  isCurrent: boolean;
}) {
  const lookup = useQuery({
    ...videoDetailsQuery(candidate.url),
    enabled: candidate.details === null,
  });
  const details = candidate.details ?? lookup.data ?? null;
  const unavailable = candidate.details === null && lookup.isError;
  // With a picture, the row shows the picture's video; the length is the
  // audio's, which the Notes are timed to.
  const pictureLookup = useQuery({
    ...videoDetailsQuery(candidate.picture?.url ?? ""),
    enabled: candidate.picture !== null,
  });
  const shown = candidate.picture ? (pictureLookup.data ?? null) : details;
  const shownUnavailable = candidate.picture
    ? pictureLookup.isError
    : unavailable;
  const source: MessageKey = candidate.picture
    ? "admin.downloads.picker.source.audioTagWithPicture"
    : SOURCE_TEXT[candidate.source];

  return (
    <RadioField value={value}>
      <RadioButton
        className={[
          "flex min-w-0 cursor-pointer items-center gap-3 rounded-card-sm p-2 outline-none",
          "data-focus-visible:outline-6 data-focus-visible:outline-yellow",
          "data-selected:bg-surface data-selected:shadow-ledge-sm",
        ].join(" ")}
      >
        <span className="aspect-video w-24 shrink-0 overflow-hidden rounded-card-sm bg-ledge">
          {shown?.thumbnail ? (
            <img
              src={shown.thumbnail}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              className="size-full object-cover"
            />
          ) : null}
        </span>
        <span className="flex min-w-0 grow flex-col">
          <span className="truncate text-lg leading-tight font-semibold">
            {shown?.title ||
              (shownUnavailable
                ? t("admin.downloads.picker.unavailable")
                : t("admin.downloads.picker.reading"))}
          </span>
          {candidate.picture ? (
            <span className="truncate text-sm text-ink-2">
              {t("admin.downloads.picker.soundFrom", {
                title: details?.title || candidate.url,
              })}
            </span>
          ) : (
            <span className="truncate text-sm text-ink-2">{candidate.url}</span>
          )}
          <span className="flex flex-wrap gap-x-3 text-sm text-ink-2">
            <span>{t(source)}</span>
            {details ? (
              <span className="font-semibold text-ink">
                {details.durationSeconds === null
                  ? t("admin.downloads.picker.durationUnknown")
                  : songLength(details.durationSeconds)}
              </span>
            ) : null}
            {isCurrent ? (
              <span className="rounded-full bg-green px-2 font-semibold text-white">
                {t("admin.songs.video.current")}
              </span>
            ) : null}
          </span>
        </span>
      </RadioButton>
    </RadioField>
  );
}

function refusalText(error: unknown, otherwise: string): string {
  return error instanceof ApiFailure && error.failure.kind === "refused"
    ? userMessageText(error.failure.error)
    : otherwise;
}

function failureText(error: Error): string {
  return error instanceof ApiFailure && error.failure.kind === "refused"
    ? userMessageText(error.failure.error)
    : t("admin.downloads.picker.failed");
}
