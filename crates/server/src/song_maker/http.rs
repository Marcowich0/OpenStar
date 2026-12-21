//! The endpoints: `GET /api/song-maker`, `GET /api/videos` and
//! `POST /api/made-songs`.

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use openstar_protocol::UserMessage;
use openstar_protocol::jobs::{JobKind, JobState};
use openstar_protocol::song_maker::{
    MAX_MADE_SONG_NAME, MakeSong, MakeSongStarted, SongMakerStatus, VideoSearchQuery,
    VideoSearchResults,
};

use super::MakeSongJob;
use super::job::in_library;
use crate::AppState;
use crate::jobs::JobParams;
use crate::library::normalise;
use crate::usdb::download::is_web_link;

/// Held from the "already being made?" check until the job is queued, so two
/// starts at once of one Song never both queue.
static STARTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn refused(status: StatusCode, message: UserMessage) -> Response {
    (status, Json(message)).into_response()
}

/// `GET /api/song-maker` (not guarded).
pub(crate) async fn status(State(state): State<AppState>) -> Json<SongMakerStatus> {
    Json(SongMakerStatus {
        state: state.song_maker.state().await,
    })
}

/// `GET /api/videos?search=` (not guarded): `502` with the code when yt-dlp
/// fails, `409` when a link's video is too long.
pub(crate) async fn videos(
    State(state): State<AppState>,
    Query(query): Query<VideoSearchQuery>,
) -> Response {
    match super::search::videos(&state.video_lookups, &query.search).await {
        Ok(videos) => Json(VideoSearchResults { videos }).into_response(),
        Err(message @ UserMessage::VideoTooLong { .. }) => refused(StatusCode::CONFLICT, message),
        Err(message) => refused(StatusCode::BAD_GATEWAY, message),
    }
}

/// An artist or title as a header line holds it: one line, trimmed. `None`
/// when nothing is left or it is too long.
fn name(text: &str) -> Option<String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let length = text.chars().count();
    (1..=MAX_MADE_SONG_NAME).contains(&length).then_some(text)
}

fn is_language(code: &str) -> bool {
    (2..=3).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_lowercase())
}

/// `POST /api/made-songs` (guarded; refused on a read-only Library by the
/// guard): queues the job.
pub(crate) async fn start(State(state): State<AppState>, Json(body): Json<MakeSong>) -> Response {
    if !state.song_maker.is_set_up() {
        return refused(StatusCode::CONFLICT, UserMessage::SongMakerNotSetUp);
    }
    let (Some(artist), Some(title)) = (name(&body.artist), name(&body.title)) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let language_ok = body.language.as_deref().is_none_or(is_language);
    if !is_web_link(&body.video_url) || !language_ok {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let _starting = STARTING.lock().await;
    match in_library(&state.db, &artist, &title).await {
        Ok(false) => {}
        Ok(true) => return refused(StatusCode::CONFLICT, UserMessage::SongInLibrary),
        Err(message) => return refused(StatusCode::INTERNAL_SERVER_ERROR, message),
    }
    let Some(jobs) = state.jobs.list().await else {
        return refused(StatusCode::SERVICE_UNAVAILABLE, UserMessage::ServerError);
    };
    let making = jobs.iter().any(|job| {
        job.kind == JobKind::MakeSong
            && matches!(job.state, JobState::Queued | JobState::Running { .. })
            && job.make_song.as_ref().is_some_and(|details| {
                normalise(&details.artist) == normalise(&artist)
                    && normalise(&details.title) == normalise(&title)
            })
    });
    if making {
        return refused(StatusCode::CONFLICT, UserMessage::SongBeingMade);
    }
    let job = MakeSongJob {
        video_url: body.video_url,
        artist,
        title,
        language: body.language,
        browser: body.browser,
    };
    match state.jobs.enqueue(JobParams::MakeSong(job)).await {
        Ok(job_id) => {
            tracing::info!(job = job_id.0, "making a Song is queued");
            Json(MakeSongStarted { job_id }).into_response()
        }
        Err(error) => {
            tracing::error!(?error, "queueing making a Song");
            refused(StatusCode::INTERNAL_SERVER_ERROR, UserMessage::ServerError)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_one_trimmed_line_and_never_empty_or_too_long() {
        assert_eq!(name(" A\nB\t C ").as_deref(), Some("A B C"));
        assert_eq!(name(" \n "), None);
        assert_eq!(name(&"x".repeat(MAX_MADE_SONG_NAME + 1)), None);
    }

    #[test]
    fn a_language_is_a_short_lower_case_code() {
        assert!(is_language("da") && is_language("haw"));
        for bad in ["", "e", "EN", "en-GB", "--", "engl"] {
            assert!(!is_language(bad), "{bad}");
        }
    }
}
