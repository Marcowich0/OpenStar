//! USDB, the song database Downloads come from.
//!
//! - `GET /api/usdb/status`: the [`UsdbStatus`], for the Downloads section's
//!   notices (not guarded).
//! - `GET /api/usdb/mirror`: the [`UsdbMirrorStatus`] (not guarded).
//! - `POST /api/usdb/mirror/refresh`: the Downloads section asks for a fresh
//!   mirror when it opens; an update starts only when the mirror is more than
//!   a day old (a full refetch when one is due). Answers the
//!   [`UsdbMirrorStatus`] (not guarded).
//! - `POST /api/usdb/mirror/update`: starts an update by hand (a full
//!   refetch when one is due) unless a mirror run is already queued or
//!   running: "Check for new songs". Answers the [`UsdbMirrorStatus`] (not
//!   guarded).
//! - `POST /api/usdb/mirror/refetch`: starts a full refetch by hand unless a
//!   mirror run is already queued or running. Answers the
//!   [`UsdbMirrorStatus`] (not guarded: the mirror is a copy of USDB, not
//!   kept data).
//!
//! - `GET /api/usdb/songs?<UsdbSearchQuery>`: the [`UsdbSearchResults`],
//!   searched on the mirror alone, so a search never costs USDB a request
//!   (not guarded). Answers from what is mirrored so far while the mirror
//!   fills.
//! - `GET /api/usdb/facets?<UsdbSearchQuery>`: the [`UsdbFacets`] for the
//!   Downloads page's filters: how many songs each language, genre and
//!   decade has among the songs the search matches (not guarded). Each
//!   facet's counts apply every other filter of the query, not its own, so
//!   picking a language shows how many songs every other language has too.
//! - `GET /api/usdb/songs/{id}/cover`: the song's USDB cover, fetched from
//!   USDB (through its paced queue) the first time it is asked for and served
//!   from the cache in `/appdata/cache` after that; `404` when USDB has none
//!   (not guarded).
//!
//! - `GET /api/usdb/songs/{id}/videos`: the video picker's
//!   [`UsdbVideoCandidates`] for a USDB song (not guarded: only starting a
//!   Download needs the Admin PIN). The server reads the song's text and
//!   detail page through USDB's paced queue and runs the yt-dlp search.
//! - `GET /api/usdb/video-details?<VideoDetailsQuery>`: what yt-dlp reads
//!   about one candidate, [`VideoDetails`]; `502` with the code when yt-dlp
//!   cannot read it (show the candidate as unavailable). Not guarded.
//!
//! The picker's yt-dlp lookups (the search and every candidate's details)
//! run one at a time in their own queue, outside the Download cap.
//!
//! - `POST /api/downloads` with a [`StartDownload`]: starts a Download of a
//!   USDB song from the chosen video (**guarded**, and refused on a
//!   read-only Library with `409 libraryReadOnly`). Answers
//!   [`DownloadStarted`] with the job's id; `409` with
//!   [`UserMessage::UsdbSongInLibrary`] when the USDB id is already in the
//!   Library, or [`UserMessage::UsdbCredentialsMissing`] without the USDB
//!   login; `400` with [`UserMessage::InvalidMessage`] for a video link that
//!   is not `http(s)://`. Without a video link the Download takes the
//!   first video candidate. The Download runs as a job of kind `download`.
//! - `GET /api/usdb/songs/{id}/version`: which USDB version of the text the
//!   Library holds for the id, [`UsdbTextVersion`] (not guarded).
//!
//! Progress and completion of a mirror run reach browsers as
//! [`ServerMessage::JobChanged`](crate::ServerMessage::JobChanged) (kinds
//! `usdbMirrorRefetch` and `usdbMirrorUpdate`) and as
//! [`ChangeTopic::UsdbMirror`](crate::ChangeTopic::UsdbMirror) notices.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::UserMessage;
use crate::jobs::JobId;
use crate::party::PhoneId;
use crate::profile::PaletteKey;

/// The most results `GET /api/usdb/songs` answers; `total` says how many
/// matched.
pub const USDB_SEARCH_LIMIT: u32 = 50;

/// Body of `GET /api/usdb/status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbStatus {
    pub state: UsdbState,
}

/// Where OpenStar's USDB login stands. Only `loggedIn` lets Downloads and
/// the mirror run; every other state is a notice in the Downloads section.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum UsdbState {
    /// `OPENSTAR_USDB_USERNAME` and `OPENSTAR_USDB_PASSWORD` are not set, so
    /// OpenStar never contacts USDB.
    CredentialsMissing,
    /// The login made at start is still being checked.
    Checking,
    /// The profile page shows the login.
    LoggedIn,
    /// USDB did not accept the username and password.
    LoginFailed,
    /// USDB could not be reached (no connection, or no answer in time).
    Unreachable,
    /// USDB kept answering "too many requests" or a server error, and
    /// OpenStar gave up after backing off.
    GaveUp,
}

/// Body of `GET /api/usdb/mirror` and of the mirror's `POST` endpoints:
/// where OpenStar's copy of USDB's song list stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbMirrorStatus {
    pub state: UsdbMirrorState,
    /// How many USDB songs the mirror holds now (searchable at once, also
    /// while it fills).
    pub songs: u32,
    /// When the last mirror run (update or full refetch) ended well, in Unix
    /// milliseconds; `null` before the first one.
    #[ts(type = "number | null")]
    pub last_refreshed_ms: Option<i64>,
    /// When the last full refetch ended well, in Unix milliseconds; `null`
    /// while the first fill has not finished.
    #[ts(type = "number | null")]
    pub last_full_ms: Option<i64>,
    /// When the next full refetch is due (a week after the last one), in
    /// Unix milliseconds; `null` while the first fill has not finished.
    #[ts(type = "number | null")]
    pub next_full_ms: Option<i64>,
    /// How many songs USDB's list said it had when a mirror run last read
    /// its first page; `null` before that.
    pub usdb_songs: Option<u32>,
    /// USDB's newest change among the mirrored songs, in Unix milliseconds;
    /// `null` when nothing is mirrored.
    #[ts(type = "number | null")]
    pub newest_change_ms: Option<i64>,
    /// Why the latest mirror run failed, when it did and no run has started
    /// since.
    pub last_failure: Option<UserMessage>,
}

/// The mirror's state, for the Downloads section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum UsdbMirrorState {
    /// No mirror run can start, for `reason` (v1: `usdbCredentialsMissing`).
    Unavailable { reason: UserMessage },
    /// Nothing is mirrored and no run is queued or running.
    Empty,
    /// The first fill is queued or running; `percent` once known.
    Filling { percent: Option<u8> },
    /// A run is queued or running over a filled mirror: a full refetch when
    /// `full`, else an update.
    Refreshing { full: bool, percent: Option<u8> },
    /// Songs are mirrored but the first fill never finished (it failed or
    /// was cancelled); the next refresh starts it again.
    Incomplete,
    /// Filled, and refreshed less than a day ago.
    Fresh,
    /// Filled, and last refreshed more than a day ago.
    Stale,
}

/// A search over the USDB mirror, sent as the URL query of
/// `GET /api/usdb/songs` and `GET /api/usdb/facets`
/// (`?search=queen&field=artist&language=English&sort=rating`). Every field
/// is optional, and the filters combine: a song matches when it passes each
/// one given.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct UsdbSearchQuery {
    /// Words that must each appear in the searched `field`, compared as
    /// the Library's search compares them (Unicode case folding).
    pub search: Option<String>,
    /// Where the words of `search` must appear; `all` when absent.
    pub field: Option<UsdbSearchField>,
    /// Only songs in this language, one of the [`UsdbFacets`]' languages
    /// (a song listed as `English, German` is in both). Compared folded.
    pub language: Option<String>,
    /// Only songs of this genre, one of the [`UsdbFacets`]' genres.
    /// Compared folded.
    pub genre: Option<String>,
    /// Only songs from this decade, as its first year (`1980` is 1980 to
    /// 1989). Songs without a year are in no decade.
    pub decade: Option<u16>,
    /// Only songs whose text has Golden Notes, when `true`.
    pub golden: Option<bool>,
    /// Leaves out the songs the Library already has, when `true`.
    pub not_in_library: Option<bool>,
    /// The order of the results; `views` when absent.
    pub sort: Option<UsdbSort>,
    /// How many matches to skip, for the next page of results; 0 when
    /// absent.
    pub offset: Option<u32>,
}

/// Where the words of a USDB search must appear.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum UsdbSearchField {
    /// Each word in the artist, the title or the edition (any of them).
    #[default]
    All,
    Artist,
    Title,
    /// USDB's edition: the game, album or collection the text was made for.
    Edition,
}

/// How USDB search results are sorted. Ties go by views (or rating, for
/// views), then by USDB id.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum UsdbSort {
    /// Highest rating first.
    Rating,
    /// Most views first.
    #[default]
    Views,
    /// USDB's latest change first.
    Newest,
    /// By artist A to Z, then title.
    Artist,
    /// By title A to Z, then artist.
    Title,
    /// Newest year first; songs without a year last.
    Year,
}

/// Body of `GET /api/usdb/songs`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbSearchResults {
    /// At most [`USDB_SEARCH_LIMIT`] matches from `offset`, in the asked
    /// order.
    pub songs: Vec<UsdbSong>,
    /// How many mirrored songs match in all.
    pub total: u32,
    /// How many matches come before `songs`: the query's `offset`.
    pub offset: u32,
}

/// Body of `GET /api/usdb/facets`: what the Downloads page's filters offer,
/// most songs first (ties by name; decades newest first).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbFacets {
    pub languages: Vec<UsdbFacet>,
    pub genres: Vec<UsdbFacet>,
    pub decades: Vec<UsdbDecadeFacet>,
}

/// One language or genre, and how many matching songs have it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbFacet {
    /// As USDB writes it (the first spelling met); the value to send as
    /// the query's `language` or `genre`.
    pub name: String,
    pub count: u32,
}

/// One decade, and how many matching songs are from it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbDecadeFacet {
    /// Its first year, for example `1980`.
    pub decade: u16,
    pub count: u32,
}

/// One song of the USDB mirror, as a search result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbSong {
    pub usdb_id: u32,
    pub artist: String,
    pub title: String,
    pub genre: String,
    pub year: Option<u16>,
    pub edition: String,
    pub golden: bool,
    pub language: String,
    pub creator: String,
    /// 0 to 5, in halves.
    pub rating: f32,
    pub views: u32,
    /// A playable Song with this USDB id is in the Library now.
    pub in_library: bool,
    /// The cover's URL on this server (`/api/usdb/songs/{id}/cover`). It
    /// answers `404` when USDB has no cover: show the tile then.
    pub cover: String,
    /// The tile's colour when there is no cover: the one the Library picks
    /// for a Song with this USDB id.
    pub tile_colour: PaletteKey,
}

/// How many yt-dlp search hits the video picker offers at most.
pub const VIDEO_SEARCH_HITS: u32 = 5;

/// Body of `GET /api/usdb/songs/{id}/videos`: the video candidates for one
/// USDB song, in the order the picker shows them (the first is
/// preselected).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsdbVideoCandidates {
    pub usdb_id: u32,
    /// The Song's length from USDB's text (`#END`, else the end of its last
    /// Note), to set beside each candidate's duration; `null` when the text
    /// gives none.
    pub song_length_seconds: Option<f64>,
    /// The `#VIDEO` tags first: `a=` (with the `v=` video as its picture
    /// when the two differ), then `v=`. Then comment links (newest comment
    /// first) and yt-dlp search hits; without a tag, those whose length fits
    /// the text come first, shortest first (see [`VideoCandidate`]). A link
    /// already offered is not offered again. The first is the pick a
    /// Download without a `video_url` takes.
    pub candidates: Vec<VideoCandidate>,
    /// Why the yt-dlp search found nothing, when it failed (the other
    /// candidates are still offered).
    pub search_failure: Option<UserMessage>,
}

/// One video the admin can download a USDB song's audio and video from. Any
/// host yt-dlp supports.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VideoCandidate {
    /// Where the Song's audio comes from, and its video too unless
    /// `picture` is given.
    pub url: String,
    pub source: VideoSource,
    /// Already known for a search hit, and for a comment link when the
    /// text has no `#VIDEO` tag; otherwise ask
    /// `GET /api/usdb/video-details` for it.
    pub details: Option<VideoDetails>,
    /// Another video the picture comes from, for the `a=` tag when the
    /// text also has a different `v=` tag: the Song then plays `url`'s
    /// audio with this video, muted, shifted by `#VIDEOGAP`.
    pub picture: Option<VideoPicture>,
}

/// A video shown without its sound beside a Song's audio from another link
/// (`#VIDEO` with `#VIDEOGAP`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VideoPicture {
    /// An `http://` or `https://` link on any host yt-dlp supports.
    pub url: String,
    /// The text's `#VIDEOGAP` in milliseconds: the video's time is the
    /// audio's time plus this.
    pub gap_ms: i32,
}

/// Where a video candidate came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum VideoSource {
    /// The `a=` tag of the `#VIDEO` header in USDB's text: the audio the
    /// text was timed to.
    AudioTag,
    /// The `v=` tag of the `#VIDEO` header: the video that goes with the
    /// text, which is timed to its audio when there is no `a=` tag.
    VideoTag,
    /// A link in the song's USDB comments.
    Comment,
    /// A yt-dlp search hit for `Artist - Title`.
    Search,
}

/// What yt-dlp reads about a video.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VideoDetails {
    pub title: String,
    pub duration_seconds: Option<f64>,
    /// The thumbnail's URL on the video's host.
    pub thumbnail: Option<String>,
}

/// The URL query of `GET /api/usdb/video-details`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VideoDetailsQuery {
    /// An `http://` or `https://` link.
    pub url: String,
}

/// Body of `POST /api/downloads`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StartDownload {
    pub usdb_id: u32,
    /// The video picked in the video picker: an `http://` or `https://` link
    /// on any host yt-dlp supports. `None`: the first video candidate (the
    /// one the picker would preselect, with its picture), chosen when the
    /// Download runs; it fails with [`UserMessage::NoVideoFound`] when
    /// there is none.
    #[serde(default)]
    pub video_url: Option<String>,
    /// The picked candidate's picture, when it has one: its video is
    /// downloaded beside `video_url`'s audio. Ignored without `video_url`.
    #[serde(default)]
    pub picture: Option<VideoPicture>,
    /// The browser that starts the Download: its Phone id (every browser
    /// keeps one, the Stage computer's too), so that browser alone can offer
    /// "Add to Queue" once it is done.
    pub browser: PhoneId,
}

/// Answer of `POST /api/downloads`: the Download's job, whose progress and
/// end reach every browser as `JobChanged`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DownloadStarted {
    pub job_id: JobId,
}

/// Which USDB version of the text the Library holds for a USDB id
/// (`GET /api/usdb/songs/{id}/version`). v1 only records it, so offering a
/// newer USDB text can be built later.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum UsdbTextVersion {
    /// No Library Song has this USDB id.
    NotInLibrary,
    /// A Library Song has it, but OpenStar did not download it (it came
    /// from before OpenStar), so the version is not known.
    Unknown,
    /// OpenStar downloaded it: USDB's `lastchange` of the song then (Unix
    /// seconds; `None` when the mirror did not hold the song yet) and the
    /// SHA-256 of `song.txt` exactly as written, in lower-case hex.
    Known {
        #[ts(type = "number | null")]
        last_change: Option<i64>,
        txt_sha256: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_status_is_a_camel_case_code() {
        let status = UsdbStatus {
            state: UsdbState::CredentialsMissing,
        };
        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            r#"{"state":"credentialsMissing"}"#
        );
    }

    #[test]
    fn usdb_errors_are_codes_with_parameters() {
        assert_eq!(
            serde_json::to_string(&UserMessage::UsdbGaveUp { status: 503 }).unwrap(),
            r#"{"code":"usdbGaveUp","params":{"status":503}}"#
        );
        assert_eq!(
            serde_json::to_string(&UserMessage::UsdbUnreachable).unwrap(),
            r#"{"code":"usdbUnreachable"}"#
        );
    }
}
