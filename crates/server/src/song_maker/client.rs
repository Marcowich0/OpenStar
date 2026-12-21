//! The client of the Song maker (`song-maker/server.py` describes the
//! protocol). It is reached over plain HTTP on the network both containers
//! share, never through a proxy.

use std::time::Duration;

use openstar_protocol::UserMessage;
use openstar_protocol::song_maker::SongMakerState;
use serde::Deserialize;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// It writes a line every few seconds while it works, so a longer silence
/// means it is gone.
const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// How long the status waits for an answer: a page shows it.
const STATUS_TIMEOUT: Duration = Duration::from_secs(3);
/// The longest line it is believed to send: a text is far below this.
const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;

/// Where the Song maker is, when one is set up. Cheap to clone.
#[derive(Clone)]
pub(crate) struct SongMaker {
    base_url: Option<String>,
    http: reqwest::Client,
}

/// One line of its answer.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Line {
    Progress { percent: u8 },
    Done { text: String },
    Failed { reason: String },
}

fn failure(reason: &str) -> UserMessage {
    match reason {
        "outOfMemory" => UserMessage::SongMakerOutOfMemory,
        "unknownLanguage" => UserMessage::SongMakerUnknownLanguage,
        "noSinging" => UserMessage::NoSingingFound,
        _ => UserMessage::SongMakerFailed,
    }
}

impl SongMaker {
    /// `base_url` without a trailing slash; `None` when none is set up.
    pub(crate) fn new(base_url: Option<String>) -> anyhow::Result<Self> {
        Ok(Self {
            base_url,
            http: reqwest::Client::builder()
                .no_proxy()
                .connect_timeout(CONNECT_TIMEOUT)
                .read_timeout(READ_TIMEOUT)
                .build()?,
        })
    }

    pub(crate) fn is_set_up(&self) -> bool {
        self.base_url.is_some()
    }

    pub(crate) async fn state(&self) -> SongMakerState {
        let Some(base) = &self.base_url else {
            return SongMakerState::NotSetUp;
        };
        let answer = self
            .http
            .get(format!("{base}/health"))
            .timeout(STATUS_TIMEOUT)
            .send()
            .await;
        match answer {
            Ok(response) if response.status().is_success() => SongMakerState::Ready,
            Ok(response) => {
                tracing::warn!(status = %response.status(), "the Song maker is not well");
                SongMakerState::Unreachable
            }
            Err(error) => {
                tracing::warn!(%error, "the Song maker does not answer");
                SongMakerState::Unreachable
            }
        }
    }

    /// Sends `audio` (a whole audio file) and returns the UltraStar text
    /// written for it, reporting how far it is from 0 to 100. Dropping the
    /// future closes the connection, which stops the Song maker's work.
    pub(crate) async fn make(
        &self,
        audio: Vec<u8>,
        language: Option<&str>,
        mut on_percent: impl FnMut(u8),
    ) -> Result<String, UserMessage> {
        let Some(base) = &self.base_url else {
            return Err(UserMessage::SongMakerNotSetUp);
        };
        let gone = |error: reqwest::Error| {
            tracing::warn!(?error, "the Song maker went away");
            UserMessage::SongMakerUnreachable
        };
        let mut request = self.http.post(format!("{base}/make"));
        if let Some(language) = language {
            request = request.query(&[("language", language)]);
        }
        let mut response = request.body(audio).send().await.map_err(gone)?;
        if !response.status().is_success() {
            tracing::warn!(status = %response.status(), "the Song maker refused the audio");
            return Err(UserMessage::SongMakerFailed);
        }
        let mut pending: Vec<u8> = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(gone)? {
            pending.extend_from_slice(&chunk);
            while let Some(at) = pending.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = pending.drain(..=at).collect();
                match serde_json::from_slice(&line) {
                    Ok(Line::Progress { percent }) => on_percent(percent.min(100)),
                    Ok(Line::Done { text }) => return Ok(text),
                    Ok(Line::Failed { reason }) => return Err(failure(&reason)),
                    Err(error) => {
                        tracing::warn!(%error, "reading a line from the Song maker");
                        return Err(UserMessage::SongMakerFailed);
                    }
                }
            }
            if pending.len() > MAX_LINE_BYTES {
                tracing::warn!("the Song maker's answer is too long");
                return Err(UserMessage::SongMakerFailed);
            }
        }
        // The answer ended without its last line: the Song maker stopped.
        Err(UserMessage::SongMakerUnreachable)
    }
}
