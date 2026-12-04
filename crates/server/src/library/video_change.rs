//! A Video change: another video for a Song already in the Library.
//!
//! - **Candidates** (`GET /api/songs/{id}/videos`, not guarded): for a Song
//!   whose `metadata.json` has a USDB id, the same list a Download's picker
//!   shows (USDB's `#VIDEO` tags, comment links, then yt-dlp search hits);
//!   for any other Song, or when USDB cannot be asked, the search hits for
//!   its artist and title. `current` is `metadata.json`'s `video`.
//! - **Start** (`POST /api/songs/{id}/video`, guarded, writes the Library):
//!   queues a [`VideoChangeJob`] in the Downloads lane; refused while one of
//!   the same Song waits or runs.
//!
//! The job's steps, in order:
//!
//! 1. yt-dlp fetches the video as `video.mp4` into a temporary folder under
//!    `/appdata` (as a Download does: retries, the 403 fallback, a cancel
//!    kills yt-dlp and drops the folder); for a pick with a picture, the
//!    audio alone as `audio.m4a` and the picture's video alone as
//!    `video.mp4`;
//! 2. it waits while the Song plays on the Stage (a cancel still ends it);
//! 3. holding the scanner's `index_writes` lock, with the `.txt` on disk
//!    still the one the index loaded:
//!    - when one `.mp4` file serves as the Song's audio and video, the new
//!      video replaces it (renamed over it, so a reader sees the old file or
//!      the new one, never half);
//!    - otherwise the new video is written beside the `.txt` as `video.mp4`
//!      (`video-2.mp4`, … when that name is taken; older files are kept),
//!      and `#MP3`, `#AUDIO` (when the file has one) and `#VIDEO` are set to
//!      it;
//!    - a non-zero `#VIDEOGAP` is set to 0, since audio and video now come
//!      from one file;
//!    - for a pick with a picture, the picture takes the place of a `.mp4`
//!      that served as audio and video, else is written as `video.mp4`
//!      (`video-2.mp4`, ...); the audio is written as `audio.m4a`
//!      (`audio-2.m4a`, ...); `#MP3` and `#AUDIO` (when the file has one)
//!      are set to the audio, `#VIDEO` to the picture, and `#VIDEOGAP` to
//!      the picture's gap;
//!    - a `.txt` change keeps an Original first, as a Timing edit does;
//!    - an existing `metadata.json` gets the new link as its `video`, and
//!      the picture's link as its `picture` (or loses its `picture`);
//! 4. the `.txt` is read into the index again, and the media pass probes the
//!    new file; its loudness, conversion and Pitch track follow, since they
//!    are keyed by the file's size and mtime.
//!
//! The Song's `#GAP` is left alone: the new video's audio may start at
//! another moment, which Fit to the singing or the Timing editor puts right.
//!
//! A **picture-only** change (`POST /api/songs/{id}/picture`) keeps the
//! Song's audio. yt-dlp fetches the video with its sound as `video.mp4`;
//! [`super::picture_align`] lines that sound up with the start of the
//! Song's audio for the `#VIDEOGAP`. When it is not sure, the gap is the
//! USDB text's `#VIDEOGAP` if the video is the text's own `v=` video, else 0,
//! and the job says so ([`VideoChangeDetails::aligned`]). The swap writes
//! the video beside the `.txt` as `video.mp4` (`video-2.mp4`, ... when that
//! name is taken; older files are kept), sets `#VIDEO` to it and
//! `#VIDEOGAP` to the gap (keeping an Original), and records the link as
//! `metadata.json`'s `picture`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use openstar_protocol::UserMessage;
use openstar_protocol::jobs::{JobKind, JobState, VideoChangeDetails};
use openstar_protocol::library::{
    ChangePicture, ChangeVideo, SongId, SongVideoCandidates, VideoChangeStarted,
};
use openstar_protocol::party::PhoneId;
use openstar_protocol::usdb::VideoPicture;
use serde::{Deserialize, Serialize};

use super::timing::{self, Refused};
use super::{NewSongFolder, Scanner, identity, index};
use crate::AppState;
use crate::jobs::{JobContext, JobParams};
use crate::txt::{FileHeader, Operation};

/// The percentage once the video is fetched (and, for a picture, lined
/// up); the swap fills the rest.
const FETCHED: u8 = 90;

/// The percentage a picture's fetch ends at; lining it up fills the span
/// to [`FETCHED`].
const PICTURE_FETCHED: u8 = 80;

/// How often the job looks again whether the Song still plays.
const PLAYING_POLL: Duration = Duration::from_secs(2);

use crate::usdb::download::Fetch;

/// Held from the "already changing?" check until the job is queued.
static STARTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A stored Video change job's parameters.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoChangeJob {
    pub song: SongId,
    /// An `http(s)://` link.
    pub video_url: String,
    /// The picked video's picture, when its video comes from another link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<VideoPicture>,
    /// Only the picture changes: `video_url` is shown, the audio stays.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub picture_only: bool,
    /// The browser that started it (its Phone id).
    pub browser: PhoneId,
}

/// What the swap puts in place.
#[derive(Debug, Clone)]
enum Change {
    /// The Song's audio and video, from `url` (and its picture's video).
    Media {
        url: String,
        picture: Option<VideoPicture>,
    },
    /// The Song's picture alone, from `url`, at `gap_ms`.
    Picture { url: String, gap_ms: i32 },
}

fn server_error(error: impl std::fmt::Debug, what: &str) -> UserMessage {
    tracing::error!(?error, "{what}");
    UserMessage::ServerError
}

impl VideoChangeJob {
    /// What browsers are shown about it.
    pub(crate) fn details(&self) -> VideoChangeDetails {
        VideoChangeDetails {
            song: self.song,
            video_url: self.video_url.clone(),
            browser: self.browser.clone(),
            picture_only: self.picture_only,
            aligned: None,
        }
    }

    pub(crate) async fn run(self, ctx: &mut JobContext) -> Result<(), UserMessage> {
        let ctx = &*ctx;
        let Some(usdb) = ctx.usdb.clone() else {
            return Err(UserMessage::ServerError);
        };
        let scanner = usdb.scanner().await;
        // 1. The video, into a temporary folder a cancel drops.
        let folder = tokio::task::spawn_blocking({
            let scanner = scanner.clone();
            move || scanner.new_song_folder()
        })
        .await
        .map_err(|e| server_error(e, "creating a Video change's temporary folder"))?
        .map_err(|e| server_error(e, "creating a Video change's temporary folder"))?;
        let change = if self.picture_only {
            crate::usdb::download::fetch_media(
                ctx,
                &usdb,
                folder.path(),
                &self.video_url,
                Fetch::AudioAndVideo,
                (0, PICTURE_FETCHED),
            )
            .await?;
            ctx.progress.report(PICTURE_FETCHED);
            let gap_ms = self.line_up(ctx, &usdb, &scanner, &folder).await?;
            Change::Picture {
                url: self.video_url.clone(),
                gap_ms,
            }
        } else {
            crate::usdb::download::fetch_pick(
                ctx,
                &usdb,
                folder.path(),
                &self.video_url,
                self.picture.as_ref(),
                (0, FETCHED),
            )
            .await?;
            Change::Media {
                url: self.video_url.clone(),
                picture: self.picture.clone(),
            }
        };
        ctx.progress.report(FETCHED);

        // 2. Not while the Song plays: its media is read as it plays.
        loop {
            if ctx.slot.is_cancelled() {
                return Err(UserMessage::JobCancelled);
            }
            if !ctx.env.live.song_playing(self.song).await {
                // 3. The swap; past this point a cancel waits for the end.
                match scanner
                    .change_video(self.song, &folder, &change, &ctx.env.live)
                    .await
                {
                    Err(Swap::Playing) => {}
                    Err(Swap::Refused(message)) => return Err(message),
                    Ok(()) => {
                        ctx.progress.report(100);
                        return Ok(());
                    }
                }
            }
            tokio::select! {
                biased;
                () = ctx.slot.cancelled() => return Err(UserMessage::JobCancelled),
                () = tokio::time::sleep(PLAYING_POLL) => {}
            }
        }
    }
}

impl VideoChangeJob {
    /// Step 1 of a picture-only change, after the fetch: the gap that lines
    /// the fetched video up with the Song's audio, or the fallback (see the
    /// module docs). Reports whether it lined up.
    async fn line_up(
        &self,
        ctx: &JobContext,
        usdb: &crate::jobs::UsdbEnv,
        scanner: &Scanner,
        folder: &NewSongFolder,
    ) -> Result<i32, UserMessage> {
        use super::picture_align::{MAX_GAP_SECONDS, WINDOW_SECONDS, align, decode};

        let audio = scanner
            .audio_file(self.song)
            .await
            .map_err(|e| server_error(e, "finding a Song's audio to line a picture up"))?
            .ok_or(UserMessage::SongNotInLibrary)?;
        let audio = decode(&ctx.slot, &audio, WINDOW_SECONDS).await?;
        let video = decode(
            &ctx.slot,
            &folder.path().join(Fetch::AudioAndVideo.file()),
            WINDOW_SECONDS + MAX_GAP_SECONDS,
        )
        .await?;
        let found = tokio::task::spawn_blocking(move || align(&audio, &video))
            .await
            .map_err(|e| server_error(e, "lining a picture up"))?;
        let gap_ms = match found {
            Some(found) if found.sure => {
                tracing::info!(
                    song = self.song.0,
                    gap = found.gap_seconds,
                    "a picture lined up"
                );
                ctx.progress.report_aligned(true).await;
                #[expect(clippy::cast_possible_truncation, reason = "within ±120 s")]
                let ms = (found.gap_seconds * 1000.0).round() as i32;
                return Ok(ms);
            }
            _ => {
                tracing::info!(song = self.song.0, ?found, "a picture did not line up");
                self.text_gap_ms(usdb, scanner).await
            }
        };
        ctx.progress.report_aligned(false).await;
        Ok(gap_ms)
    }

    /// The USDB text's `#VIDEOGAP` in milliseconds when the picture is the
    /// text's own `v=` video, else 0.
    async fn text_gap_ms(&self, usdb: &crate::jobs::UsdbEnv, scanner: &Scanner) -> i32 {
        use crate::usdb::detail::normalise_video_link;

        let Ok(Some(txt)) = scanner.txt_file(self.song).await else {
            return 0;
        };
        let Some(usdb_id) = tokio::task::spawn_blocking(move || metadata(&txt).usdb_id)
            .await
            .ok()
            .flatten()
        else {
            return 0;
        };
        let Ok(page) = usdb.usdb.song_text_page(usdb_id).await else {
            return 0;
        };
        let Ok(text) = crate::usdb::parse_gettxt(&page) else {
            return 0;
        };
        let wanted = normalise_video_link(&self.video_url);
        if crate::usdb::video_tags(&text)
            .video
            .as_deref()
            .map(normalise_video_link)
            != Some(wanted)
        {
            return 0;
        }
        crate::txt::parse(text.as_bytes(), "")
            .ok()
            .map_or(0, |file| crate::usdb::videos::gap_ms_of(&file))
    }
}

/// Why a swap did not happen.
#[derive(Debug)]
enum Swap {
    /// The Song started playing meanwhile: wait and try again.
    Playing,
    Refused(UserMessage),
}

impl From<Refused> for Swap {
    fn from(refused: Refused) -> Self {
        Swap::Refused(match refused {
            Refused::NotFound => UserMessage::SongNotInLibrary,
            Refused::FileChanged => UserMessage::SongFileChanged,
            Refused::Playing => return Swap::Playing,
            Refused::Failed(error) => server_error(error, "changing a Song's video"),
            other => server_error(other, "changing a Song's video"),
        })
    }
}

impl<E: Into<anyhow::Error>> From<E> for Swap {
    fn from(error: E) -> Self {
        Swap::Refused(server_error(error.into(), "changing a Song's video"))
    }
}

/// Where the new media goes, and what the `.txt` needs for it.
#[derive(Debug, PartialEq)]
struct Plan {
    /// The file the fetched `video.mp4` becomes, relative to the Song's
    /// folder.
    file: String,
    /// The file the fetched `audio.m4a` becomes, for a pick with a picture.
    audio: Option<String>,
    operations: Vec<Operation>,
}

/// The first of `stem.ext`, `stem-2.ext`, ... that is not `taken`.
fn free_name(stem: &str, ext: &str, taken: impl Fn(&str) -> bool) -> String {
    (1u32..)
        .map(|n| {
            if n == 1 {
                format!("{stem}.{ext}")
            } else {
                format!("{stem}-{n}.{ext}")
            }
        })
        .find(|name| !taken(name))
        .expect("a free name is found")
}

/// Decides where the new media goes for a `.txt` whose audio and video
/// resolve to `audio` and `video` (file names in the Song's folder, `None`
/// when there is none), given which names the folder holds already.
/// `picture_gap_ms` is the picture's gap for a pick with a picture.
fn plan(
    headers: &openstar_protocol::song::SongHeaders,
    audio: Option<&str>,
    video: Option<&str>,
    picture_gap_ms: Option<i32>,
    taken: impl Fn(&str) -> bool,
) -> Plan {
    let mut operations = Vec::new();
    let gap = picture_gap_ms.map_or(0.0, |ms| f64::from(ms) / 1000.0);
    if headers.video_gap_seconds.unwrap_or(0.0) != gap {
        operations.push(Operation::SetVideoGap { seconds: gap });
    }
    let one_mp4 = match (audio, video) {
        (Some(audio), Some(video))
            if audio == video
                && Path::new(audio)
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4")) =>
        {
            Some(audio.to_owned())
        }
        _ => None,
    };
    if picture_gap_ms.is_none()
        && let Some(file) = one_mp4
    {
        return Plan {
            file,
            audio: None,
            operations,
        };
    }
    let file = one_mp4.unwrap_or_else(|| free_name("video", "mp4", &taken));
    let audio_file = picture_gap_ms.map(|_| free_name("audio", "m4a", &taken));
    let sound = audio_file.clone().unwrap_or_else(|| file.clone());
    operations.push(Operation::SetFileHeader {
        header: FileHeader::Mp3,
        name: sound.clone(),
    });
    if headers.audio.is_some() {
        operations.push(Operation::SetFileHeader {
            header: FileHeader::Audio,
            name: sound,
        });
    }
    operations.push(Operation::SetFileHeader {
        header: FileHeader::Video,
        name: file.clone(),
    });
    Plan {
        file,
        audio: audio_file,
        operations,
    }
}

/// Decides where a new picture goes: a new file beside the `.txt` (never
/// one the folder holds already), which `#VIDEO` names, at `gap_ms`.
fn plan_picture(
    headers: &openstar_protocol::song::SongHeaders,
    gap_ms: i32,
    taken: impl Fn(&str) -> bool,
) -> Plan {
    let mut operations = Vec::new();
    let gap = f64::from(gap_ms) / 1000.0;
    if headers.video_gap_seconds.unwrap_or(0.0) != gap {
        operations.push(Operation::SetVideoGap { seconds: gap });
    }
    let file = free_name("video", "mp4", taken);
    operations.push(Operation::SetFileHeader {
        header: FileHeader::Video,
        name: file.clone(),
    });
    Plan {
        file,
        audio: None,
        operations,
    }
}

/// The name of `path` (relative to the Library) when it lies directly in
/// the folder `folder` (relative too), else `None`.
fn in_folder(path: Option<String>, folder: &Path) -> Option<String> {
    let path = PathBuf::from(path?);
    (path.parent()? == folder).then(|| path.file_name()?.to_str().map(str::to_owned))?
}

impl Scanner {
    /// The Song's `.txt`, absolute; `None` when no parsed `.txt` has the id.
    async fn txt_file(&self, id: SongId) -> anyhow::Result<Option<PathBuf>> {
        let loaded = self
            .inner
            .db
            .call(move |conn| index::loaded(conn, id))
            .await?;
        Ok(loaded.map(|loaded| self.inner.songs_dir.join(loaded.path)))
    }

    /// The Song's audio file, absolute; `None` when it has none.
    async fn audio_file(&self, id: SongId) -> anyhow::Result<Option<PathBuf>> {
        let audio = self
            .inner
            .db
            .call(move |conn| index::media_path(conn, id, index::MediaRole::Audio))
            .await?;
        Ok(audio.map(|audio| self.inner.songs_dir.join(audio)))
    }

    /// Step 3 of the job (see the module docs).
    async fn change_video(
        &self,
        id: SongId,
        folder: &NewSongFolder,
        change: &Change,
        live: &crate::live::LiveHandle,
    ) -> Result<(), Swap> {
        let _writes = self.inner.index_writes.lock().await;
        let on_disk = timing::load(self, id).await?;
        if live.song_playing(id).await {
            return Err(Swap::Playing);
        }
        let (audio, video) = self
            .inner
            .db
            .call(move |conn| {
                Ok::<_, rusqlite::Error>((
                    index::media_path(conn, id, index::MediaRole::Audio)?,
                    index::media_path(conn, id, index::MediaRole::Video)?,
                ))
            })
            .await?;
        let song_folder = Path::new(&on_disk.path)
            .parent()
            .unwrap_or(Path::new(""))
            .to_owned();
        let absolute_folder = self.inner.songs_dir.join(&song_folder);
        let taken = |name: &str| std::fs::symlink_metadata(absolute_folder.join(name)).is_ok();
        let headers = &on_disk.parsed.song.headers;
        let plan = match change {
            Change::Media { picture, .. } => plan(
                headers,
                in_folder(audio, &song_folder).as_deref(),
                in_folder(video, &song_folder).as_deref(),
                picture.as_ref().map(|picture| picture.gap_ms),
                taken,
            ),
            Change::Picture { gap_ms, .. } => plan_picture(headers, *gap_ms, taken),
        };
        let written = if plan.operations.is_empty() {
            None
        } else {
            Some(
                crate::txt::write(&on_disk.parsed, &plan.operations)
                    .map_err(|error| anyhow::anyhow!("writing a Video change: {error:?}"))?,
            )
        };

        let mut moves = vec![(
            folder.path().join(Fetch::AudioAndVideo.file()),
            absolute_folder.join(&plan.file),
        )];
        if let Some(audio) = &plan.audio {
            moves.insert(
                0,
                (
                    folder.path().join(Fetch::Audio.file()),
                    absolute_folder.join(audio),
                ),
            );
        }
        let record = match change {
            Change::Media { url, picture } => Record::Media {
                url: url.clone(),
                picture: picture.as_ref().map(|picture| picture.url.clone()),
            },
            Change::Picture { url, .. } => Record::Picture { url: url.clone() },
        };
        let txt_path = on_disk.path.clone();
        tokio::task::spawn_blocking(move || -> Result<(), Swap> {
            for (source, target) in &moves {
                move_media(source, target)?;
            }
            if let Some(written) = &written {
                timing::write_edit(&on_disk, &written.bytes)?;
            }
            record_video(&on_disk.file, &record)?;
            Ok(())
        })
        .await??;
        tracing::info!(path = %txt_path, file = %plan.file, "a Song's video was changed");
        self.reindex(txt_path).await?;
        tokio::spawn(std::sync::Arc::clone(&self.inner).media_pass());
        Ok(())
    }
}

/// Puts `source` (in `/appdata`) in place of `target` in the Library: moved
/// or copied to a temporary name beside `target` first, then renamed over
/// it, so `target` is always the old file or the new one.
fn move_media(source: &Path, target: &Path) -> std::io::Result<()> {
    let temp = timing::temp_path(target);
    let moved = match std::fs::rename(source, &temp) {
        Err(error) if error.kind() == std::io::ErrorKind::CrossesDevices => {
            std::fs::copy(source, &temp).and_then(|_| std::fs::File::open(&temp)?.sync_all())
        }
        other => other,
    };
    let renamed = moved.and_then(|()| std::fs::rename(&temp, target));
    if let Err(error) = renamed {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    timing::sync_folder(target);
    Ok(())
}

/// What a change records in `metadata.json`.
#[derive(Debug)]
enum Record {
    /// `video`, and `picture` (or none).
    Media {
        url: String,
        picture: Option<String>,
    },
    /// `picture` alone; `video` stays.
    Picture { url: String },
}

/// Records a change in the `metadata.json` beside `txt`, when there is one
/// that is a JSON object; any other file is left alone.
fn record_video(txt: &Path, record: &Record) -> std::io::Result<()> {
    let path = txt.with_file_name(identity::METADATA_FILE);
    let Ok(bytes) = std::fs::read(&path) else {
        return Ok(());
    };
    let Ok(serde_json::Value::Object(mut fields)) = serde_json::from_slice(&bytes) else {
        tracing::warn!(path = %path.display(), "a metadata.json that is not an object: not changed");
        return Ok(());
    };
    let (video, picture) = match record {
        Record::Media { url, picture } => (Some(url), picture.as_ref()),
        Record::Picture { url } => (None, Some(url)),
    };
    if let Some(video) = video {
        fields.insert("video".to_owned(), serde_json::Value::String(video.clone()));
    }
    match picture {
        Some(url) => {
            fields.insert("picture".to_owned(), serde_json::Value::String(url.clone()));
        }
        None => {
            fields.remove("picture");
        }
    }
    let new = serde_json::Value::Object(fields).to_string();
    timing::replace_atomically(&path, new.as_bytes())
}

/// What `metadata.json` beside `txt` says, as far as it has it.
#[derive(Debug, Default)]
struct Metadata {
    video: Option<String>,
    picture: Option<String>,
    usdb_id: Option<u32>,
}

/// `metadata.json`'s `video`, `picture` and USDB id beside `txt`.
fn metadata(txt: &Path) -> Metadata {
    let Ok(bytes) = std::fs::read(txt.with_file_name(identity::METADATA_FILE)) else {
        return Metadata::default();
    };
    let value = serde_json::from_slice::<serde_json::Value>(&bytes).ok();
    let field = |key: &str| {
        value
            .as_ref()
            .and_then(|value| value.get(key)?.as_str().map(str::to_owned))
    };
    Metadata {
        video: field("video"),
        picture: field("picture"),
        usdb_id: identity::usdb_id(&bytes).ok().flatten(),
    }
}

/// Whether `url` may be handed to yt-dlp: only `http://` and `https://`
/// links, so nothing is ever read as an option or a local file.
fn is_web_link(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    url == url.trim() && (lower.starts_with("https://") || lower.starts_with("http://"))
}

fn refused(status: StatusCode, message: UserMessage) -> Response {
    (status, Json(message)).into_response()
}

/// The `.txt` of Song `id`: its absolute path and bytes, `None` when no
/// parsed `.txt` has that id.
async fn song_txt(state: &AppState, id: SongId) -> anyhow::Result<Option<(PathBuf, Vec<u8>)>> {
    let Some(loaded) = state.db.call(move |conn| index::loaded(conn, id)).await? else {
        return Ok(None);
    };
    let file = state.config.songs_dir.join(&loaded.path);
    let read = file.clone();
    let bytes = tokio::task::spawn_blocking(move || std::fs::read(read)).await??;
    Ok(Some((file, bytes)))
}

/// `GET /api/songs/{id}/videos`: [`SongVideoCandidates`].
pub(crate) async fn candidates(
    State(state): State<AppState>,
    UrlPath(id): UrlPath<u32>,
) -> Response {
    let id = SongId(id);
    let (file, bytes) = match song_txt(&state, id).await {
        Ok(Some(found)) => found,
        Ok(None) => return refused(StatusCode::NOT_FOUND, UserMessage::SongNotInLibrary),
        Err(error) => {
            tracing::error!(?error, "reading a Song for its video candidates");
            return refused(StatusCode::INTERNAL_SERVER_ERROR, UserMessage::ServerError);
        }
    };
    let Ok(parsed) = crate::txt::parse(&bytes, "") else {
        return refused(StatusCode::NOT_FOUND, UserMessage::SongNotInLibrary);
    };
    let Metadata {
        video: current,
        picture: current_picture,
        usdb_id,
    } = tokio::task::spawn_blocking(move || metadata(&file))
        .await
        .unwrap_or_default();
    let song_length_seconds = crate::usdb::videos::song_length_of(&parsed);
    let headers = &parsed.song.headers;

    let from_usdb = match usdb_id {
        Some(usdb_id) => Some(crate::usdb::videos::picker(&state, usdb_id).await),
        None => None,
    };
    let (candidates, search_failure) = match from_usdb {
        Some(Ok(found)) => (found.candidates, found.search_failure),
        failed => {
            let usdb_failure = failed.and_then(Result::err);
            let query = format!("{} - {}", headers.artist.trim(), headers.title.trim());
            match state.video_lookups.search(&query).await {
                Ok(hits) => (
                    crate::usdb::videos::candidates(crate::usdb::videos::Sources {
                        hits,
                        song_length: song_length_seconds,
                        ..crate::usdb::videos::Sources::default()
                    }),
                    usdb_failure,
                ),
                Err(message) => (Vec::new(), Some(message)),
            }
        }
    };
    Json(SongVideoCandidates {
        song: id,
        current,
        current_picture,
        song_length_seconds,
        candidates,
        search_failure,
    })
    .into_response()
}

/// `POST /api/songs/{id}/video` (guarded, writes the Library): queues a
/// Video change, answers [`VideoChangeStarted`].
pub(crate) async fn start(
    State(state): State<AppState>,
    UrlPath(id): UrlPath<u32>,
    Json(body): Json<ChangeVideo>,
) -> Response {
    let job = VideoChangeJob {
        song: SongId(id),
        video_url: body.video_url,
        picture: body.picture,
        picture_only: false,
        browser: body.browser,
    };
    queue(&state, job).await
}

/// `POST /api/songs/{id}/picture` (guarded, writes the Library): queues a
/// picture-only Video change, answers [`VideoChangeStarted`].
pub(crate) async fn start_picture(
    State(state): State<AppState>,
    UrlPath(id): UrlPath<u32>,
    Json(body): Json<ChangePicture>,
) -> Response {
    let job = VideoChangeJob {
        song: SongId(id),
        video_url: body.video_url,
        picture: None,
        picture_only: true,
        browser: body.browser,
    };
    queue(&state, job).await
}

/// Queues `job` unless its links are not web links, its Song is not in the
/// Library, or a change of that Song already waits or runs.
async fn queue(state: &AppState, job: VideoChangeJob) -> Response {
    let id = job.song;
    let picture_url = job.picture.as_ref().map(|picture| picture.url.as_str());
    if !is_web_link(&job.video_url) || picture_url.is_some_and(|url| !is_web_link(url)) {
        return refused(StatusCode::BAD_REQUEST, UserMessage::InvalidMessage);
    }
    match state.db.call(move |conn| index::loaded(conn, id)).await {
        Ok(Some(_)) => {}
        Ok(None) => return refused(StatusCode::NOT_FOUND, UserMessage::SongNotInLibrary),
        Err(error) => {
            tracing::error!(?error, "finding a Song to change its video");
            return refused(StatusCode::INTERNAL_SERVER_ERROR, UserMessage::ServerError);
        }
    }
    let _starting = STARTING.lock().await;
    let Some(jobs) = state.jobs.list().await else {
        return refused(StatusCode::SERVICE_UNAVAILABLE, UserMessage::ServerError);
    };
    let changing = jobs.iter().any(|job| {
        job.kind == JobKind::VideoChange
            && matches!(job.state, JobState::Queued | JobState::Running { .. })
            && job
                .video_change
                .as_ref()
                .is_some_and(|details| details.song == id)
    });
    if changing {
        return refused(StatusCode::CONFLICT, UserMessage::SongVideoChanging);
    }
    let picture_only = job.picture_only;
    match state.jobs.enqueue(JobParams::VideoChange(job)).await {
        Ok(job_id) => {
            tracing::info!(
                song = id.0,
                job = job_id.0,
                picture_only,
                "a Video change is queued"
            );
            Json(VideoChangeStarted { job_id }).into_response()
        }
        Err(error) => {
            tracing::error!(?error, "queueing a Video change");
            refused(StatusCode::INTERNAL_SERVER_ERROR, UserMessage::ServerError)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(text: &str) -> openstar_protocol::song::SongHeaders {
        crate::txt::parse(text.as_bytes(), "").unwrap().song.headers
    }

    const SONG: &str =
        "#ARTIST:A\n#TITLE:T\n#MP3:video.mp4\n#VIDEO:video.mp4\n#BPM:100\n#GAP:0\n: 0 1 0 la\nE\n";

    #[test]
    fn one_mp4_for_audio_and_video_is_replaced_in_place() {
        let plan = plan(
            &headers(SONG),
            Some("video.mp4"),
            Some("video.mp4"),
            None,
            |_| true,
        );
        assert_eq!(
            plan,
            Plan {
                file: "video.mp4".to_owned(),
                audio: None,
                operations: Vec::new(),
            }
        );
    }

    #[test]
    fn a_video_gap_is_set_to_zero() {
        let text = SONG.replace("#BPM", "#VIDEOGAP:1.5\n#BPM");
        let plan = plan(
            &headers(&text),
            Some("video.mp4"),
            Some("video.mp4"),
            None,
            |_| true,
        );
        assert_eq!(plan.operations, [Operation::SetVideoGap { seconds: 0.0 }]);
    }

    #[test]
    fn separate_files_get_a_new_video_named_by_every_media_header() {
        let text = "#VERSION:1.1.0\n#ARTIST:A\n#TITLE:T\n#AUDIO:song.mp3\n#MP3:song.mp3\n#VIDEO:clip.avi\n#BPM:100\n#GAP:0\n: 0 1 0 la\nE\n";
        let plan = plan(
            &headers(text),
            Some("song.mp3"),
            Some("clip.avi"),
            None,
            |name| name == "video.mp4",
        );
        assert_eq!(plan.file, "video-2.mp4");
        let set = |header| Operation::SetFileHeader {
            header,
            name: "video-2.mp4".to_owned(),
        };
        assert_eq!(
            plan.operations,
            [
                set(FileHeader::Mp3),
                set(FileHeader::Audio),
                set(FileHeader::Video)
            ]
        );
    }

    #[test]
    fn a_song_without_audio_gets_one() {
        let plan = plan(&headers(SONG), None, None, None, |_| false);
        assert_eq!(plan.file, "video.mp4");
        assert_eq!(plan.operations.len(), 2, "#MP3 and #VIDEO, no #AUDIO");
    }

    #[test]
    fn a_picture_takes_the_place_of_one_mp4_beside_a_new_audio_at_its_gap() {
        let text = "#VERSION:1.1.0\n#ARTIST:A\n#TITLE:T\n#AUDIO:video.mp4\n#MP3:video.mp4\n#VIDEO:video.mp4\n#BPM:100\n#GAP:0\n: 0 1 0 la\nE\n";
        let plan = plan(
            &headers(text),
            Some("video.mp4"),
            Some("video.mp4"),
            Some(3650),
            |name| name == "video.mp4" || name == "audio.m4a",
        );
        let set = |header, name: &str| Operation::SetFileHeader {
            header,
            name: name.to_owned(),
        };
        assert_eq!(
            plan,
            Plan {
                file: "video.mp4".to_owned(),
                audio: Some("audio-2.m4a".to_owned()),
                operations: vec![
                    Operation::SetVideoGap { seconds: 3.65 },
                    set(FileHeader::Mp3, "audio-2.m4a"),
                    set(FileHeader::Audio, "audio-2.m4a"),
                    set(FileHeader::Video, "video.mp4"),
                ],
            }
        );
    }

    #[test]
    fn a_picture_beside_separate_files_gets_new_names_and_keeps_an_equal_gap() {
        let text = SONG
            .replace("#MP3:video.mp4", "#MP3:song.mp3")
            .replace("#BPM", "#VIDEOGAP:-1.5\n#BPM");
        let plan = plan(
            &headers(&text),
            Some("song.mp3"),
            Some("video.mp4"),
            Some(-1500),
            |name| name == "video.mp4",
        );
        assert_eq!(plan.file, "video-2.mp4");
        assert_eq!(plan.audio.as_deref(), Some("audio.m4a"));
        assert!(
            !plan
                .operations
                .iter()
                .any(|op| matches!(op, Operation::SetVideoGap { .. })),
            "the gap is already the picture's"
        );
    }

    #[test]
    fn only_files_directly_in_the_folder_count() {
        let folder = Path::new("Artist - Title");
        assert_eq!(
            in_folder(Some("Artist - Title/video.mp4".to_owned()), folder).as_deref(),
            Some("video.mp4")
        );
        assert_eq!(
            in_folder(Some("Artist - Title/media/video.mp4".to_owned()), folder),
            None
        );
        assert_eq!(in_folder(None, folder), None);
    }
}
