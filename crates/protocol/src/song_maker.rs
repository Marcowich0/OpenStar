//! Making a Song from a video: the Song maker listens to a video's sound
//! and writes the text (lyrics, Notes, timing) that USDB has none for.
//!
//! - `GET /api/song-maker`: whether one is set up and answers,
//!   [`SongMakerStatus`] (not guarded).
//! - `GET /api/videos?<VideoSearchQuery>`: the videos a Song could be made
//!   from, [`VideoSearchResults`]; the search may also be one video's link.
//!   `502` with the code when yt-dlp fails (not guarded).
//! - `POST /api/made-songs` with a [`MakeSong`]: starts making a Song
//!   (**guarded**, and refused on a read-only Library). Answers
//!   [`MakeSongStarted`]; `409` with the code when no Song maker is set up,
//!   or when the Library has the Song or it is being made already. It runs as
//!   a job of kind `makeSong`, cancelled like a Download.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::jobs::JobId;
use crate::party::PhoneId;
use crate::usdb::VideoDetails;

/// The longest video a Song is made from, in minutes: a concert or an album
/// would hold the Song maker for hours.
pub const MAX_MADE_SONG_MINUTES: u32 = 15;

/// The longest artist or title a made Song takes, in characters.
pub const MAX_MADE_SONG_NAME: usize = 200;

/// Body of `GET /api/song-maker`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SongMakerStatus {
    pub state: SongMakerState,
}

/// Where the Song maker stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SongMakerState {
    /// `OPENSTAR_SONG_MAKER_URL` is not set.
    NotSetUp,
    /// It is set, but nothing answers there.
    Unreachable,
    Ready,
}

/// Query of `GET /api/videos`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VideoSearchQuery {
    /// Words to search for, or one `http(s)` link to a video.
    pub search: String,
}

/// Body of `GET /api/videos`: the likeliest first. Videos known to be longer
/// than [`MAX_MADE_SONG_MINUTES`] are left out.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VideoSearchResults {
    pub videos: Vec<FoundVideo>,
}

/// A video a Song could be made from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FoundVideo {
    pub url: String,
    pub details: VideoDetails,
    /// Who published it, when known.
    pub channel: Option<String>,
    /// The Song's artist and title as the video's title and channel suggest
    /// them, for the person to correct.
    pub artist: String,
    pub title: String,
    /// Its title says nobody sings in it (a karaoke or instrumental
    /// version), so there are no lyrics to hear.
    pub without_singing: bool,
}

/// Body of `POST /api/made-songs`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MakeSong {
    pub video_url: String,
    pub artist: String,
    pub title: String,
    /// The language sung, as an ISO 639 code (`en`, `da`); `None` lets the
    /// Song maker hear which it is.
    pub language: Option<String>,
    /// The browser that starts it.
    pub browser: PhoneId,
}

/// Answer of `POST /api/made-songs`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MakeSongStarted {
    pub job_id: JobId,
}
