//! A fake Song maker (`song-maker/server.py`): the same two endpoints,
//! answering what the test scripts instead of running UltraSinger.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, RawQuery, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use futures_util::{StreamExt, stream};
use tokio::task::JoinHandle;

/// The text it answers with unless a test scripts another: three Notes at
/// 20 beats a second, headers of its own that a made Song must not keep.
pub const MADE_TEXT: &str = "#ARTIST:Unknown Artist\n#TITLE:song\n#LANGUAGE:English\n\
    #MP3:song.flac\n#BPM:300\n#GAP:100\n: 0 5 0 la \n- 5\n: 6 5 2 li\n: 12 5 4 lo \nE";

/// What the next request to make a Song is answered with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SongMakerAnswer {
    /// Two progress lines, then this text.
    Text(String),
    /// One progress line, then this reason.
    Failure(String),
    /// One progress line at 50 %, and nothing more.
    Hang,
}

/// A request to make a Song.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MakeRequest {
    pub audio: Vec<u8>,
    /// The query string, as sent.
    pub query: Option<String>,
}

#[derive(Default)]
struct Inner {
    answers: Mutex<VecDeque<SongMakerAnswer>>,
    requests: Mutex<Vec<MakeRequest>>,
    cancelled: Mutex<usize>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A running fake Song maker. It stops when dropped.
pub struct FakeSongMaker {
    addr: SocketAddr,
    inner: Arc<Inner>,
    task: JoinHandle<()>,
}

impl FakeSongMaker {
    pub async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("binding a free local port");
        let addr = listener.local_addr().expect("the bound address");
        let inner = Arc::new(Inner::default());
        let app = Router::new()
            .route(
                "/health",
                get(|| async { r#"{"device":"cpu","model":"fake"}"# }),
            )
            .route("/make", post(make))
            .layer(DefaultBodyLimit::disable())
            .with_state(inner.clone());
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self { addr, inner, task }
    }

    /// What `OPENSTAR_SONG_MAKER_URL` is set to.
    pub fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// Answers the next request with `answer`; unscripted ones get
    /// [`MADE_TEXT`].
    pub fn script(&self, answer: SongMakerAnswer) {
        lock(&self.inner.answers).push_back(answer);
    }

    pub fn requests(&self) -> Vec<MakeRequest> {
        lock(&self.inner.requests).clone()
    }

    /// How many hanging answers the app has closed the connection of.
    pub fn cancelled(&self) -> usize {
        *lock(&self.inner.cancelled)
    }
}

impl Drop for FakeSongMaker {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Counts a hanging answer that is dropped with its connection.
struct CountsDrop(Arc<Inner>);

impl Drop for CountsDrop {
    fn drop(&mut self) {
        *lock(&self.0.cancelled) += 1;
    }
}

fn progress(percent: u8) -> String {
    format!("{{\"type\":\"progress\",\"percent\":{percent}}}\n")
}

async fn make(
    State(inner): State<Arc<Inner>>,
    RawQuery(query): RawQuery,
    audio: Bytes,
) -> Response {
    lock(&inner.requests).push(MakeRequest {
        audio: audio.to_vec(),
        query,
    });
    let answer = lock(&inner.answers)
        .pop_front()
        .unwrap_or_else(|| SongMakerAnswer::Text(MADE_TEXT.to_owned()));
    let last = match answer {
        SongMakerAnswer::Text(text) => serde_json::json!({ "type": "done", "text": text }),
        SongMakerAnswer::Failure(reason) => {
            serde_json::json!({ "type": "failed", "reason": reason })
        }
        SongMakerAnswer::Hang => {
            let counts = CountsDrop(inner);
            let first = stream::iter([Ok::<_, Infallible>(progress(50))]);
            let hanging = stream::once(async move {
                let _counts = counts;
                std::future::pending().await
            });
            return Body::from_stream(first.chain(hanging)).into_response();
        }
    };
    format!("{}{}{last}\n", progress(10), progress(80)).into_response()
}
