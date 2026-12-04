//! A Video change: another video for a Song already in the Library, against
//! the fake USDB and the yt-dlp stub first on `PATH`.
//!
//! Its candidates need no Unlock; starting it does, and a read-only Library
//! refuses it (`guard.rs` walks that). A Song whose one `.mp4` is its audio
//! and video gets that file replaced, with no `.txt` change; any other Song
//! gets a new `video.mp4` that `#MP3` and `#VIDEO` name, with an Original
//! kept. A pick with a picture gets `audio.m4a` for `#MP3` beside the
//! picture as `#VIDEO`, at the picture's `#VIDEOGAP`. A second start while one waits or runs is refused, and a cancel
//! leaves the Song as it was.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use openstar::clock::ManualClock;
use openstar::usdb::{UsdbTimer, VirtualTimer};
use openstar_protocol::UserMessage;
use openstar_protocol::jobs::{Job, JobId, JobKind, JobList, JobState};
use openstar_protocol::library::{
    ChangeVideo, SongDetail, SongId, SongList, SongVideo, SongVideoCandidates, VideoChangeStarted,
};
use openstar_protocol::party::PhoneId;
use openstar_protocol::usdb::{
    DownloadStarted, StartDownload, UsdbMirrorState, UsdbMirrorStatus, VideoPicture, VideoSource,
};
use openstar_test_harness::{
    AppFolders, FakeSong, FakeUsdb, Media, TestApp, YtDlpStub, YtDlpStubBehaviour,
};
use reqwest::StatusCode;

const FIRST: &str = "https://www.youtube.com/watch?v=AAAAAAAAAAA";
const OTHER: &str = "https://www.youtube.com/watch?v=BBBBBBBBBBB";

/// The folder USDB song 1 (`Placeholder Artist`, `Re: Stacks`) is written to.
const SONG_1_FOLDER: &str = "Placeholder Artist - Re_ Stacks";

/// A Song of the Library's own, with its audio in `song.m4a` and no video.
const OWN_FOLDER: &str = "Someone - Own Song";

async fn fake_usdb() -> FakeUsdb {
    let usdb = FakeUsdb::start().await;
    usdb.set_songs(vec![FakeSong::new(
        1,
        "Placeholder Artist",
        "Re: Stacks",
        1_700_000_000,
    )]);
    usdb
}

async fn start(usdb: &FakeUsdb, stub: &YtDlpStub, folders: AppFolders) -> TestApp {
    let app = TestApp::builder()
        .folders(folders)
        .usdb(usdb)
        .ytdlp_stub(stub)
        .clock(&ManualClock::new())
        .usdb_timer(Arc::new(VirtualTimer::new()) as Arc<dyn UsdbTimer>)
        .start()
        .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let status: UsdbMirrorStatus = app.get_json("/api/usdb/mirror").await;
        if status.state == UsdbMirrorState::Fresh {
            return app;
        }
        assert!(tokio::time::Instant::now() < deadline, "mirror: {status:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Folders with [`OWN_FOLDER`] in the Library.
fn with_own_song() -> AppFolders {
    let folders = AppFolders::new();
    let dir = folders.songs_dir().join(OWN_FOLDER);
    std::fs::create_dir_all(&dir).unwrap();
    let media = Media::new();
    let audio = media.tone("song.m4a", 440.0, 1.0, 44_100).unwrap();
    std::fs::copy(audio, dir.join("song.m4a")).unwrap();
    std::fs::write(
        dir.join("song.txt"),
        "#ARTIST:Someone\n#TITLE:Own Song\n#MP3:song.m4a\n#VIDEOGAP:2.5\n#BPM:200\n: 0 4 0 La\nE\n",
    )
    .unwrap();
    folders
}

fn browser() -> PhoneId {
    PhoneId("browser-that-started-it".to_owned())
}

async fn job(app: &TestApp, id: JobId) -> Job {
    let list: JobList = app.get_json("/api/jobs").await;
    list.jobs
        .into_iter()
        .find(|job| job.id == id)
        .expect("the job is listed")
}

async fn ended(app: &TestApp, id: JobId) -> JobState {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        let job = job(app, id).await;
        if matches!(job.state, JobState::Done | JobState::Failed { .. }) {
            return job.state;
        }
        assert!(tokio::time::Instant::now() < deadline, "job: {job:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// The playable Song titled `title`, once the Library has it.
async fn song(app: &TestApp, title: &str) -> SongId {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let list: SongList = app.get_json("/api/songs").await;
        if let Some(song) = list.songs.iter().find(|song| song.title == title) {
            return song.id;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "no {title}: {list:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Downloads USDB song 1 from [`FIRST`] and returns its Song.
async fn downloaded(app: &TestApp, cookie: &str) -> SongId {
    let response = app
        .http()
        .post(app.url("/api/downloads"))
        .header("cookie", cookie)
        .json(&StartDownload {
            usdb_id: 1,
            video_url: Some(FIRST.to_owned()),
            picture: None,
            browser: browser(),
        })
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let id = response.json::<DownloadStarted>().await.unwrap().job_id;
    assert_eq!(ended(app, id).await, JobState::Done);
    song(app, "Re: Stacks").await
}

async fn change(app: &TestApp, cookie: Option<&str>, song: SongId, url: &str) -> reqwest::Response {
    let mut request = app
        .http()
        .post(app.url(&format!("/api/songs/{}/video", song.0)))
        .json(&ChangeVideo {
            video_url: url.to_owned(),
            picture: None,
            browser: browser(),
        });
    if let Some(cookie) = cookie {
        request = request.header("cookie", cookie);
    }
    request.send().await.unwrap()
}

async fn changed(app: &TestApp, cookie: &str, song: SongId, url: &str) -> JobId {
    let response = change(app, Some(cookie), song, url).await;
    assert_eq!(response.status(), StatusCode::OK, "starting a Video change");
    response.json::<VideoChangeStarted>().await.unwrap().job_id
}

/// The URL every yt-dlp download call fetched (not lookups or `--version`).
fn fetched(stub: &YtDlpStub) -> Vec<String> {
    stub.calls()
        .into_iter()
        .filter(|call| call.iter().any(|arg| arg == "--remux-video"))
        .map(|call| call.last().unwrap().clone())
        .collect()
}

fn metadata_video(folder: &Path) -> Option<String> {
    let bytes = std::fs::read(folder.join("metadata.json")).unwrap();
    let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    value.get("video")?.as_str().map(str::to_owned)
}

#[tokio::test]
async fn changing_a_video_needs_an_unlock_but_its_candidates_do_not() {
    let usdb = fake_usdb().await;
    let stub = YtDlpStub::new();
    let app = start(&usdb, &stub, AppFolders::new()).await;
    let cookie = app.unlock().await;
    let song = downloaded(&app, &cookie).await;

    let found: SongVideoCandidates = app.get_json(&format!("/api/songs/{}/videos", song.0)).await;
    assert_eq!(found.song, song);
    assert_eq!(found.current.as_deref(), Some(FIRST));
    assert!(
        found
            .candidates
            .iter()
            .any(|candidate| candidate.source == VideoSource::Search),
        "a USDB Song is offered what its Download was: {found:?}"
    );

    let refused = change(&app, None, song, OTHER).await;
    assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    let error: UserMessage = refused.json().await.unwrap();
    assert_eq!(error, UserMessage::UnlockRequired);
    let not_a_link = change(&app, Some(&cookie), song, "--exec=rm -rf /").await;
    assert_eq!(not_a_link.status(), StatusCode::BAD_REQUEST);
    let no_song = change(&app, Some(&cookie), SongId(9999), OTHER).await;
    assert_eq!(no_song.status(), StatusCode::NOT_FOUND);

    let folder = app.songs_dir().join(SONG_1_FOLDER);
    let txt_before = std::fs::read(folder.join("song.txt")).unwrap();
    let id = changed(&app, &cookie, song, OTHER).await;
    assert_eq!(job(&app, id).await.kind, JobKind::VideoChange);
    assert_eq!(ended(&app, id).await, JobState::Done);

    assert_eq!(fetched(&stub), [FIRST, OTHER]);
    assert_eq!(
        std::fs::read(folder.join("song.txt")).unwrap(),
        txt_before,
        "one file is audio and video: it is replaced, the text is not touched"
    );
    assert!(!folder.join("song.txt.orig").exists());
    assert!(folder.join("video.mp4").metadata().unwrap().len() > 0);
    assert_eq!(metadata_video(&folder).as_deref(), Some(OTHER));
    assert_eq!(
        app.get_json::<SongVideoCandidates>(&format!("/api/songs/{}/videos", song.0))
            .await
            .current
            .as_deref(),
        Some(OTHER)
    );
    let mut names: Vec<String> = std::fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(
        names,
        ["cover.jpg", "metadata.json", "song.txt", "video.mp4"]
            .into_iter()
            .filter(|name| *name != "cover.jpg" || folder.join(name).exists())
            .collect::<Vec<_>>(),
        "no temporary file is left beside the Song"
    );
}

#[tokio::test]
async fn a_pick_with_a_picture_gets_its_audio_beside_the_picture_at_its_gap() {
    let usdb = fake_usdb().await;
    let stub = YtDlpStub::new();
    let app = start(&usdb, &stub, AppFolders::new()).await;
    let cookie = app.unlock().await;
    let song = downloaded(&app, &cookie).await;
    let folder = app.songs_dir().join(SONG_1_FOLDER);
    let txt_before = std::fs::read_to_string(folder.join("song.txt")).unwrap();

    let response = app
        .http()
        .post(app.url(&format!("/api/songs/{}/video", song.0)))
        .header("cookie", &cookie)
        .json(&ChangeVideo {
            video_url: OTHER.to_owned(),
            picture: Some(VideoPicture {
                url: FIRST.to_owned(),
                gap_ms: 1500,
            }),
            browser: browser(),
        })
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let id = response.json::<VideoChangeStarted>().await.unwrap().job_id;
    assert_eq!(ended(&app, id).await, JobState::Done);

    let txt = std::fs::read_to_string(folder.join("song.txt")).unwrap();
    assert!(txt.contains("\n#MP3:audio.m4a\n"), "{txt}");
    assert!(txt.contains("\n#VIDEO:video.mp4\n"), "{txt}");
    assert!(txt.contains("\n#VIDEOGAP:1.5\n"), "{txt}");
    assert_eq!(
        std::fs::read_to_string(folder.join("song.txt.orig")).unwrap(),
        txt_before,
        "an Original is kept"
    );
    assert!(folder.join("audio.m4a").metadata().unwrap().len() > 0);
    let found: SongVideoCandidates = app.get_json(&format!("/api/songs/{}/videos", song.0)).await;
    assert_eq!(found.current.as_deref(), Some(OTHER));
    assert_eq!(found.current_picture.as_deref(), Some(FIRST));

    // The Stage plays the audio with the picture following it at the gap.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let detail: SongDetail = app.get_json(&format!("/api/songs/{}", song.0)).await;
        if let Some(SongVideo::File { gap_seconds, .. }) = detail.media.video {
            assert!((gap_seconds - 1.5).abs() < 1e-9, "{gap_seconds}");
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "{:?}", detail.media);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    // Back to one file: `metadata.json` loses its picture.
    let id = changed(&app, &cookie, song, FIRST).await;
    assert_eq!(ended(&app, id).await, JobState::Done);
    let found: SongVideoCandidates = app.get_json(&format!("/api/songs/{}/videos", song.0)).await;
    assert_eq!(found.current.as_deref(), Some(FIRST));
    assert_eq!(found.current_picture, None);
}

#[tokio::test]
async fn a_song_with_its_own_audio_gets_a_new_video_file_and_keeps_an_original() {
    let usdb = fake_usdb().await;
    let stub = YtDlpStub::new();
    let app = start(&usdb, &stub, with_own_song()).await;
    let cookie = app.unlock().await;
    let song = song(&app, "Own Song").await;

    let found: SongVideoCandidates = app.get_json(&format!("/api/songs/{}/videos", song.0)).await;
    assert_eq!(found.current, None);
    assert_eq!(
        found.candidates.first().map(|c| c.url.as_str()),
        Some("https://www.youtube.com/watch?v=stubsearch1"),
        "a Song without a USDB id is searched by its artist and title"
    );
    assert!(
        stub.calls()
            .iter()
            .any(|call| call.iter().any(|arg| arg == "ytsearch5:Someone - Own Song"))
    );

    let id = changed(&app, &cookie, song, OTHER).await;
    assert_eq!(ended(&app, id).await, JobState::Done);

    let folder = app.songs_dir().join(OWN_FOLDER);
    let txt = std::fs::read_to_string(folder.join("song.txt")).unwrap();
    assert_eq!(
        txt,
        "#ARTIST:Someone\n#TITLE:Own Song\n#MP3:video.mp4\n#VIDEOGAP:0\n#BPM:200\n#VIDEO:video.mp4\n: 0 4 0 La\nE\n"
    );
    assert_eq!(
        std::fs::read_to_string(folder.join("song.txt.orig")).unwrap(),
        "#ARTIST:Someone\n#TITLE:Own Song\n#MP3:song.m4a\n#VIDEOGAP:2.5\n#BPM:200\n: 0 4 0 La\nE\n"
    );
    assert!(folder.join("song.m4a").exists(), "the old audio is kept");
    assert!(folder.join("video.mp4").exists());
    assert!(
        !folder.join("metadata.json").exists(),
        "no metadata.json is made for a Song without one"
    );

    // The same Song, now playing its new file with video once probed.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let list: SongList = app.get_json("/api/songs").await;
        let summary = list
            .songs
            .iter()
            .find(|s| s.id == song)
            .expect("still there");
        if summary.has_video {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "{summary:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn a_second_change_is_refused_and_a_cancel_leaves_the_song_as_it_was() {
    let usdb = fake_usdb().await;
    let stub = YtDlpStub::new();
    let app = start(&usdb, &stub, with_own_song()).await;
    let cookie = app.unlock().await;
    let song = song(&app, "Own Song").await;
    let folder = app.songs_dir().join(OWN_FOLDER);
    let txt_before = std::fs::read(folder.join("song.txt")).unwrap();

    stub.script(YtDlpStubBehaviour::Hang, 1);
    let id = changed(&app, &cookie, song, OTHER).await;
    let again = change(&app, Some(&cookie), song, FIRST).await;
    assert_eq!(again.status(), StatusCode::CONFLICT);
    let error: UserMessage = again.json().await.unwrap();
    assert_eq!(error, UserMessage::SongVideoChanging);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while fetched(&stub).is_empty() {
        assert!(tokio::time::Instant::now() < deadline, "yt-dlp never ran");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let cancelled = app
        .http()
        .post(app.url(&format!("/api/downloads/{}/cancel", id.0)))
        .send()
        .await
        .unwrap();
    assert_eq!(cancelled.status(), StatusCode::NO_CONTENT, "no PIN needed");
    assert_eq!(
        ended(&app, id).await,
        JobState::Failed {
            reason: UserMessage::JobCancelled
        }
    );
    assert_eq!(std::fs::read(folder.join("song.txt")).unwrap(), txt_before);
    assert!(!folder.join("video.mp4").exists());
    assert!(!folder.join("song.txt.orig").exists());
}
