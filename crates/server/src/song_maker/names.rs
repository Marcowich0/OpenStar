//! The artist and title a video's title and channel suggest. A guess to
//! start from: the person sees both and corrects them before the Song is
//! made.

/// What brackets in a video's title hold when they are about the video, not
/// the song ("(Official Video)", "[4K Remaster]"). Matched as whole words.
const ABOUT_THE_VIDEO: [&str; 24] = [
    "official",
    "officiel",
    "oficial",
    "offizielles",
    "officiell",
    "video",
    "videoclip",
    "audio",
    "lyric",
    "lyrics",
    "mv",
    "m/v",
    "hd",
    "hq",
    "4k",
    "uhd",
    "1080p",
    "720p",
    "remaster",
    "remastered",
    "visualizer",
    "visualiser",
    "explicit",
    "tekst",
];

/// Words that say nobody sings the lyrics in the video.
const WITHOUT_SINGING: [&str; 6] = [
    "karaoke",
    "instrumental",
    "instrumentals",
    "playback",
    "singback",
    "off vocal",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Names {
    pub artist: String,
    pub title: String,
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '/'))
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// Whether a video called `title` has no singing in it.
pub(super) fn without_singing(title: &str) -> bool {
    let joined = format!(" {} ", words(title).join(" "));
    WITHOUT_SINGING
        .iter()
        .any(|phrase| joined.contains(&format!(" {phrase} ")))
}

/// `title` without the bracketed parts that are about the video.
fn without_notes(title: &str) -> String {
    let mut out = String::new();
    let mut rest = title;
    while let Some(open) = rest.find(['(', '[', '【']) {
        let bracket = rest[open..].chars().next().unwrap_or('(');
        let close = match bracket {
            '(' => ')',
            '[' => ']',
            _ => '】',
        };
        let inside = &rest[open + bracket.len_utf8()..];
        let Some(end) = inside.find(close) else {
            break;
        };
        out.push_str(&rest[..open]);
        let after = &inside[end + close.len_utf8()..];
        let about_video = words(&inside[..end])
            .iter()
            .any(|word| ABOUT_THE_VIDEO.contains(&word.as_str()));
        if !about_video {
            out.push_str(&rest[open..rest.len() - after.len()]);
        }
        rest = after;
    }
    out.push_str(rest);
    // "Artist - Title | Official Video": the same, after a bar.
    if let Some((before, after)) = out.split_once('|')
        && words(after)
            .iter()
            .any(|word| ABOUT_THE_VIDEO.contains(&word.as_str()))
    {
        out.truncate(before.len());
    }
    out
}

/// One line, trimmed, with every whitespace run one space and no quotes
/// around it.
fn tidy(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = text.trim_matches([' ', '-', '–', '—', '|', '·']);
    for (open, close) in [('"', '"'), ('“', '”'), ('„', '“'), ('\'', '\'')] {
        if let Some(inside) = trimmed
            .strip_prefix(open)
            .and_then(|t| t.strip_suffix(close))
            && !inside.is_empty()
            && !inside.contains([open, close])
        {
            return inside.trim().to_owned();
        }
    }
    trimmed.to_owned()
}

/// The channel as an artist: YouTube's "Artist - Topic" and "ArtistVEVO"
/// name one.
pub(super) fn channel_artist(channel: &str) -> String {
    let channel = channel.trim();
    let channel = channel.strip_suffix(" - Topic").unwrap_or(channel);
    tidy(channel.strip_suffix("VEVO").unwrap_or(channel))
}

/// The artist and title of the song in a video called `title` on `channel`.
pub(super) fn guess(title: &str, channel: Option<&str>) -> Names {
    let cleaned = without_notes(title);
    let artist = channel.map(channel_artist).unwrap_or_default();
    // A Topic channel is the artist's own and its titles are the songs':
    // a dash there belongs to the title ("Song - Live").
    let by_topic = channel.is_some_and(|c| c.trim().ends_with(" - Topic"));
    if !by_topic {
        for dash in [" - ", " – ", " — ", " ‒ "] {
            if let Some((left, right)) = cleaned.split_once(dash) {
                let (left, right) = (tidy(left), tidy(right));
                if !left.is_empty() && !right.is_empty() {
                    return Names {
                        artist: left,
                        title: right,
                    };
                }
            }
        }
    }
    let song = tidy(&cleaned);
    Names {
        artist,
        title: if song.is_empty() { tidy(title) } else { song },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guessed(title: &str, channel: Option<&str>) -> (String, String) {
        let names = guess(title, channel);
        (names.artist, names.title)
    }

    #[test]
    fn artist_dash_title_loses_what_is_about_the_video() {
        for title in [
            "Some Band - A Song (Official Video)",
            "Some Band - A Song [Official Music Video] (4K Remaster)",
            "Some Band – A Song (Lyrics)",
            "Some Band - \"A Song\" [HD]",
            "Some Band  -  A Song | Official Audio",
        ] {
            assert_eq!(
                guessed(title, Some("SomeBandVEVO")),
                ("Some Band".to_owned(), "A Song".to_owned()),
                "{title}"
            );
        }
    }

    #[test]
    fn brackets_that_name_the_song_stay() {
        assert_eq!(
            guessed("Some Band - A Song (Don't Go) [Live]", None),
            (
                "Some Band".to_owned(),
                "A Song (Don't Go) [Live]".to_owned()
            )
        );
        // Not closed, and a word that only contains a noise word.
        assert_eq!(guessed("Some Band - A (Song", None).1, "A (Song");
        assert_eq!(
            guessed("X - Y (Audiophile Dreams)", None).1,
            "Y (Audiophile Dreams)"
        );
    }

    #[test]
    fn without_a_dash_the_channel_is_the_artist() {
        assert_eq!(
            guessed("A Song", Some("Some Band - Topic")),
            ("Some Band".to_owned(), "A Song".to_owned())
        );
        assert_eq!(
            guessed("A Song - Live", Some("Some Band - Topic")),
            ("Some Band".to_owned(), "A Song - Live".to_owned())
        );
        assert_eq!(
            guessed("A Song (Official Video)", Some("SomeBandVEVO")),
            ("SomeBand".to_owned(), "A Song".to_owned())
        );
        assert_eq!(
            guessed("A Song", None),
            (String::new(), "A Song".to_owned())
        );
        // Never an empty title.
        assert_eq!(guessed("(Official Video)", None).1, "(Official Video)");
    }

    #[test]
    fn karaoke_and_instrumental_versions_have_no_singing() {
        for title in [
            "Some Band - A Song (Karaoke Version)",
            "A Song INSTRUMENTAL",
            "A Song [Off Vocal]",
        ] {
            assert!(without_singing(title), "{title}");
        }
        for title in ["Some Band - A Song", "Karaokes and Other Dreams"] {
            assert!(!without_singing(title), "{title}");
        }
    }
}
