//! Background jobs as browsers see them: `GET /api/jobs` and
//! [`ServerMessage::JobChanged`](crate::ServerMessage::JobChanged).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::UserMessage;
use crate::library::SongId;
use crate::party::PhoneId;

/// Names one background job while it is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobId(#[ts(type = "number")] pub i64);

/// What a job does. Each area adds its own kinds (Downloads, media
/// conversions, Song loudness measurements, the Pitch track).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum JobKind {
    /// A harmless child process that proves the runner. Only tests start it.
    Test,
    /// Converts a media file the Stage cannot play into an H.264 + AAC MP4
    /// (an AAC MP4 for audio only) in the appdata cache.
    Conversion,
    /// Measures a Song's loudness (EBU R128 integrated, in LUFS) over its
    /// original audio file.
    Loudness,
    /// Computes a Song's Pitch track over its original audio file, one at a
    /// time at low priority, for Auto-fit and the Timing editor.
    PitchTrack,
    /// Reads USDB's whole song list into the mirror and drops the songs USDB
    /// no longer has: the first fill, the weekly full refetch and one started
    /// by hand.
    UsdbMirrorRefetch,
    /// Reads USDB's song list newest change first into the mirror, until the
    /// first song older than the newest one already mirrored.
    UsdbMirrorUpdate,
    /// A Download: a USDB song's text and cover, and the chosen video with
    /// yt-dlp, written into a temporary folder and moved into the Library
    /// as a new Song.
    Download,
    /// A Video change: another video fetched with yt-dlp for a Song already
    /// in the Library, which then takes its audio and video from it.
    VideoChange,
    /// Making a Song: a video fetched with yt-dlp, its lyrics and Notes
    /// written by the Song maker, moved into the Library as a new Song.
    MakeSong,
}

/// Where a job stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum JobState {
    /// Waiting for a free slot in its lane.
    Queued,
    /// Running; `percent` once the job has said how far it is.
    Running {
        percent: Option<u8>,
    },
    Done,
    /// Ended without its result, for `reason`.
    Failed {
        reason: UserMessage,
    },
}

/// One background job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Job {
    pub id: JobId,
    pub kind: JobKind,
    pub state: JobState,
    /// When it ended, in milliseconds since the Unix epoch. `None` while it
    /// waits or runs, and for a job that ended before OpenStar kept this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub ended_ms: Option<i64>,
    /// What a Download fetches, and how fast while yt-dlp runs. Only on
    /// Download jobs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub download: Option<DownloadDetails>,
    /// Which Song a Video change is for, and from which video. Only on
    /// Video change jobs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub video_change: Option<VideoChangeDetails>,
    /// Which Song is being made, and from which video. Only on Make song
    /// jobs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub make_song: Option<MakeSongDetails>,
}

/// A Make song job's details, for the Downloads list and the browser that
/// started it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MakeSongDetails {
    pub artist: String,
    pub title: String,
    pub video_url: String,
    /// The browser that started it.
    pub browser: PhoneId,
    /// What it is doing while it runs; `None` before and after.
    pub step: Option<MakeSongStep>,
    /// The new Song, once the job is done and the Song is in the Library
    /// index, as [`DownloadDetails::song`].
    pub song: Option<SongId>,
}

/// The steps of making a Song, in order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MakeSongStep {
    /// Fetching the video.
    Fetching,
    /// The Song maker listens and writes the lyrics and Notes.
    Listening,
}

/// A Video change job's details.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VideoChangeDetails {
    pub song: SongId,
    /// The chosen video.
    pub video_url: String,
    /// The browser that started it.
    pub browser: PhoneId,
    /// Only the picture changes (`POST /api/songs/{id}/picture`): the
    /// Song keeps its audio.
    pub picture_only: bool,
    /// For a picture-only change once it is done: whether the new picture
    /// was lined up with the Song's audio by its sound (`true`), or could
    /// not be and starts at the text's `#VIDEOGAP` for its own video, else 0
    /// (`false`). `None` before, for other changes, and after a restart.
    pub aligned: Option<bool>,
}

/// A Download job's details, for the Downloads list and the browser that
/// started it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DownloadDetails {
    pub usdb_id: u32,
    /// The song's artist and title as the USDB mirror held them when the
    /// Download started; `None` when the mirror did not hold the song.
    pub artist: Option<String>,
    pub title: Option<String>,
    /// The browser that started it.
    pub browser: PhoneId,
    /// How fast yt-dlp is fetching the video, while it runs; `None` before
    /// and after.
    pub rate: Option<DownloadRate>,
    /// The new Song, once the Download is done and the Song is in the
    /// Library index; the browser that started it offers "Add to Queue" for
    /// it. `None` before, and for a failed or cancelled Download.
    pub song: Option<SongId>,
}

/// yt-dlp's last progress report for a running Download.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DownloadRate {
    /// `None` while yt-dlp does not know it yet.
    #[ts(type = "number | null")]
    pub bytes_per_second: Option<u64>,
    /// Seconds until the file being fetched is complete, when known.
    pub eta_seconds: Option<u32>,
}

/// Body of `GET /api/jobs`: every kept job, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct JobList {
    pub jobs: Vec<Job>,
}
