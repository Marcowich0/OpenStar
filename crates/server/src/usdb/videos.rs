//! The video candidates for a USDB song (a Library Song's video picker, and
//! the pick a Download takes), and what yt-dlp reads about each one.
//!
//! Candidates come in a fixed order, and the first is the pick a Download
//! takes by default: the media the text was timed to.
//!
//! 1. The `a=` tag of the `#VIDEO` header in USDB's text: the audio the
//!    text was timed to. When a different `v=` tag is there too, that
//!    video is its picture, shifted by the text's `#VIDEOGAP`.
//! 2. The `v=` tag, on its own: audio and video in one.
//! 3. The links in the song's comments (newest first), then the top yt-dlp
//!    search hits for `Artist - Title` with Shorts excluded. Without a tag,
//!    nothing says which of them the text was timed to, so those at least
//!    as long as the text come first, shortest first (a music video's
//!    extra scenes only make it longer), then those of unknown length,
//!    then those too short to hold every Note.
//!
//! A link already offered is not offered again.
//!
//! The picker's yt-dlp lookups (the search and each candidate's details) run
//! one at a time through [`VideoLookups`], their own queue: they take no
//! place in the job runner's Download lane, so a running Download never
//! delays them.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use openstar_protocol::UserMessage;
use openstar_protocol::usdb::{
    VIDEO_SEARCH_HITS, VideoCandidate, VideoDetails, VideoDetailsQuery, VideoPicture, VideoSource,
};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use tokio::sync::watch;

use super::detail::normalise_video_link;
use super::song_txt::header_lines;
use super::{VideoTags, comment_links, parse_gettxt, video_tags};
use crate::AppState;
use crate::jobs::Slot;
use crate::ytdlp::{IMAGE_PROGRAM, YtDlp};

/// How long one lookup may take before it counts as failed (and its yt-dlp
/// is killed), so one stuck lookup cannot hold the queue.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(60);

/// The picker's yt-dlp queue. Cheap to clone; clones share the queue.
#[derive(Clone)]
pub(crate) struct VideoLookups {
    ytdlp: YtDlp,
    /// Held for the whole of one lookup. Tokio's mutex is fair, so lookups
    /// run in the order they were asked for.
    queue: Arc<tokio::sync::Mutex<()>>,
}

/// A search hit, as `--flat-playlist -j` prints it.
#[derive(Debug, Deserialize)]
struct FlatEntry {
    url: Option<String>,
    webpage_url: Option<String>,
    #[serde(flatten)]
    info: Info,
}

/// The fields of yt-dlp's JSON the picker shows.
#[derive(Debug, Deserialize)]
struct Info {
    title: Option<String>,
    duration: Option<f64>,
    thumbnail: Option<String>,
    #[serde(default)]
    thumbnails: Vec<Thumbnail>,
    channel: Option<String>,
    uploader: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Thumbnail {
    url: Option<String>,
}

impl Info {
    fn hit(self, url: String) -> SearchHit {
        SearchHit {
            url,
            channel: self.channel.clone().or_else(|| self.uploader.clone()),
            details: self.details(),
        }
    }

    fn details(self) -> VideoDetails {
        // yt-dlp lists thumbnails from worst to best.
        let thumbnail = self
            .thumbnail
            .or_else(|| self.thumbnails.into_iter().rev().find_map(|t| t.url));
        VideoDetails {
            title: self.title.unwrap_or_default(),
            duration_seconds: self.duration.filter(|d| d.is_finite() && *d >= 0.0),
            thumbnail,
        }
    }
}

/// A search hit: its link and what the flat search already read.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SearchHit {
    pub url: String,
    pub details: VideoDetails,
    /// Who published it, when yt-dlp says.
    pub channel: Option<String>,
}

impl VideoLookups {
    pub(crate) fn new(ytdlp: YtDlp) -> Self {
        Self {
            ytdlp,
            queue: Arc::default(),
        }
    }

    /// Runs yt-dlp with `args` in the queue and collects its stdout lines.
    async fn run(&self, args: Vec<String>) -> Result<Vec<String>, UserMessage> {
        let _turn = self.queue.lock().await;
        let program = self.ytdlp.program().await;
        let (_never, cancel) = watch::channel(false);
        let slot = Slot::outside_lanes(self.ytdlp.tool_path(), cancel);
        let mut command = slot.command(&program);
        for arg in args {
            command = command.arg(arg);
        }
        let mut lines = Vec::new();
        // Dropping the run on timeout kills the child (`kill_on_drop`).
        match tokio::time::timeout(
            LOOKUP_TIMEOUT,
            command.run_lines(|line| {
                lines.push(line.to_owned());
            }),
        )
        .await
        {
            Ok(Ok(())) => Ok(lines),
            Ok(Err(message)) => Err(message),
            Err(_) => {
                tracing::warn!("a yt-dlp lookup for the video picker timed out");
                Err(UserMessage::ToolFailed {
                    tool: IMAGE_PROGRAM.to_owned(),
                    exit_code: None,
                })
            }
        }
    }

    /// The top [`VIDEO_SEARCH_HITS`] search hits for `query`, Shorts excluded.
    pub(crate) async fn search(&self, query: &str) -> Result<Vec<SearchHit>, UserMessage> {
        self.search_for(query, VIDEO_SEARCH_HITS).await
    }

    /// The top `count` search hits for `query`, Shorts excluded.
    pub(crate) async fn search_for(
        &self,
        query: &str,
        count: u32,
    ) -> Result<Vec<SearchHit>, UserMessage> {
        let lines = self
            .run(vec![
                "--flat-playlist".to_owned(),
                "-j".to_owned(),
                "--match-filter".to_owned(),
                "url!*=/shorts/ & original_url!*=/shorts/".to_owned(),
                "--".to_owned(),
                format!("ytsearch{count}:{query}"),
            ])
            .await?;
        Ok(lines
            .iter()
            .filter_map(|line| serde_json::from_str::<FlatEntry>(line).ok())
            .filter_map(|entry| {
                let url = entry.webpage_url.or(entry.url)?;
                Some(entry.info.hit(normalise_video_link(&url)))
            })
            .collect())
    }

    /// What yt-dlp reads about the video at `url`.
    pub(crate) async fn details(&self, url: &str) -> Result<VideoDetails, UserMessage> {
        Ok(self.read(url).await?.details)
    }

    /// The video at `url` as a search hit.
    pub(crate) async fn read(&self, url: &str) -> Result<SearchHit, UserMessage> {
        let lines = self
            .run(vec![
                "-j".to_owned(),
                "--no-playlist".to_owned(),
                "--".to_owned(),
                url.to_owned(),
            ])
            .await?;
        lines
            .iter()
            .find_map(|line| serde_json::from_str::<Info>(line).ok())
            .map(|info| info.hit(normalise_video_link(url)))
            .ok_or_else(|| {
                tracing::warn!(url, "yt-dlp printed no video details");
                UserMessage::ToolFailed {
                    tool: IMAGE_PROGRAM.to_owned(),
                    exit_code: None,
                }
            })
    }
}

/// How much shorter than the text a video may be and still hold it: a
/// little, for a last Note that rings to the very end.
const LENGTH_SLACK_SECONDS: f64 = 1.0;

/// How many comment links (newest first) have their length looked up when
/// the text has no `#VIDEO` tag.
const COMMENT_LOOKUPS: usize = 3;

/// What the candidate list is made from.
#[derive(Debug, Default)]
pub(crate) struct Sources {
    pub tags: VideoTags,
    /// The text's `#VIDEOGAP`, in milliseconds.
    pub gap_ms: i32,
    /// Comment links, newest first, with their details when looked up.
    pub comments: Vec<(String, Option<VideoDetails>)>,
    pub hits: Vec<SearchHit>,
    /// The text's length (see [`song_length_of`]).
    pub song_length: Option<f64>,
}

/// The candidate list, in the picker's order (see the module docs), without
/// repeats.
pub(crate) fn candidates(sources: Sources) -> Vec<VideoCandidate> {
    let Sources {
        tags,
        gap_ms,
        comments,
        hits,
        song_length,
    } = sources;
    let tagged = !tags.links().is_empty();
    let mut list: Vec<VideoCandidate> = Vec::new();
    let push = |list: &mut Vec<VideoCandidate>, candidate: VideoCandidate| {
        if !list.iter().any(|c| c.url == candidate.url) {
            list.push(candidate);
        }
    };
    let audio = tags.audio.as_deref().map(normalise_video_link);
    let video = tags.video.as_deref().map(normalise_video_link);
    if let Some(audio) = &audio {
        let picture = video
            .as_ref()
            .filter(|video| *video != audio)
            .map(|video| VideoPicture {
                url: video.clone(),
                gap_ms,
            });
        push(
            &mut list,
            VideoCandidate {
                url: audio.clone(),
                source: VideoSource::AudioTag,
                details: None,
                picture,
            },
        );
    }
    if let Some(video) = video {
        push(
            &mut list,
            VideoCandidate {
                url: video,
                source: VideoSource::VideoTag,
                details: None,
                picture: None,
            },
        );
    }
    let mut rest: Vec<VideoCandidate> = Vec::new();
    let others = comments
        .into_iter()
        .map(|(url, details)| (url, VideoSource::Comment, details))
        .chain(
            hits.into_iter()
                .map(|hit| (hit.url, VideoSource::Search, Some(hit.details))),
        );
    for (url, source, details) in others {
        let url = normalise_video_link(&url);
        if !list.iter().any(|c| c.url == url) {
            push(
                &mut rest,
                VideoCandidate {
                    url,
                    source,
                    details,
                    picture: None,
                },
            );
        }
    }
    if !tagged && let Some(length) = song_length {
        // A stable sort: equal keys keep the comments-then-search order.
        rest.sort_by(|a, b| fit_key(a, length).total_cmp(&fit_key(b, length)));
    }
    list.extend(rest);
    list
}

/// Sorts a candidate without a tag by how well its length fits a text of
/// `length` seconds: long enough first, shortest first; then unknown; then
/// too short.
fn fit_key(candidate: &VideoCandidate, length: f64) -> f64 {
    match candidate.details.as_ref().and_then(|d| d.duration_seconds) {
        Some(duration) if duration >= length - LENGTH_SLACK_SECONDS => duration,
        None => f64::MAX / 2.0,
        Some(_) => f64::MAX,
    }
}

/// The text's `#VIDEOGAP` in milliseconds, 0 when it has none.
pub(crate) fn gap_ms_of(file: &crate::txt::TxtFile) -> i32 {
    let gap = file.song.headers.video_gap_seconds.unwrap_or(0.0) * 1000.0;
    #[expect(
        clippy::cast_possible_truncation,
        reason = "clamped to the i32 range first"
    )]
    let ms = gap.round().clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32;
    ms
}

/// The newest [`COMMENT_LOOKUPS`] comment links with their details (looked
/// up one at a time; a failed lookup gives none), then the rest without.
pub(crate) async fn comments_with_details(
    lookups: &VideoLookups,
    comments: Vec<String>,
) -> Vec<(String, Option<VideoDetails>)> {
    let mut out = Vec::with_capacity(comments.len());
    for (i, url) in comments.into_iter().enumerate() {
        let details = if i < COMMENT_LOOKUPS {
            lookups.details(&url).await.ok()
        } else {
            None
        };
        out.push((url, details));
    }
    out
}

/// The Song's length from a parsed text: `#END`, else the end of its last
/// Note; `None` when it has no Notes.
pub(crate) fn song_length_of(file: &crate::txt::TxtFile) -> Option<f64> {
    let headers = &file.song.headers;
    if let Some(end) = headers.end_seconds {
        return Some(end);
    }
    file.song
        .voices
        .iter()
        .flat_map(|voice| &voice.lines)
        .flat_map(|line| &line.notes)
        .map(|note| headers.seconds_at_beat(f64::from(note.start) + f64::from(note.length)))
        .reduce(f64::max)
}

/// `Artist - Title` for the search, from the text's headers.
pub(crate) fn query_from_text(text: &str) -> Option<String> {
    let headers = header_lines(text);
    let value = |key: &str| {
        headers
            .iter()
            .find(|header| header.key.eq_ignore_ascii_case(key))
            .and_then(|header| header.value)
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    Some(format!("{} - {}", value("ARTIST")?, value("TITLE")?))
}

/// A USDB song's video candidates, for a Library Song's picker.
#[derive(Debug)]
pub(crate) struct Picked {
    pub candidates: Vec<VideoCandidate>,
    /// Why the yt-dlp search found nothing, when it failed.
    pub search_failure: Option<UserMessage>,
}

/// The candidates for USDB song `id` (see the module docs).
pub(crate) async fn picker(state: &AppState, id: u32) -> Result<Picked, UserMessage> {
    let text = parse_gettxt(&state.usdb.song_text_page(id).await?).ok();
    let detail = state.usdb.detail_page(id).await?;

    let mirrored = state
        .db
        .call(move |conn| {
            conn.query_row(
                "SELECT artist, title FROM usdb_songs WHERE usdb_id = ?1",
                [id],
                |row| {
                    Ok(format!(
                        "{} - {}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?
                    ))
                },
            )
            .optional()
        })
        .await
        .map_err(|error| {
            tracing::error!(?error, id, "reading a mirrored USDB song");
            UserMessage::ServerError
        })?;
    let query = mirrored.or_else(|| text.as_deref().and_then(query_from_text));

    let (hits, search_failure) = match query {
        Some(query) => match state.video_lookups.search(&query).await {
            Ok(hits) => (hits, None),
            Err(message) => (Vec::new(), Some(message)),
        },
        None => (Vec::new(), None),
    };
    let tags = text.as_deref().map(video_tags).unwrap_or_default();
    let parsed = text
        .as_deref()
        .and_then(|text| crate::txt::parse(text.as_bytes(), "").ok());
    let song_length = parsed.as_ref().and_then(song_length_of);
    let comments = comment_links(&detail);
    let comments = if tags.links().is_empty() {
        comments_with_details(&state.video_lookups, comments).await
    } else {
        comments.into_iter().map(|url| (url, None)).collect()
    };
    Ok(Picked {
        candidates: candidates(Sources {
            tags,
            gap_ms: parsed.as_ref().map_or(0, gap_ms_of),
            comments,
            hits,
            song_length,
        }),
        search_failure,
    })
}

/// `GET /api/usdb/video-details?url=`: `400` for anything but an `http(s)`
/// link, `502` with the code when yt-dlp cannot read it.
pub(crate) async fn details(
    State(state): State<AppState>,
    Query(query): Query<VideoDetailsQuery>,
) -> Response {
    let url = query.url.trim();
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    match state.video_lookups.details(url).await {
        Ok(details) => Json(details).into_response(),
        Err(message) => (StatusCode::BAD_GATEWAY, Json(message)).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(url: &str, duration: Option<f64>) -> SearchHit {
        SearchHit {
            url: url.to_owned(),
            details: details(duration),
            channel: None,
        }
    }

    fn details(duration: Option<f64>) -> VideoDetails {
        VideoDetails {
            title: "Hit".to_owned(),
            duration_seconds: duration,
            thumbnail: None,
        }
    }

    fn yt(id: char) -> String {
        format!(
            "https://www.youtube.com/watch?v={}",
            id.to_string().repeat(11)
        )
    }

    fn urls_and_sources(list: &[VideoCandidate]) -> Vec<(String, VideoSource)> {
        list.iter()
            .map(|candidate| (candidate.url.clone(), candidate.source))
            .collect()
    }

    #[test]
    fn the_a_tag_comes_first_with_the_v_tag_as_its_picture() {
        let list = candidates(Sources {
            tags: VideoTags {
                audio: Some(yt('A')),
                video: Some("https://youtu.be/VVVVVVVVVVV".to_owned()),
            },
            gap_ms: 3650,
            comments: vec![("https://vimeo.com/123456".to_owned(), None)],
            hits: vec![hit(&yt('C'), Some(150.0))],
            song_length: Some(153.0),
        });
        assert_eq!(
            urls_and_sources(&list),
            [
                (yt('A'), VideoSource::AudioTag),
                (yt('V'), VideoSource::VideoTag),
                ("https://vimeo.com/123456".to_owned(), VideoSource::Comment),
                (yt('C'), VideoSource::Search),
            ]
        );
        assert_eq!(
            list[0].picture,
            Some(VideoPicture {
                url: yt('V'),
                gap_ms: 3650
            })
        );
        assert_eq!(list[1].picture, None, "the v= tag alone has no picture");
        assert_eq!(list[0].details, None, "tags are looked up later");
        assert_eq!(list[3].details.as_ref().unwrap().title, "Hit");
    }

    #[test]
    fn one_tag_or_the_same_link_twice_has_no_picture() {
        for tags in [
            VideoTags {
                audio: Some(yt('A')),
                video: Some("https://youtu.be/AAAAAAAAAAA".to_owned()),
            },
            VideoTags {
                audio: Some(yt('A')),
                video: None,
            },
        ] {
            let list = candidates(Sources {
                tags,
                ..Sources::default()
            });
            assert_eq!(urls_and_sources(&list), [(yt('A'), VideoSource::AudioTag)]);
            assert_eq!(list[0].picture, None);
        }
        let list = candidates(Sources {
            tags: VideoTags {
                audio: None,
                video: Some(yt('V')),
            },
            ..Sources::default()
        });
        assert_eq!(urls_and_sources(&list), [(yt('V'), VideoSource::VideoTag)]);
    }

    #[test]
    fn with_a_tag_comments_and_hits_keep_their_order_whatever_their_length() {
        let list = candidates(Sources {
            tags: VideoTags {
                audio: None,
                video: Some(yt('V')),
            },
            hits: vec![hit(&yt('C'), Some(400.0)), hit(&yt('D'), Some(160.0))],
            song_length: Some(153.0),
            ..Sources::default()
        });
        assert_eq!(
            urls_and_sources(&list),
            [
                (yt('V'), VideoSource::VideoTag),
                (yt('C'), VideoSource::Search),
                (yt('D'), VideoSource::Search),
            ]
        );
    }

    #[test]
    fn without_a_tag_the_shortest_video_that_holds_the_text_comes_first() {
        // The text ends at 153 s: the 234 s music video, the 157 s audio,
        // a 120 s cut, a comment of unknown length and a 152.5 s upload.
        let list = candidates(Sources {
            comments: vec![
                (yt('M'), Some(details(Some(234.0)))),
                ("https://vimeo.com/1".to_owned(), None),
            ],
            hits: vec![
                hit(&yt('S'), Some(120.0)),
                hit(&yt('A'), Some(157.0)),
                hit(&yt('M'), Some(234.0)),
                hit(&yt('E'), Some(152.5)),
                hit(&yt('U'), None),
            ],
            song_length: Some(153.0),
            ..Sources::default()
        });
        assert_eq!(
            urls_and_sources(&list),
            [
                (yt('E'), VideoSource::Search),
                (yt('A'), VideoSource::Search),
                (yt('M'), VideoSource::Comment),
                ("https://vimeo.com/1".to_owned(), VideoSource::Comment),
                (yt('U'), VideoSource::Search),
                (yt('S'), VideoSource::Search),
            ]
        );
    }

    #[test]
    fn without_the_text_length_the_order_is_kept() {
        let list = candidates(Sources {
            hits: vec![hit(&yt('M'), Some(234.0)), hit(&yt('A'), Some(157.0))],
            ..Sources::default()
        });
        assert_eq!(
            urls_and_sources(&list),
            [
                (yt('M'), VideoSource::Search),
                (yt('A'), VideoSource::Search)
            ]
        );
    }

    #[test]
    fn a_link_already_offered_is_not_offered_again_in_any_shape() {
        let list = candidates(Sources {
            tags: VideoTags {
                audio: None,
                video: Some("https://youtu.be/AAAAAAAAAAA".to_owned()),
            },
            comments: vec![
                (yt('A'), None),
                ("https://vimeo.com/1".to_owned(), None),
                ("https://vimeo.com/1".to_owned(), None),
            ],
            hits: vec![
                hit(&yt('A'), None),
                hit("https://vimeo.com/1", None),
                hit(&yt('E'), None),
            ],
            ..Sources::default()
        });
        assert_eq!(
            urls_and_sources(&list),
            [
                (yt('A'), VideoSource::VideoTag),
                ("https://vimeo.com/1".to_owned(), VideoSource::Comment),
                (yt('E'), VideoSource::Search),
            ]
        );
    }

    #[test]
    fn hosts_other_than_youtube_are_offered() {
        let list = candidates(Sources {
            tags: VideoTags {
                audio: None,
                video: Some("https://example.bandcamp.com/track/song".to_owned()),
            },
            comments: vec![("https://www.dailymotion.com/video/x7abc".to_owned(), None)],
            ..Sources::default()
        });
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].url, "https://example.bandcamp.com/track/song");
    }

    #[test]
    fn the_video_gap_is_whole_milliseconds() {
        let text = "#ARTIST:A\n#TITLE:T\n#BPM:15\n#GAP:0\n#VIDEOGAP:3,65\n: 0 2 0 la\nE\n";
        let parsed = crate::txt::parse(text.as_bytes(), "").unwrap();
        assert_eq!(gap_ms_of(&parsed), 3650);
        let none = crate::txt::parse(text.replace("#VIDEOGAP:3,65\n", "").as_bytes(), "").unwrap();
        assert_eq!(gap_ms_of(&none), 0);
    }

    fn song_length_seconds(text: &str) -> Option<f64> {
        song_length_of(&crate::txt::parse(text.as_bytes(), "").ok()?)
    }

    #[test]
    fn the_song_length_is_end_else_the_last_note_end() {
        // BPM 15 → 60 real beats a minute → one beat a second; GAP 2 s.
        let text = "#ARTIST:A\n#TITLE:T\n#BPM:15\n#GAP:2000\n: 0 2 0 la\n- 4\n: 10 5 0 la\nE\n";
        assert_eq!(song_length_seconds(text), Some(17.0));
        let with_end = text.replace("#GAP:2000", "#GAP:2000\n#END:90500");
        assert_eq!(song_length_seconds(&with_end), Some(90.5));
        assert_eq!(song_length_seconds("not a song"), None);
    }

    #[test]
    fn the_search_query_falls_back_to_the_text_headers() {
        assert_eq!(
            query_from_text("#ARTIST: Some Artist \n#TITLE:Re: Stacks\n: 0 1 0 a\n").as_deref(),
            Some("Some Artist - Re: Stacks")
        );
        assert_eq!(query_from_text("#TITLE:Only\n"), None);
    }

    #[test]
    fn details_take_the_best_thumbnail_when_there_is_no_single_one() {
        let info: Info = serde_json::from_str(
            r#"{"title":"T","duration":12.5,"thumbnails":[{"url":"small"},{"url":"big"}]}"#,
        )
        .unwrap();
        assert_eq!(
            info.details(),
            VideoDetails {
                title: "T".to_owned(),
                duration_seconds: Some(12.5),
                thumbnail: Some("big".to_owned()),
            }
        );
    }
}
