//! Making a Song from a video, against a fake Song maker and the yt-dlp stub
//! first on `PATH`: nothing here reaches the network.
//!
//! Searching needs no Unlock; starting does, and is refused with no Song
//! maker set up, on a read-only Library (`guard.rs` walks that), and for a
//! Song the Library has or that is being made. The job fetches the video,
//! sends its sound to the Song maker, and moves a folder with `song.txt`,
//! `video.mp4`, `cover.jpg` and `metadata.json` into the Library. A failure
//! or a cancel leaves nothing behind.

use std::sync::Arc;
use std::time::Duration;

use openstar::clock::ManualClock;
use openstar::usdb::{UsdbTimer, VirtualTimer};
use openstar_protocol::jobs::{Job, JobId, JobKind, JobList, JobState, MakeSongStep};
use openstar_protocol::library::SongList;
use openstar_protocol::party::PhoneId;
use openstar_protocol::song_maker::{
    MakeSong, MakeSongStarted, SongMakerState, SongMakerStatus, VideoSearchResults,
};
use openstar_protocol::{ServerMessage, UserMessage};
use openstar_test_harness::{
    AppFolders, FakeSongMaker, Media, SongMakerAnswer, TestApp, TestAppBuilder, YtDlpStub,
    YtDlpStubBehaviour,
};
use reqwest::StatusCode;

const LINK: &str = "https://www.youtube.com/watch?v=AAAAAAAAAAA";
const FOLDER: &str = "Some Artist - Some Title";

/// No USDB login: a made Song needs none.
fn builder(maker: &FakeSongMaker, stub: &YtDlpStub) -> TestAppBuilder {
    TestApp::builder()
        .song_maker(maker)
        .ytdlp_stub(stub)
        .clock(&ManualClock::new())
        .usdb_timer(Arc::new(VirtualTimer::new()) as Arc<dyn UsdbTimer>)
}

fn some_song() -> MakeSong {
    MakeSong {
        video_url: LINK.to_owned(),
        artist: "Some Artist".to_owned(),
        title: "Some Title".to_owned(),
        language: None,
        browser: PhoneId("browser-that-started-it".to_owned()),
    }
}

async fn start(app: &TestApp, cookie: Option<&str>, song: &MakeSong) -> reqwest::Response {
    let mut request = app.http().post(app.url("/api/made-songs")).json(song);
    if let Some(cookie) = cookie {
        request = request.header("cookie", cookie);
    }
    request.send().await.unwrap()
}

async fn started(app: &TestApp, cookie: &str, song: &MakeSong) -> JobId {
    let response = start(app, Some(cookie), song).await;
    assert_eq!(response.status(), StatusCode::OK, "starting");
    response.json::<MakeSongStarted>().await.unwrap().job_id
}

async fn refusal(app: &TestApp, cookie: &str, song: &MakeSong) -> UserMessage {
    let response = start(app, Some(cookie), song).await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    response.json().await.unwrap()
}

/// The job once `done` holds for it.
async fn job_when(app: &TestApp, id: JobId, done: impl Fn(&Job) -> bool) -> Job {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        let list: JobList = app.get_json("/api/jobs").await;
        let job = list.jobs.into_iter().find(|job| job.id == id).unwrap();
        if done(&job) {
            return job;
        }
        assert!(tokio::time::Instant::now() < deadline, "job: {job:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn failure(app: &TestApp, id: JobId) -> UserMessage {
    let ended = |job: &Job| matches!(job.state, JobState::Done | JobState::Failed { .. });
    match job_when(app, id, ended).await.state {
        JobState::Failed { reason } => reason,
        other => panic!("{other:?}"),
    }
}

/// The Library's folders, and what is left of temporary ones.
fn left_over(app: &TestApp) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(app.songs_dir())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// Whether the Song maker's hanging answer has begun: 50 % of its part.
fn half_made(job: &Job) -> bool {
    matches!(job.state, JobState::Running { percent: Some(p) } if p > 50)
}

fn listening(job: &Job) -> bool {
    job.make_song.as_ref().unwrap().step == Some(MakeSongStep::Listening)
}

#[tokio::test]
async fn searching_needs_no_unlock_and_guesses_the_names() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let app = builder(&maker, &stub).start().await;

    let status: SongMakerStatus = app.get_json("/api/song-maker").await;
    assert_eq!(status.state, SongMakerState::Ready);

    let search = "/api/videos?search=Some%20Artist%20-%20Some%20Title";
    let found: VideoSearchResults = app.get_json(search).await;
    assert_eq!(found.videos.len(), 6);
    let first = &found.videos[0];
    assert_eq!(first.url, "https://www.youtube.com/watch?v=stubsearch1");
    assert_eq!(first.artist, "Some Artist");
    assert!(first.title.starts_with("Some Title"), "{}", first.title);
    assert!(!first.without_singing);

    // A pasted link is that one video; no words find nothing and ask nobody.
    let link = format!("/api/videos?search={LINK}");
    let found: VideoSearchResults = app.get_json(&link).await;
    assert_eq!(found.videos.len(), 1);
    assert_eq!(found.videos[0].url, LINK);
    let calls = stub.calls().len();
    let found: VideoSearchResults = app.get_json("/api/videos?search=%20").await;
    assert_eq!(found.videos, []);
    assert_eq!(stub.calls().len(), calls);

    stub.script(
        YtDlpStubBehaviour::Fail {
            exit_code: 1,
            message: "ERROR: no".to_owned(),
        },
        1,
    );
    let failed = app.http().get(app.url("/api/videos?search=other"));
    assert_eq!(
        failed.send().await.unwrap().status(),
        StatusCode::BAD_GATEWAY
    );
}

#[tokio::test]
async fn starting_needs_an_unlock_and_names_and_a_web_link() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let app = builder(&maker, &stub).start().await;

    let locked = start(&app, None, &some_song()).await;
    assert_eq!(locked.status(), StatusCode::UNAUTHORIZED);

    let cookie = app.unlock().await;
    let bad = [
        MakeSong {
            artist: "  ".to_owned(),
            ..some_song()
        },
        MakeSong {
            title: "x".repeat(201),
            ..some_song()
        },
        MakeSong {
            video_url: "--exec=touch".to_owned(),
            ..some_song()
        },
        MakeSong {
            language: Some("English".to_owned()),
            ..some_song()
        },
    ];
    for song in bad {
        let response = start(&app, Some(&cookie), &song).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{song:?}");
    }
    let list: JobList = app.get_json("/api/jobs").await;
    assert_eq!(list.jobs, []);
}

#[tokio::test]
async fn without_a_song_maker_the_status_says_so_and_starting_is_refused() {
    let stub = YtDlpStub::new();
    let app = TestApp::builder().ytdlp_stub(&stub).start().await;
    let status: SongMakerStatus = app.get_json("/api/song-maker").await;
    assert_eq!(status.state, SongMakerState::NotSetUp);
    let cookie = app.unlock().await;
    assert_eq!(
        refusal(&app, &cookie, &some_song()).await,
        UserMessage::SongMakerNotSetUp
    );
}

#[tokio::test]
async fn a_song_maker_that_is_gone_is_named() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let app = builder(&maker, &stub).start().await;
    let cookie = app.unlock().await;
    drop(maker);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let status: SongMakerStatus = app.get_json("/api/song-maker").await;
        if status.state == SongMakerState::Unreachable {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline);
    }
    let id = started(&app, &cookie, &some_song()).await;
    assert_eq!(failure(&app, id).await, UserMessage::SongMakerUnreachable);
    assert_eq!(left_over(&app), Vec::<String>::new());
}

#[tokio::test]
async fn a_made_song_is_written_into_the_library_and_can_be_queued() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let app = builder(&maker, &stub).start().await;
    let cookie = app.unlock().await;
    let song = MakeSong {
        artist: " Some  Artist ".to_owned(),
        language: Some("da".to_owned()),
        ..some_song()
    };

    let id = started(&app, &cookie, &song).await;
    let job = job_when(&app, id, |job| job.state == JobState::Done).await;
    assert_eq!(job.kind, JobKind::MakeSong);
    let job = job_when(&app, id, |job| {
        job.make_song.as_ref().unwrap().song.is_some()
    })
    .await;
    let details = job.make_song.unwrap();
    assert_eq!(details.artist, "Some Artist");
    assert_eq!(details.browser, song.browser);

    let library: SongList = app.get_json("/api/songs").await;
    assert_eq!(library.songs.len(), 1);
    assert_eq!(library.songs[0].title, "Some Title");
    assert_eq!(details.song, Some(library.songs[0].id));

    let folder = app.songs_dir().join(FOLDER);
    let mut files: Vec<String> = std::fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    files.sort();
    assert_eq!(
        files,
        ["cover.jpg", "metadata.json", "song.txt", "video.mp4"]
    );
    let text = std::fs::read_to_string(folder.join("song.txt")).unwrap();
    assert!(text.starts_with("#ARTIST:Some Artist\n#TITLE:Some Title\n#LANGUAGE:English\n#MP3:video.mp4\n#VIDEO:video.mp4\n#COVER:cover.jpg\n"), "{text}");
    assert!(
        text.ends_with("#BPM:300\n#GAP:100\n: 0 5 0 la \n: 6 5 2 li\n: 12 5 4 lo\nE\n"),
        "{text}"
    );
    let metadata = std::fs::read_to_string(folder.join("metadata.json")).unwrap();
    assert_eq!(metadata, format!(r#"{{"video":"{LINK}"}}"#));

    // The Song maker got the whole sound, as FLAC, and the language.
    let requests = maker.requests();
    assert_eq!(requests.len(), 1);
    assert!(requests[0].audio.starts_with(b"fLaC"));
    assert_eq!(requests[0].query.as_deref(), Some("language=da"));

    // Made once, it is refused, whatever the case.
    let again = MakeSong {
        title: "some title".to_owned(),
        ..some_song()
    };
    assert_eq!(
        refusal(&app, &cookie, &again).await,
        UserMessage::SongInLibrary
    );
}

#[tokio::test]
async fn a_failure_is_named_and_leaves_nothing_behind() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let app = builder(&maker, &stub).start().await;
    let cookie = app.unlock().await;
    let failures = [
        ("outOfMemory", UserMessage::SongMakerOutOfMemory),
        ("unknownLanguage", UserMessage::SongMakerUnknownLanguage),
        ("noSinging", UserMessage::NoSingingFound),
        ("failed", UserMessage::SongMakerFailed),
    ];
    for (reason, message) in failures {
        maker.script(SongMakerAnswer::Failure(reason.to_owned()));
        let id = started(&app, &cookie, &some_song()).await;
        assert_eq!(failure(&app, id).await, message);
    }
    maker.script(SongMakerAnswer::Text("not a text".to_owned()));
    let id = started(&app, &cookie, &some_song()).await;
    assert_eq!(failure(&app, id).await, UserMessage::SongMakerFailed);
    assert_eq!(left_over(&app), Vec::<String>::new());
}

#[tokio::test]
async fn a_second_start_is_refused_and_a_cancel_stops_the_song_maker() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let app = builder(&maker, &stub).start().await;
    let cookie = app.unlock().await;
    let mut socket = app.connect_ws().await;
    maker.script(SongMakerAnswer::Hang);

    let id = started(&app, &cookie, &some_song()).await;
    job_when(&app, id, half_made).await;
    assert_eq!(
        refusal(&app, &cookie, &some_song()).await,
        UserMessage::SongBeingMade
    );

    // The step is live on the WebSocket too.
    loop {
        if let ServerMessage::JobChanged { job } = socket.recv().await
            && listening(&job)
        {
            break;
        }
    }

    // As for a Download, a cancel needs no PIN.
    let cancel = app.url(&format!("/api/downloads/{}/cancel", id.0));
    let response = app.http().post(cancel).send().await.unwrap();
    assert!(response.status().is_success());
    assert_eq!(failure(&app, id).await, UserMessage::JobCancelled);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while maker.cancelled() == 0 {
        assert!(tokio::time::Instant::now() < deadline, "still working");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(left_over(&app), Vec::<String>::new());
}

#[tokio::test]
async fn a_restart_starts_an_interrupted_one_again() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let mut app = builder(&maker, &stub).start().await;
    let cookie = app.unlock().await;
    maker.script(SongMakerAnswer::Hang);
    let id = started(&app, &cookie, &some_song()).await;
    job_when(&app, id, half_made).await;

    app.restart().await;

    job_when(&app, id, |job| job.state == JobState::Done).await;
    assert_eq!(left_over(&app), [FOLDER]);
}

#[tokio::test]
async fn a_song_the_library_has_is_refused_wherever_it_came_from() {
    let (maker, stub) = (FakeSongMaker::start().await, YtDlpStub::new());
    let folders = AppFolders::new();
    let dir = folders.songs_dir().join("somewhere");
    std::fs::create_dir_all(&dir).unwrap();
    let media = Media::new();
    let audio = media.tone("song.m4a", 440.0, 1.0, 44_100).unwrap();
    std::fs::copy(audio, dir.join("song.m4a")).unwrap();
    std::fs::write(
        dir.join("song.txt"),
        "#ARTIST:SOME ARTIST\n#TITLE:Some title\n#MP3:song.m4a\n#BPM:200\n: 0 4 0 La\nE\n",
    )
    .unwrap();
    std::fs::write(dir.join("metadata.json"), r#"{"apiId": 7}"#).unwrap();
    let app = builder(&maker, &stub).folders(folders).start().await;
    let cookie = app.unlock().await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let list: SongList = app.get_json("/api/songs").await;
        if !list.songs.is_empty() {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "{list:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        refusal(&app, &cookie, &some_song()).await,
        UserMessage::SongInLibrary
    );
}
