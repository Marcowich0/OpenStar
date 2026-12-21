//! The videos a Song could be made from: yt-dlp's search hits, or the one
//! video a link names.

use openstar_protocol::UserMessage;
use openstar_protocol::song_maker::{FoundVideo, MAX_MADE_SONG_MINUTES};

use super::names;
use crate::library::normalise;
use crate::usdb::download::is_web_link;
use crate::usdb::videos::{SearchHit, VideoLookups};

/// How many hits are asked for, and how many of them are offered: some are
/// too long.
const ASKED: u32 = 10;
const OFFERED: usize = 6;

pub(super) async fn videos(
    lookups: &VideoLookups,
    search: &str,
) -> Result<Vec<FoundVideo>, UserMessage> {
    let search = search.trim();
    if search.is_empty() {
        return Ok(Vec::new());
    }
    if is_web_link(search) {
        let hit = lookups.read(search).await?;
        if too_long(hit.details.duration_seconds) {
            return Err(UserMessage::VideoTooLong {
                max_minutes: MAX_MADE_SONG_MINUTES,
            });
        }
        return Ok(vec![found(hit)]);
    }
    let mut videos = offered(lookups.search_for(search, ASKED).await?);
    name_the_artist(&mut videos, search);
    Ok(videos)
}

/// Whether a video of `duration` seconds is too long to make a Song from.
pub(super) fn too_long(duration: Option<f64>) -> bool {
    duration.is_some_and(|seconds| seconds > f64::from(MAX_MADE_SONG_MINUTES * 60))
}

/// The hits in the search's order, without those too long, the versions
/// nobody sings in last.
fn offered(hits: Vec<SearchHit>) -> Vec<FoundVideo> {
    let mut videos: Vec<FoundVideo> = hits
        .into_iter()
        .filter(|hit| !too_long(hit.details.duration_seconds))
        .map(found)
        .collect();
    videos.sort_by_key(|video| video.without_singing);
    videos.truncate(OFFERED);
    videos
}

/// Puts guessed names right with what the search and the other hits say:
/// when the search names one hit's artist, that artist also sings the hits
/// whose title is only the song's (their channel was the guess) or has the
/// two the other way round.
fn name_the_artist(videos: &mut [FoundVideo], search: &str) {
    let search = format!(" {} ", normalise(search));
    let searched = |name: &str| search.contains(&format!(" {} ", normalise(name)));
    let named: Vec<String> = videos.iter().map(|v| normalise(&v.artist)).collect();
    let hits_of = |name: &str| named.iter().filter(|other| *other == name).count();
    // The one most hits name, the first of those on a tie.
    let Some(artist) = videos
        .iter()
        .rev()
        .filter(|v| searched(&v.artist))
        .max_by_key(|v| hits_of(&normalise(&v.artist)))
        .map(|v| v.artist.clone())
    else {
        return;
    };
    for video in videos {
        if normalise(&video.artist) == normalise(&artist) {
            continue;
        }
        let by_channel = video
            .channel
            .as_deref()
            .is_some_and(|channel| names::channel_artist(channel) == video.artist)
            && !normalise(&video.details.title).contains(&normalise(&video.artist));
        if by_channel && searched(&video.title) {
            video.artist.clone_from(&artist);
        } else if normalise(&video.title) == normalise(&artist) {
            std::mem::swap(&mut video.artist, &mut video.title);
        }
    }
}

fn found(hit: SearchHit) -> FoundVideo {
    let names = names::guess(&hit.details.title, hit.channel.as_deref());
    FoundVideo {
        without_singing: names::without_singing(&hit.details.title),
        artist: names.artist,
        title: names.title,
        channel: hit.channel,
        url: hit.url,
        details: hit.details,
    }
}

#[cfg(test)]
mod tests {
    use openstar_protocol::usdb::VideoDetails;

    use super::*;

    fn hit(title: &str, minutes: f64) -> SearchHit {
        SearchHit {
            url: format!("https://example.com/{title}"),
            details: VideoDetails {
                title: title.to_owned(),
                duration_seconds: Some(minutes * 60.0),
                thumbnail: None,
            },
            channel: None,
        }
    }

    #[test]
    fn long_videos_are_left_out_and_versions_without_singing_come_last() {
        let videos = offered(vec![
            hit("A - B (Karaoke)", 3.0),
            hit("A - Full Concert", 90.0),
            hit("A - B", 3.0),
            hit("A - B (Live)", 15.0),
        ]);
        let titles: Vec<&str> = videos.iter().map(|v| v.details.title.as_str()).collect();
        assert_eq!(titles, ["A - B", "A - B (Live)", "A - B (Karaoke)"]);
        assert!(videos[2].without_singing);
    }

    #[test]
    fn a_searched_artist_is_given_to_the_hits_that_do_not_name_them() {
        let by = |title: &str, channel: &str| SearchHit {
            channel: Some(channel.to_owned()),
            ..hit(title, 3.0)
        };
        let mut videos = offered(vec![
            by("The Song", "someone"),
            by("Some Band - The Song", "fan"),
            by("The Song - Some Band", "fan"),
            by("Another Thing", "Other Band"),
            by("Cover Band - The Song", "Cover Band"),
        ]);
        name_the_artist(&mut videos, "some band the song");
        let names: Vec<(&str, &str)> = videos
            .iter()
            .map(|v| (v.artist.as_str(), v.title.as_str()))
            .collect();
        assert_eq!(
            names,
            [
                ("Some Band", "The Song"),
                ("Some Band", "The Song"),
                ("Some Band", "The Song"),
                ("Other Band", "Another Thing"),
                ("Cover Band", "The Song"),
            ]
        );
    }
}
