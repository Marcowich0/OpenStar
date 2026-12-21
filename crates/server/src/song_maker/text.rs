//! The `song.txt` of a made Song: OpenStar's own headers over the Notes the
//! Song maker answered with, laid out in Lines anew.
//!
//! UltraSinger ends a Line wherever a silence is longer than the average
//! one, so a fast verse runs on for a whole screen and a slow one gets a
//! Line per word. Here a Line ends at the longest pause, or the end of a
//! sentence, whenever it would otherwise be too long to read or sing.
//! Whisper also writes some passages in capitals: those become small again.

use std::fmt::Write as _;

use openstar_protocol::UserMessage;
use openstar_protocol::song::{Note, NoteKind};

/// What the headers name.
pub(super) struct Headers<'a> {
    pub artist: &'a str,
    pub title: &'a str,
    /// The file the sound and the picture come from.
    pub media: &'a str,
    pub cover: Option<&'a str>,
}

/// A pause this long, in seconds, always ends a Line.
const LONG_PAUSE: f64 = 1.5;
/// A Line longer than this, in characters or seconds, is split.
const MAX_LINE_CHARS: usize = 40;
const MAX_LINE_SECONDS: f64 = 8.0;
/// This many words in capitals after each other are a passage Whisper
/// shouted, not a name or an abbreviation.
const SHOUTED_WORDS: usize = 3;
/// What the end of a sentence, of a clause, and a capital letter are worth
/// as a place to split, in seconds of pause.
const SENTENCE_WORTH: f64 = 0.8;
const CLAUSE_WORTH: f64 = 0.4;
const CAPITAL_WORTH: f64 = 0.2;
/// What a split at a Line's very edge costs against one in its middle.
const EDGE_COST: f64 = 0.6;

/// A word: its Notes, one per syllable or held pitch.
struct Word {
    notes: Vec<Note>,
}

impl Word {
    fn start(&self) -> i32 {
        self.notes[0].start
    }

    fn end(&self) -> i32 {
        self.notes.last().map_or(0, |note| note.start + note.length)
    }

    /// The word as read, without the `~` of a syllable held over Notes.
    fn text(&self) -> String {
        let text: String = self.notes.iter().map(|note| note.text.as_str()).collect();
        text.replace('~', "").trim().to_owned()
    }
}

/// The `song.txt`, from the text the Song maker wrote.
pub(super) fn song_txt(written: &str, headers: &Headers<'_>) -> Result<String, UserMessage> {
    let parsed = crate::txt::parse(written.as_bytes(), "").map_err(|rejection| {
        tracing::warn!(?rejection, "the Song maker wrote a text that is none");
        UserMessage::SongMakerFailed
    })?;
    let song = parsed.song;
    let beats_per_second = song.headers.beats_per_minute / 60.0;
    let notes = song.voices.into_iter().flat_map(|voice| voice.lines);
    let mut words = words(notes.flat_map(|line| line.notes));
    quieten(&mut words);
    if words.is_empty() {
        return Err(UserMessage::NoSingingFound);
    }

    let mut text = String::new();
    let mut header = |key: &str, value: &str| {
        let _ = writeln!(text, "#{key}:{value}");
    };
    header("ARTIST", headers.artist);
    header("TITLE", headers.title);
    if let Some(language) = &song.headers.language {
        header("LANGUAGE", language);
    }
    header("MP3", headers.media);
    header("VIDEO", headers.media);
    if let Some(cover) = headers.cover {
        header("COVER", cover);
    }
    header("CREATOR", "UltraSinger");
    header("COMMENT", "Made from a video by OpenStar with UltraSinger");
    // The file's own unit is a quarter of the beat rate.
    header("BPM", &format!("{}", song.headers.beats_per_minute / 4.0));
    let gap = (song.headers.gap_seconds * 1000.0).round();
    header("GAP", &format!("{gap}"));

    let mut previous_end = None;
    for line in lines(&words, beats_per_second) {
        if let Some(end) = previous_end {
            let _ = writeln!(text, "- {end}");
        }
        for (at, word) in line.iter().enumerate() {
            write_word(&mut text, word, at + 1 == line.len());
        }
        previous_end = line.last().map(Word::end);
    }
    text.push_str("E\n");
    Ok(text)
}

/// The Notes as words, none overlapping the one before it. A word ends at a
/// Note whose text ends with a space, and a `~` never starts one.
fn words(notes: impl Iterator<Item = Note>) -> Vec<Word> {
    let mut words: Vec<Word> = Vec::new();
    let mut sung_until = i32::MIN;
    let mut ended = true;
    for mut note in notes {
        let end = note.start.saturating_add(note.length);
        note.start = note.start.max(sung_until);
        note.length = end.saturating_sub(note.start);
        if note.length < 1 || note.text.trim().is_empty() {
            ended |= note.text.ends_with(' ');
            continue;
        }
        sung_until = end;
        let starts = (ended || note.text.starts_with(' ')) && !note.text.starts_with('~');
        ended = note.text.ends_with(' ');
        match words.last_mut() {
            Some(word) if !starts => word.notes.push(note),
            _ => words.push(Word { notes: vec![note] }),
        }
    }
    words
}

/// Writes passages in capitals in small letters, but for the English "I".
fn quieten(words: &mut [Word]) {
    let shouted = |word: &Word| {
        let text = word.text();
        text.chars().any(char::is_uppercase) && !text.chars().any(char::is_lowercase)
    };
    for passage in words.chunk_by_mut(|a, b| shouted(a) == shouted(b)) {
        if passage.len() < SHOUTED_WORDS || !shouted(&passage[0]) {
            continue;
        }
        for word in passage {
            if !is_english_i(&word.text()) {
                for note in &mut word.notes {
                    note.text = note.text.to_lowercase();
                }
            }
        }
    }
}

fn is_english_i(word: &str) -> bool {
    word == "I" || word.starts_with("I'") || word.starts_with("I’")
}

fn write_word(text: &mut String, word: &Word, last_in_line: bool) {
    for (at, note) in word.notes.iter().enumerate() {
        let kind = match note.kind {
            NoteKind::Normal => ':',
            NoteKind::Golden => '*',
            NoteKind::Rap => 'R',
            NoteKind::GoldenRap => 'G',
            NoteKind::Freestyle => 'F',
        };
        let space = if at + 1 == word.notes.len() && !last_in_line {
            " "
        } else {
            ""
        };
        let _ = writeln!(
            text,
            "{kind} {} {} {} {}{space}",
            note.start,
            note.length,
            note.pitch,
            note.text.trim()
        );
    }
}

/// `words` in Lines that can be read and sung.
fn lines(words: &[Word], beats_per_second: f64) -> Vec<&[Word]> {
    let mut lines = Vec::new();
    let mut from = 0;
    for at in 1..=words.len() {
        let ends = at == words.len()
            || seconds(words[at - 1].end(), words[at].start(), beats_per_second) >= LONG_PAUSE;
        if ends {
            split(&words[from..at], beats_per_second, &mut lines);
            from = at;
        }
    }
    lines
}

fn seconds(from: i32, to: i32, beats_per_second: f64) -> f64 {
    f64::from(to - from) / beats_per_second
}

/// Adds `words` to `lines` as one Line, or splits them at the best place
/// while they are too long for one.
fn split<'a>(words: &'a [Word], beats_per_second: f64, lines: &mut Vec<&'a [Word]>) {
    let chars: Vec<usize> = words.iter().map(|w| w.text().chars().count() + 1).collect();
    let total: usize = chars.iter().sum();
    let lasts = seconds(
        words[0].start(),
        words[words.len() - 1].end(),
        beats_per_second,
    );
    if words.len() < 2 || (total <= MAX_LINE_CHARS + 1 && lasts <= MAX_LINE_SECONDS) {
        lines.push(words);
        return;
    }
    let mut best = (1, f64::MIN);
    let mut before = 0;
    for at in 1..words.len() {
        before += chars[at - 1];
        let pause = seconds(words[at - 1].end(), words[at].start(), beats_per_second);
        // 0 in the middle, 1 at either edge.
        #[expect(clippy::cast_precision_loss, reason = "a Line has few characters")]
        let off_middle = (2.0 * before as f64 / total as f64 - 1.0).abs();
        let worth =
            pause + punctuation(&words[at - 1].text(), &words[at].text()) - EDGE_COST * off_middle;
        if worth > best.1 {
            best = (at, worth);
        }
    }
    let (left, right) = words.split_at(best.0);
    split(left, beats_per_second, lines);
    split(right, beats_per_second, lines);
}

/// What the writing says about ending a Line between two words.
fn punctuation(before: &str, after: &str) -> f64 {
    let ending = match before.trim_end_matches(['"', '\'', '”', '’', ')']) {
        word if word.ends_with(['.', '!', '?', '…', '。', '！', '？']) => SENTENCE_WORTH,
        word if word.ends_with([',', ';', ':', '、', '，']) => CLAUSE_WORTH,
        _ => 0.0,
    };
    // An English "I" is a capital wherever it stands.
    let capital = !is_english_i(after) && after.chars().next().is_some_and(char::is_uppercase);
    ending + if capital { CAPITAL_WORTH } else { 0.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADERS: Headers<'static> = Headers {
        artist: "Some Artist",
        title: "Some Title",
        media: "video.mp4",
        cover: Some("cover.jpg"),
    };

    /// 300 in the file is 1200 beats per minute: 20 beats a second.
    fn written(body: &str) -> String {
        format!(
            "#ARTIST:Unknown\n#TITLE:song\n#LANGUAGE:English\n#MP3:song.flac\n#BPM:300\n#GAP:1234\n{body}E"
        )
    }

    fn made(body: &str) -> String {
        song_txt(&written(body), &HEADERS).unwrap()
    }

    /// The Lines as read.
    fn read(text: &str) -> Vec<String> {
        let parsed = crate::txt::parse(text.as_bytes(), "").unwrap();
        assert_eq!(parsed.warnings, []);
        let line = |line: &openstar_protocol::song::Line| {
            line.notes.iter().map(|n| n.text.as_str()).collect()
        };
        parsed.song.voices[0].lines.iter().map(line).collect()
    }

    /// `words` sung one after the other, half a second each.
    fn sung(words: &str) -> String {
        words
            .split(' ')
            .enumerate()
            .fold(String::new(), |mut body, (at, word)| {
                let _ = writeln!(body, ": {} 9 0 {word} ", at * 10);
                body
            })
    }

    #[test]
    fn the_headers_are_openstars_and_the_timing_is_the_song_makers() {
        let text = made(": 0 4 2 la \n: 5 3 -1 li\n: 8 2 0 ~ \n");
        assert_eq!(
            text,
            "#ARTIST:Some Artist\n#TITLE:Some Title\n#LANGUAGE:English\n#MP3:video.mp4\n\
             #VIDEO:video.mp4\n#COVER:cover.jpg\n#CREATOR:UltraSinger\n\
             #COMMENT:Made from a video by OpenStar with UltraSinger\n#BPM:300\n#GAP:1234\n\
             : 0 4 2 la \n: 5 3 -1 li\n: 8 2 0 ~\nE\n"
        );
    }

    #[test]
    fn a_long_pause_ends_a_line_and_the_song_makers_line_ends_do_not_count() {
        let text = made(": 0 4 0 la \n- 4\n: 5 4 0 li \n: 60 4 0 lo \n");
        assert_eq!(read(&text), ["la li", "lo"]);
        assert!(text.contains("\n- 9\n"), "{text}");
    }

    #[test]
    fn a_line_too_long_to_read_is_split_where_a_sentence_ends() {
        let body = sung("la la la la la la. Li li li li li li li li li li");
        assert_eq!(
            read(&made(&body)),
            ["la la la la la la.", "Li li li li li li li li li li"]
        );
    }

    #[test]
    fn no_line_is_longer_than_a_screen_shows_or_a_breath_lasts() {
        let body = sung(&["placeholder"; 60].join(" "));
        let lines = read(&made(&body));
        assert!(
            lines.iter().all(|l| l.chars().count() <= MAX_LINE_CHARS),
            "{lines:?}"
        );
        assert!(lines.iter().all(|l| l.contains(' ')), "{lines:?}");
    }

    #[test]
    fn a_shouted_passage_is_written_small_and_an_abbreviation_is_not() {
        let text = made(&sung("la LA LI la LA I LI la"));
        assert_eq!(read(&text), ["la LA LI la la I li la"]);
    }

    #[test]
    fn overlapping_and_empty_notes_are_put_right() {
        let text = made(": 0 6 0 la \n: 4 6 0 li \n: 5 2 0 lo \n: 12 2 0  \n: 20 2 0 lu \n");
        assert!(text.contains(": 6 4 0 li \n: 20 2 0 lu\n"), "{text}");
    }

    #[test]
    fn a_text_without_notes_is_refused() {
        assert_eq!(
            song_txt(&written(""), &HEADERS).unwrap_err(),
            UserMessage::SongMakerFailed
        );
    }
}
