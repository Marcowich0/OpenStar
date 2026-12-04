// The video picker (v1 spec #47, #194): a sheet listing the videos a Song
// can take its audio and video from, in the server's order, the media the
// text was timed to first. For a USDB song before its Download
// (`GET /api/usdb/songs/{id}/videos`): the text's `#VIDEO` tags (its `a=`
// audio with its `v=` video as the picture, then the `v=` video alone),
// then comment links and yt-dlp search hits. For a Song
// already in the Library (`GET /api/songs/{id}/videos`): the same for a
// USDB Song, else search hits; the video it has now is marked. Each shows
// its thumbnail, title and duration next to the Song's length; a search
// hit's details come with the list, the others are read one by one (the
// server runs those lookups one at a time). A link can also be pasted.
//
// A Download preselects the first candidate; a Video change preselects
// nothing but the video the Song has now, which cannot be picked again.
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
import {
  songVideoCandidatesQuery,
  videoCandidatesQuery,
  videoDetailsQuery,
} from "../api/queries";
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
export type PickerSong =
  | { usdbId: number; title: string; artist: string }
  | { songId: number; title: string; artist: string };

export interface VideoPickerProps {
  song: PickerSong;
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
  isOpen,
  onOpenChange,
  onPick,
  isPickDisabled = false,
  pickLabel,
  pickFailedText,
}: VideoPickerProps) {
  return (
    <Sheet
      label={t("admin.downloads.picker", { title: song.title })}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    >
      {isOpen ? (
        <PickerBody
          song={song}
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

/** The candidates for `song`, from the one endpoint that lists them. */
function useCandidates(song: PickerSong) {
  const usdbId = "usdbId" in song ? song.usdbId : null;
  const songId = "songId" in song ? song.songId : null;
  const usdb = useQuery({
    ...videoCandidatesQuery(usdbId ?? 0),
    enabled: usdbId !== null,
  });
  const library = useQuery({
    ...songVideoCandidatesQuery(songId ?? 0),
    enabled: songId !== null,
  });
  const found = usdbId !== null ? usdb : library;
  const current =
    library.data !== undefined &&
    songId !== null &&
    library.data.current !== null
      ? pickKey(library.data.current, library.data.currentPicture)
      : null;
  return { found, current };
}

function PickerBody({
  song,
  onPick,
  pickLabel,
  pickFailedText,
}: {
  song: PickerSong;
  onPick: ((pick: VideoPick) => Promise<void>) | undefined;
  pickLabel: string;
  pickFailedText: string;
}) {
  const { found, current } = useCandidates(song);
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // `null` until the admin picks one: a Download preselects the first
  // candidate, a Video change the video the Song has now.
  const [picked, setPicked] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const candidates = found.data?.candidates ?? [];
  const changing = "songId" in song;
  const keyOf = (c: VideoCandidate) => pickKey(c.url, c.picture?.url);
  const first = candidates[0];
  const preselected = changing ? current : first ? keyOf(first) : null;
  const listed = picked ?? preselected;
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
