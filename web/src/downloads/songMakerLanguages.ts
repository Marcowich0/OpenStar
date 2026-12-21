// The languages the Song maker can put lyrics in time for: those WhisperX,
// at the version UltraSinger pins, has an alignment model for
// (`whisperx/alignment.py`). Any other fails with `songMakerUnknownLanguage`.

const CODES =
  "ar ca cs da de el en es eu fa fi fr gl he hi hr hu id it ja ka ko lv ml nl nn no pl pt ro ru sk sl sv te tl tr uk ur vi zh";

const NAMES = new Intl.DisplayNames(["en"], { type: "language" });

export interface MadeSongLanguage {
  code: string;
  name: string;
}

/** By name. */
export const MADE_SONG_LANGUAGES: readonly MadeSongLanguage[] = CODES.split(" ")
  .map((code) => ({ code, name: NAMES.of(code) ?? code }))
  .sort((a, b) => a.name.localeCompare(b.name, "en"));
