//! The reading relay's fast path (ADR 0008): Pitch readings, clock pings and
//! pongs and Mic page reports go from a connection straight to the Stage's
//! socket, never waiting on the live Party task. Proved here with the task
//! held up in a database call by a write lock taken from outside: readings,
//! pings and pongs still flow, each Mic's in the order it sent them, under
//! the same drop rules as before, and a Phone's readings sent right behind
//! its `hello` wait for the task rather than being dropped.
//!
//! `relay_latency_under_load` (ignored) measures how long readings take
//! from a Phone to the Stage while the task is busy; its numbers are in the
//! pull request that added the fast path.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use openstar_protocol::{ClientMessage, MicId, PhoneId, PitchReading, ServerMessage};
use openstar_test_harness::{TestApp, WsClient};
use tokio_tungstenite::tungstenite::Message;

/// How long a test holds the database's write lock: far longer than any
/// reading may take to reach the Stage.
const HELD: Duration = Duration::from_millis(1500);

/// The longest a reading may take to reach the Stage while the task waits.
const PROMPT: Duration = Duration::from_millis(500);

/// Holds SQLite's write lock on the app's database from another connection
/// until dropped, so the live task's next write waits in `Database::call`.
struct WriteLock {
    release: mpsc::Sender<()>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl WriteLock {
    fn take(appdata: &Path) -> Self {
        let path = appdata.join("openstar.db");
        let (taken_tx, taken) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let thread = std::thread::spawn(move || {
            let conn = rusqlite::Connection::open(path).unwrap();
            conn.execute_batch("BEGIN IMMEDIATE").unwrap();
            taken_tx.send(()).unwrap();
            let _ = released.recv();
            conn.execute_batch("COMMIT").unwrap();
        });
        taken.recv().unwrap();
        Self {
            release,
            thread: Some(thread),
        }
    }
}

impl Drop for WriteLock {
    fn drop(&mut self) {
        let _ = self.release.send(());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

async fn skip_greeting(socket: &mut WsClient) {
    assert!(matches!(
        socket.recv().await,
        ServerMessage::LiveState { .. }
    ));
}

async fn open_stage(app: &TestApp) -> WsClient {
    let mut stage = app.connect_stage().await;
    skip_greeting(&mut stage).await;
    assert!(matches!(
        stage.recv().await,
        ServerMessage::PartyChanged { .. }
    ));
    stage
}

fn next_phone_id() -> PhoneId {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    PhoneId(format!(
        "relay-phone-{}",
        NEXT.fetch_add(1, Ordering::Relaxed)
    ))
}

async fn open_phone_as(app: &TestApp, phone_id: &PhoneId) -> WsClient {
    let mut phone = app.connect_ws().await;
    skip_greeting(&mut phone).await;
    phone
        .send(&ClientMessage::Hello {
            phone_id: phone_id.clone(),
        })
        .await;
    assert!(matches!(
        phone.recv().await,
        ServerMessage::PhoneStatus { .. }
    ));
    phone
}

fn reading(capture_ms: f64) -> ClientMessage {
    ClientMessage::PitchReading {
        reading: PitchReading {
            capture_ms,
            pitch: Some(60.0),
            clarity: 0.9,
            loudness: -20.0,
        },
        local_mic: None,
    }
}

/// The next relayed message at the Stage within `within`, skipping Party
/// changes and other live-state messages.
async fn next_relayed(stage: &mut WsClient, within: Duration) -> ServerMessage {
    tokio::time::timeout(within, async {
        loop {
            let message = stage.recv().await;
            if matches!(
                message,
                ServerMessage::PitchReading { .. }
                    | ServerMessage::ClockPing { .. }
                    | ServerMessage::ClockPong { .. }
                    | ServerMessage::MicClosed { .. }
                    | ServerMessage::MicPage { .. }
            ) {
                return message;
            }
        }
    })
    .await
    .expect("a relayed message in time")
}

/// Holds the write lock, then has the Stage start a new Party: the task
/// waits on the database until the lock is released.
async fn stall_the_task(app: &TestApp, stage: &mut WsClient) -> WriteLock {
    let lock = WriteLock::take(app.appdata_dir());
    stage.send(&ClientMessage::NewParty).await;
    // Give the task time to take the command and reach the database.
    tokio::time::sleep(Duration::from_millis(100)).await;
    lock
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn readings_reach_the_stage_while_the_party_task_waits_on_the_database() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let phone_id = next_phone_id();
    let mut phone = open_phone_as(&app, &phone_id).await;

    let lock = stall_the_task(&app, &mut stage).await;
    let sent = Instant::now();
    for n in 0..20 {
        phone.send(&reading(f64::from(n))).await;
    }
    for n in 0..20 {
        match next_relayed(&mut stage, PROMPT).await {
            ServerMessage::PitchReading { mic, reading } => {
                assert_eq!(
                    mic,
                    MicId::Phone {
                        phone_id: phone_id.clone()
                    }
                );
                assert_eq!(reading.capture_ms, f64::from(n), "in the order sent");
            }
            other => panic!("expected a reading, got {other:?}"),
        }
    }
    assert!(sent.elapsed() < HELD, "relayed while the task still waited");

    // A Mic page report and a clock ping take the same path; the Stage's
    // pong goes back to the Phone at once too.
    phone.send(&ClientMessage::MicPage { visible: false }).await;
    phone
        .send(&ClientMessage::ClockPing {
            t0: 7.0,
            local_mic: None,
        })
        .await;
    assert!(matches!(
        next_relayed(&mut stage, PROMPT).await,
        ServerMessage::MicPage { visible: false, .. }
    ));
    let ServerMessage::ClockPing { mic, t0 } = next_relayed(&mut stage, PROMPT).await else {
        panic!("expected the ping");
    };
    assert_eq!(t0, 7.0);
    stage
        .send(&ClientMessage::ClockPong {
            mic,
            t0,
            ts: 8.0,
            epoch: 9.0,
        })
        .await;
    let pong = tokio::time::timeout(PROMPT, phone.recv())
        .await
        .expect("the pong while the task still waits");
    assert_eq!(
        pong,
        ServerMessage::ClockPong {
            t0: 7.0,
            ts: 8.0,
            epoch: 9.0,
            local_mic: None,
        }
    );
    assert!(sent.elapsed() < HELD);
    drop(lock);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn readings_sent_right_behind_a_hello_wait_for_it_rather_than_being_dropped() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let mut phone = app.connect_ws().await;
    skip_greeting(&mut phone).await;

    let lock = stall_the_task(&app, &mut stage).await;
    let phone_id = next_phone_id();
    // The task cannot read the hello yet: the readings behind it queue
    // behind it, as they did before the fast path, and keep their order.
    phone
        .send(&ClientMessage::Hello {
            phone_id: phone_id.clone(),
        })
        .await;
    for n in 0..5 {
        phone.send(&reading(f64::from(n))).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    drop(lock);
    for n in 0..5 {
        match next_relayed(&mut stage, Duration::from_secs(5)).await {
            ServerMessage::PitchReading { mic, reading } => {
                assert_eq!(
                    mic,
                    MicId::Phone {
                        phone_id: phone_id.clone()
                    }
                );
                assert_eq!(reading.capture_ms, f64::from(n));
            }
            other => panic!("expected a reading, got {other:?}"),
        }
    }
    // Once the hello is done, readings take the fast path again, still in
    // order.
    for n in 5..10 {
        phone.send(&reading(f64::from(n))).await;
    }
    for n in 5..10 {
        let ServerMessage::PitchReading { reading, .. } =
            next_relayed(&mut stage, Duration::from_secs(5)).await
        else {
            panic!("expected a reading");
        };
        assert_eq!(reading.capture_ms, f64::from(n));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn each_mics_readings_keep_their_order_when_several_phones_send_at_once() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let mut phones = Vec::new();
    for _ in 0..4 {
        let phone_id = next_phone_id();
        phones.push((phone_id.clone(), open_phone_as(&app, &phone_id).await));
    }
    let lock = stall_the_task(&app, &mut stage).await;
    const EACH: u32 = 200;
    let senders: Vec<_> = phones
        .into_iter()
        .map(|(phone_id, mut phone)| {
            tokio::spawn(async move {
                for n in 0..EACH {
                    phone.send(&reading(f64::from(n))).await;
                }
                (phone_id, phone)
            })
        })
        .collect();
    let mut next = std::collections::HashMap::<MicId, u32>::new();
    for _ in 0..4 * EACH {
        let ServerMessage::PitchReading { mic, reading } = next_relayed(&mut stage, PROMPT).await
        else {
            panic!("expected a reading");
        };
        let expected = next.entry(mic).or_default();
        assert_eq!(reading.capture_ms, f64::from(*expected), "per-Mic order");
        *expected += 1;
    }
    assert!(next.values().all(|&n| n == EACH));
    for sender in senders {
        sender.await.unwrap();
    }
    drop(lock);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn with_no_stage_readings_are_dropped_not_queued() {
    let app = TestApp::start().await;
    let stage = open_stage(&app).await;
    let mut phone = open_phone_as(&app, &next_phone_id()).await;
    // The Stage closes: what the Phone sends meanwhile goes nowhere.
    let mut socket = stage.into_socket();
    socket.close(None).await.unwrap();
    while socket.next().await.is_some_and(|frame| frame.is_ok()) {}
    // The client sees the close before the server has handled it.
    tokio::time::sleep(Duration::from_millis(200)).await;
    for n in 0..5 {
        phone.send(&reading(f64::from(n))).await;
    }
    // A new Stage hears none of them: nothing was queued.
    let mut stage = app.connect_stage().await;
    skip_greeting(&mut stage).await;
    phone.send(&reading(99.0)).await;
    let ServerMessage::PitchReading { reading, .. } =
        next_relayed(&mut stage, Duration::from_secs(5)).await
    else {
        panic!("expected a reading");
    };
    assert_eq!(reading.capture_ms, 99.0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stage_that_moved_gets_no_reading_after_it_is_told() {
    let app = TestApp::start().await;
    let old = open_stage(&app).await;
    let phone_id = next_phone_id();
    let phone = open_phone_as(&app, &phone_id).await;
    let stop = Arc::new(AtomicBool::new(false));
    // The Phone sends readings all through the takeover.
    let sender = {
        let stop = Arc::clone(&stop);
        tokio::spawn(async move {
            let mut phone = phone;
            let mut n = 0.0;
            while !stop.load(Ordering::Relaxed) {
                phone.send(&reading(n)).await;
                n += 1.0;
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
            phone
        })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    let mut new = app.connect_stage().await;
    // The old Stage: readings, then `stageMoved`, then no more readings.
    let mut old = old.into_socket();
    let mut moved = false;
    let mut last_old = -1.0;
    while let Ok(Some(Ok(frame))) =
        tokio::time::timeout(Duration::from_millis(300), old.next()).await
    {
        let Message::Text(text) = frame else { continue };
        match serde_json::from_str::<ServerMessage>(&text).unwrap() {
            ServerMessage::StageMoved => moved = true,
            ServerMessage::PitchReading { reading, .. } => {
                assert!(!moved, "a reading after stageMoved");
                last_old = reading.capture_ms;
            }
            _ => {}
        }
    }
    assert!(moved);
    // The new Stage: its greeting first, then the readings that follow,
    // with none lost between the two Stages.
    skip_greeting(&mut new).await;
    let ServerMessage::PitchReading { reading, .. } =
        next_relayed(&mut new, Duration::from_secs(5)).await
    else {
        panic!("expected a reading");
    };
    assert!(
        reading.capture_ms <= last_old + 1.0,
        "the new Stage picks up right after the old one ({} after {last_old})",
        reading.capture_ms
    );
    stop.store(true, Ordering::Relaxed);
    sender.await.unwrap();
    let _ = old.close(None).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reconnected_phones_readings_are_not_followed_by_its_old_connections_close() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let phone_id = next_phone_id();
    let old = open_phone_as(&app, &phone_id).await;
    let mut old = old.into_socket();
    old.send(Message::text(serde_json::to_string(&reading(1.0)).unwrap()))
        .await
        .unwrap();
    let ServerMessage::PitchReading { .. } = next_relayed(&mut stage, PROMPT).await else {
        panic!("expected a reading");
    };
    // The Phone is back on a new connection and sends from there; the old
    // one closes only then, while the task is busy.
    let mut new = open_phone_as(&app, &phone_id).await;
    new.send(&reading(2.0)).await;
    let ServerMessage::PitchReading { reading: got, .. } = next_relayed(&mut stage, PROMPT).await
    else {
        panic!("expected a reading");
    };
    assert_eq!(got.capture_ms, 2.0);
    let lock = stall_the_task(&app, &mut stage).await;
    old.close(None).await.unwrap();
    new.send(&reading(3.0)).await;
    let ServerMessage::PitchReading { reading: got, .. } = next_relayed(&mut stage, PROMPT).await
    else {
        panic!("expected a reading");
    };
    assert_eq!(got.capture_ms, 3.0);
    drop(lock);
    // The old connection's close is no Mic closed: the Mic sends from the
    // new one. The next relayed message is the next reading.
    new.send(&reading(4.0)).await;
    let ServerMessage::PitchReading { reading: got, .. } =
        next_relayed(&mut stage, Duration::from_secs(5)).await
    else {
        panic!("expected a reading, not a Mic closed");
    };
    assert_eq!(got.capture_ms, 4.0);
}

/// Percentiles of `lags`, in ms.
fn summary(mut lags: Vec<f64>) -> String {
    lags.sort_by(f64::total_cmp);
    let at = |q: f64| lags[((lags.len() - 1) as f64 * q).round() as usize];
    format!(
        "n={} p50={:.2} p95={:.2} p99={:.2} max={:.2}",
        lags.len(),
        at(0.5),
        at(0.95),
        at(0.99),
        at(1.0)
    )
}

/// Measures how long Pitch readings take from four Phones (100 a second
/// each) to the Stage: idle, and while the Stage starts a new Party every
/// 50 ms with the database slow to write (its write lock taken for 20 ms
/// every 60 ms from outside, like a slow disk's fsync).
/// `cargo test -p openstar-server --test integration reading_relay::relay_latency -- --ignored --nocapture`
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "a measurement, not a check"]
async fn relay_latency_under_load() {
    for loaded in [false, true] {
        let app = TestApp::start().await;
        let stage = open_stage(&app).await;
        let epoch = Instant::now();
        let mut phones = Vec::new();
        for _ in 0..4 {
            phones.push(open_phone_as(&app, &next_phone_id()).await);
        }
        let stop = Arc::new(AtomicBool::new(false));
        let senders: Vec<_> = phones
            .into_iter()
            .map(|phone| {
                let stop = Arc::clone(&stop);
                let (mut tx, mut rx) = phone.into_socket().split();
                // A Phone reads what the server sends it.
                tokio::spawn(
                    async move { while rx.next().await.is_some_and(|frame| frame.is_ok()) {} },
                );
                tokio::spawn(async move {
                    let mut tick = tokio::time::interval(Duration::from_millis(10));
                    while !stop.load(Ordering::Relaxed) {
                        tick.tick().await;
                        let at = epoch.elapsed().as_secs_f64() * 1000.0;
                        let text = serde_json::to_string(&reading(at)).unwrap();
                        tx.send(Message::text(text)).await.unwrap();
                    }
                })
            })
            .collect();
        let (mut stage_tx, mut stage_rx) = stage.into_socket().split();
        let load = loaded.then(|| {
            let stop = Arc::clone(&stop);
            let appdata = app.appdata_dir().to_owned();
            let locker = std::thread::spawn({
                let stop = Arc::clone(&stop);
                move || {
                    let conn = rusqlite::Connection::open(appdata.join("openstar.db")).unwrap();
                    while !stop.load(Ordering::Relaxed) {
                        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
                        std::thread::sleep(Duration::from_millis(20));
                        conn.execute_batch("COMMIT").unwrap();
                        std::thread::sleep(Duration::from_millis(40));
                    }
                }
            });
            let parties = tokio::spawn(async move {
                let text = serde_json::to_string(&ClientMessage::NewParty).unwrap();
                while !stop.load(Ordering::Relaxed) {
                    stage_tx.send(Message::text(text.clone())).await.unwrap();
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            });
            (locker, parties)
        });
        let mut lags = Vec::new();
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            let Ok(Some(Ok(Message::Text(text)))) =
                tokio::time::timeout(Duration::from_secs(1), stage_rx.next()).await
            else {
                continue;
            };
            if let Ok(ServerMessage::PitchReading { reading, .. }) = serde_json::from_str(&text) {
                lags.push(epoch.elapsed().as_secs_f64() * 1000.0 - reading.capture_ms);
            }
        }
        stop.store(true, Ordering::Relaxed);
        for sender in senders {
            sender.await.unwrap();
        }
        if let Some((locker, parties)) = load {
            locker.join().unwrap();
            parties.await.unwrap();
        }
        println!(
            "relay latency, {}: {}",
            if loaded { "task busy" } else { "idle" },
            summary(lags)
        );
    }
}
