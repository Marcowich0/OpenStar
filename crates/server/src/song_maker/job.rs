//! The Make song job. Its steps, in order:
//!
//! 1. what yt-dlp reads about the video: one longer than
//!    [`MAX_MADE_SONG_MINUTES`] is refused;
//! 2. the video as `video.mp4`, fetched as a Download's is, and its
//!    thumbnail, cut square, as `cover.jpg` (a Song without a cover is still
//!    a Song, so a failure here ends nothing);
//! 3. its sound to the Song maker, which answers with the text, and
//!    `song.txt` and `metadata.json` (`{"video": "<the URL>"}`, no `apiId`:
//!    it is no USDB song);
//! 4. the artist and title checked again, then the folder moved into the
//!    Library, where the Song is at once.
//!
//! As with a Download, a failure or a cancel before the move drops the
//! temporary folder and nothing else, and a restart starts it again.

use std::path::Path;

use openstar_protocol::UserMessage;
use openstar_protocol::jobs::{MakeSongDetails, MakeSongStep};
use openstar_protocol::party::PhoneId;
use openstar_protocol::song_maker::MAX_MADE_SONG_MINUTES;
use serde::{Deserialize, Serialize};

use super::search::too_long;
use super::text::{Headers, song_txt};
use crate::db::Database;
use crate::jobs::{JobContext, UsdbEnv};
use crate::library::{NewSongFolder, normalise};
use crate::usdb::download::{Fetch, MOVING_IN, fetch_media, unless_cancelled};

/// The job's percentage once the video is there, and once the text is.
const VIDEO_DONE: u8 = 25;
const TEXT_DONE: u8 = 98;

/// The sound sent to the Song maker, in the temporary folder until it is
/// read. FLAC, so no codec delay shifts the Notes against the video.
const SOUND_FILE: &str = "sound.flac";
const THUMBNAIL_STEM: &str = "thumbnail";
const COVER_FILE: &str = "cover.jpg";
const COVER_SIZE: u32 = 640;
/// The square in the middle. YouTube's 4:3 thumbnails are 16:9 pictures
/// between black bars, an eighth of the height each: those are cut off.
const COVER_CROP: &str = "crop='min(iw,ih*if(between(iw/ih,1.3,1.4),0.75,1))':ow";

/// A stored Make song job's parameters.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MakeSongJob {
    pub video_url: String,
    pub artist: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// The browser that started it (its Phone id).
    pub browser: PhoneId,
}

fn server_error(error: impl std::fmt::Debug, what: &str) -> UserMessage {
    tracing::error!(?error, "{what}");
    UserMessage::ServerError
}

/// Whether the Library has a playable Song of this artist and title, from
/// USDB or not, whatever their case and spacing.
pub(super) async fn in_library(
    db: &Database,
    artist: &str,
    title: &str,
) -> Result<bool, UserMessage> {
    let wanted = (normalise(artist), normalise(title));
    db.call(move |conn| {
        let mut songs = conn.prepare(
            "SELECT artist, title FROM library_files
             WHERE playable AND artist IS NOT NULL AND title IS NOT NULL",
        )?;
        let mut rows = songs.query([])?;
        while let Some(row) = rows.next()? {
            let (artist, title): (String, String) = (row.get(0)?, row.get(1)?);
            if normalise(&title) == wanted.1 && normalise(&artist) == wanted.0 {
                return Ok(true);
            }
        }
        Ok::<_, rusqlite::Error>(false)
    })
    .await
    .map_err(|error| server_error(error, "checking the Library for a Song's name"))
}

impl MakeSongJob {
    /// What browsers are shown about it.
    pub(crate) fn details(&self) -> MakeSongDetails {
        MakeSongDetails {
            artist: self.artist.clone(),
            title: self.title.clone(),
            video_url: self.video_url.clone(),
            browser: self.browser.clone(),
            step: None,
            song: None,
        }
    }

    pub(crate) async fn run(self, ctx: &mut JobContext) -> Result<(), UserMessage> {
        let ctx = &*ctx;
        let Some(env) = ctx.usdb.clone() else {
            return Err(UserMessage::SongMakerNotSetUp);
        };
        let folder = self.prepare(ctx, &env).await?;
        if ctx.slot.is_cancelled() {
            return Err(UserMessage::JobCancelled);
        }
        // Past this point a cancel waits for the end.
        let _moving_in = MOVING_IN.lock().await;
        if in_library(&ctx.env.db, &self.artist, &self.title).await? {
            return Err(UserMessage::SongInLibrary);
        }
        let published = env
            .scanner()
            .await
            .publish(folder, &self.artist, &self.title)
            .await
            .map_err(|e| server_error(e, "moving a made Song into the Library"))?;
        tracing::info!(folder = %published.folder, "a made Song is in the Library");
        ctx.progress.report(100);
        Ok(())
    }

    /// Steps 1 to 3, in a temporary folder.
    async fn prepare(&self, ctx: &JobContext, env: &UsdbEnv) -> Result<NewSongFolder, UserMessage> {
        ctx.progress.report_step(MakeSongStep::Fetching, 0).await;
        let folder = unless_cancelled(ctx, async {
            if in_library(&ctx.env.db, &self.artist, &self.title).await? {
                return Err(UserMessage::SongInLibrary);
            }
            // A failed lookup is no reason to stop: the fetch says why.
            if let Ok(details) = env.video_lookups.details(&self.video_url).await
                && too_long(details.duration_seconds)
            {
                return Err(UserMessage::VideoTooLong {
                    max_minutes: MAX_MADE_SONG_MINUTES,
                });
            }
            let scanner = env.scanner().await;
            tokio::task::spawn_blocking(move || scanner.new_song_folder())
                .await
                .map_err(|e| server_error(e, "creating a made Song's temporary folder"))?
                .map_err(|e| server_error(e, "creating a made Song's temporary folder"))
        })
        .await?;
        let path = folder.path();
        let video = Fetch::AudioAndVideo;
        fetch_media(ctx, env, path, &self.video_url, video, (0, VIDEO_DONE)).await?;
        let has_cover = match self.fetch_cover(ctx, env, path).await {
            Ok(has_cover) => has_cover,
            Err(UserMessage::JobCancelled) => return Err(UserMessage::JobCancelled),
            Err(message) => {
                tracing::info!(?message, "a made Song gets no cover");
                false
            }
        };

        let listening = MakeSongStep::Listening;
        ctx.progress.report_step(listening, VIDEO_DONE).await;
        let sound = take_sound(ctx, path, video.file()).await?;
        let written = unless_cancelled(
            ctx,
            env.song_maker
                .make(sound, self.language.as_deref(), |percent| {
                    let span = u32::from(TEXT_DONE - VIDEO_DONE);
                    let into = u32::from(percent) * span / 100;
                    ctx.progress
                        .report(VIDEO_DONE + u8::try_from(into).unwrap_or(0));
                }),
        )
        .await?;
        let headers = Headers {
            artist: &self.artist,
            title: &self.title,
            media: video.file(),
            cover: has_cover.then_some(COVER_FILE),
        };
        let song = song_txt(&written, &headers)?;
        let metadata = serde_json::json!({ "video": self.video_url }).to_string();
        write(path, "song.txt", song).await?;
        write(path, "metadata.json", metadata).await?;
        Ok(folder)
    }

    /// The video's thumbnail as `cover.jpg`: a square from its middle.
    /// `false` when there is none.
    async fn fetch_cover(
        &self,
        ctx: &JobContext,
        env: &UsdbEnv,
        folder: &Path,
    ) -> Result<bool, UserMessage> {
        let ytdlp = env.ytdlp.program().await;
        let fetched = ctx
            .slot
            .command(&ytdlp)
            .arg("--skip-download")
            .arg("--write-thumbnail")
            .arg("--convert-thumbnails")
            .arg("jpg")
            .arg("--no-playlist")
            .arg("-P")
            .arg(folder)
            .arg("-o")
            .arg(format!("{THUMBNAIL_STEM}.%(ext)s"))
            .arg("--")
            .arg(&self.video_url)
            .run_lines(|_| {})
            .await;
        let thumbnail = folder.join(format!("{THUMBNAIL_STEM}.jpg"));
        let cut = match fetched {
            Ok(()) if exists(&thumbnail).await => {
                ctx.slot
                    .command("ffmpeg")
                    .arg("-hide_banner")
                    .arg("-nostdin")
                    .arg("-i")
                    .arg(&thumbnail)
                    .arg("-vf")
                    .arg(format!("{COVER_CROP},scale={COVER_SIZE}:{COVER_SIZE}"))
                    .arg("-frames:v")
                    .arg("1")
                    .arg("-q:v")
                    .arg("3")
                    .arg(folder.join(COVER_FILE))
                    .run_lines(|_| {})
                    .await
            }
            other => other,
        };
        remove_named(folder, THUMBNAIL_STEM).await;
        cut?;
        Ok(exists(&folder.join(COVER_FILE)).await)
    }
}

async fn exists(path: &Path) -> bool {
    tokio::fs::metadata(path)
        .await
        .is_ok_and(|m| m.is_file() && m.len() > 0)
}

/// Removes the files whose name starts with `stem`, so nothing but the
/// Song's own files moves into the Library.
async fn remove_named(folder: &Path, stem: &str) {
    let Ok(mut entries) = tokio::fs::read_dir(folder).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if entry.file_name().to_string_lossy().starts_with(stem)
            && let Err(error) = tokio::fs::remove_file(entry.path()).await
        {
            tracing::warn!(%error, "removing a made Song's thumbnail");
        }
    }
}

async fn write(folder: &Path, file: &str, content: String) -> Result<(), UserMessage> {
    tokio::fs::write(folder.join(file), content)
        .await
        .map_err(|e| server_error(e, "writing a made Song's files"))
}

/// The sound of `media` as FLAC, starting where the video does (silence is
/// put before a sound track that starts later), so the Notes' times are
/// Song time.
async fn take_sound(ctx: &JobContext, folder: &Path, media: &str) -> Result<Vec<u8>, UserMessage> {
    let sound = folder.join(SOUND_FILE);
    ctx.slot
        .command("ffmpeg")
        .arg("-hide_banner")
        .arg("-nostdin")
        .arg("-i")
        .arg(folder.join(media))
        .arg("-map")
        .arg("0:a:0")
        .arg("-af")
        .arg("aresample=async=1:first_pts=0")
        .arg("-ac")
        .arg("2")
        .arg("-ar")
        .arg("44100")
        .arg("-sample_fmt")
        .arg("s16")
        .arg(&sound)
        .run_lines(|_| {})
        .await?;
    let bytes = tokio::fs::read(&sound)
        .await
        .map_err(|e| server_error(e, "reading a video's sound"))?;
    tokio::fs::remove_file(&sound)
        .await
        .map_err(|e| server_error(e, "removing a video's sound"))?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::JobParams;

    #[test]
    fn stored_parameters_are_camel_case() {
        let job = JobParams::MakeSong(MakeSongJob {
            video_url: "https://example.com/v".into(),
            artist: "A".into(),
            title: "T".into(),
            language: None,
            browser: PhoneId("p".into()),
        });
        let json = r#"{"kind":"makeSong","videoUrl":"https://example.com/v","artist":"A","title":"T","browser":"p"}"#;
        assert_eq!(serde_json::to_string(&job).unwrap(), json);
        assert_eq!(serde_json::from_str::<JobParams>(json).unwrap(), job);
    }
}
