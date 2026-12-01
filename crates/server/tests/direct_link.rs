//! The steps of a Phone's Direct link (ADR 0010) over real WebSockets: the
//! server relays them by the same rules as Pitch readings. A Phone's step
//! reaches the active Stage naming the Phone's Mic, values untouched; the
//! Stage's step goes to that Phone alone, and only the active Stage may send
//! one; nothing is queued while there is no Stage; over-long steps and a Mic
//! bridge's are dropped; a Phone that has only signalled is still reported
//! closed; and every Phone that has signalled hears when the active Stage
//! changes.

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use futures_util::StreamExt;
use openstar_protocol::{ClientMessage, MicId, PhoneId, RtcSignal, ServerMessage, UserMessage};
use openstar_test_harness::{TestApp, WsClient};

/// Closes a browser's WebSocket and waits until the server has closed its end.
async fn close(socket: WsClient) {
    let mut socket = socket.into_socket();
    socket.close(None).await.unwrap();
    while socket.next().await.is_some_and(|frame| frame.is_ok()) {}
}

async fn skip_greeting(socket: &mut WsClient) {
    assert!(matches!(
        socket.recv().await,
        ServerMessage::LiveState { .. }
    ));
}

/// Asserts that nothing arrived on `socket` before the answer to a ping.
async fn heard_nothing(socket: &mut WsClient) {
    socket.send(&ClientMessage::Ping { nonce: 77 }).await;
    assert_eq!(socket.recv().await, ServerMessage::Pong { nonce: 77 });
}

/// The Stage on a fresh server, after its greeting and the Party it started.
async fn open_stage(app: &TestApp) -> WsClient {
    let mut stage = app.connect_stage().await;
    skip_greeting(&mut stage).await;
    assert!(matches!(
        stage.recv().await,
        ServerMessage::PartyChanged { .. }
    ));
    stage
}

/// A browser that presented a Phone id of its own.
async fn open_phone(app: &TestApp) -> WsClient {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let phone_id = PhoneId(format!("link-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
    let mut phone = app.connect_ws().await;
    skip_greeting(&mut phone).await;
    phone.send(&ClientMessage::Hello { phone_id }).await;
    assert!(matches!(
        phone.recv().await,
        ServerMessage::PhoneStatus { .. }
    ));
    phone
}

fn offer(link: u32) -> RtcSignal {
    RtcSignal::Offer {
        link,
        sdp: "v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\ns=-\r\n".into(),
    }
}

fn candidate(link: u32) -> RtcSignal {
    RtcSignal::Candidate {
        link,
        candidate: "candidate:1 1 udp 2122260223 192.168.1.20 51234 typ host".into(),
        sdp_mid: Some("0".into()),
        sdp_m_line_index: Some(0),
    }
}

async fn signal_at(socket: &mut WsClient) -> (MicId, RtcSignal) {
    match socket.recv().await {
        ServerMessage::RtcSignal { mic, signal } => (mic, signal),
        other => panic!("expected a Direct link step, got {other:?}"),
    }
}

/// The next message on `socket` that is not a Party or change notice.
async fn next_relayed(socket: &mut WsClient) -> ServerMessage {
    loop {
        match tokio::time::timeout(Duration::from_secs(5), socket.recv())
            .await
            .expect("a message within 5 s")
        {
            ServerMessage::Changed { .. }
            | ServerMessage::PartyChanged { .. }
            | ServerMessage::Volume { .. } => {}
            message => return message,
        }
    }
}

#[tokio::test]
async fn a_phones_offer_and_candidates_reach_the_stage_naming_its_mic_unchanged() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let mut phone = open_phone(&app).await;
    let mut bystander = open_phone(&app).await;

    phone
        .send(&ClientMessage::RtcSignal { signal: offer(3) })
        .await;
    phone
        .send(&ClientMessage::RtcSignal {
            signal: candidate(3),
        })
        .await;

    let (mic, first) = signal_at(&mut stage).await;
    assert!(matches!(&mic, MicId::Phone { phone_id } if phone_id.0.starts_with("link-")));
    assert_eq!(first, offer(3));
    let (same_mic, second) = signal_at(&mut stage).await;
    assert_eq!(same_mic, mic);
    assert_eq!(second, candidate(3));
    heard_nothing(&mut stage).await;
    heard_nothing(&mut bystander).await;
    heard_nothing(&mut phone).await;
}

#[tokio::test]
async fn the_stages_answer_goes_to_that_phone_alone() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let mut phone = open_phone(&app).await;
    let mut other = open_phone(&app).await;

    phone
        .send(&ClientMessage::RtcSignal { signal: offer(1) })
        .await;
    let (mic, _) = signal_at(&mut stage).await;
    let answer = RtcSignal::Answer {
        link: 1,
        sdp: "v=0\r\n".into(),
    };
    stage
        .send(&ClientMessage::StageRtcSignal {
            mic: mic.clone(),
            signal: answer.clone(),
        })
        .await;
    stage
        .send(&ClientMessage::StageRtcSignal {
            mic: mic.clone(),
            signal: RtcSignal::Close { link: 1 },
        })
        .await;

    assert_eq!(signal_at(&mut phone).await, (mic.clone(), answer));
    assert_eq!(
        signal_at(&mut phone).await,
        (mic, RtcSignal::Close { link: 1 })
    );
    heard_nothing(&mut other).await;
    heard_nothing(&mut stage).await;
}

#[tokio::test]
async fn only_the_active_stage_may_send_a_phone_a_step() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let mut phone = open_phone(&app).await;
    let mut impostor = open_phone(&app).await;

    phone
        .send(&ClientMessage::RtcSignal { signal: offer(1) })
        .await;
    let (mic, _) = signal_at(&mut stage).await;
    impostor
        .send(&ClientMessage::StageRtcSignal {
            mic,
            signal: candidate(1),
        })
        .await;

    assert_eq!(
        impostor.recv().await,
        ServerMessage::Rejected {
            reason: UserMessage::NotTheStage
        }
    );
    heard_nothing(&mut phone).await;
}

#[tokio::test]
async fn steps_are_dropped_not_queued_while_there_is_no_stage() {
    let app = TestApp::start().await;
    let mut phone = open_phone(&app).await;
    phone
        .send(&ClientMessage::RtcSignal { signal: offer(1) })
        .await;
    heard_nothing(&mut phone).await;

    let mut stage = open_stage(&app).await;
    heard_nothing(&mut stage).await;
    // The Phone hears that a Stage opened, so it offers again.
    assert_eq!(
        next_relayed(&mut phone).await,
        ServerMessage::RtcStageChanged
    );
}

#[tokio::test]
async fn an_over_long_step_and_a_step_for_a_mic_that_has_gone_are_dropped() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let mut phone = open_phone(&app).await;

    phone
        .send(&ClientMessage::RtcSignal {
            signal: RtcSignal::Offer {
                link: 1,
                sdp: "a".repeat(RtcSignal::MAX_SDP_BYTES + 1),
            },
        })
        .await;
    phone
        .send(&ClientMessage::RtcSignal {
            signal: RtcSignal::Candidate {
                link: 1,
                candidate: "c".repeat(RtcSignal::MAX_CANDIDATE_BYTES + 1),
                sdp_mid: None,
                sdp_m_line_index: None,
            },
        })
        .await;
    heard_nothing(&mut stage).await;

    // Exactly at the limit it is relayed.
    let longest = RtcSignal::Offer {
        link: 2,
        sdp: "a".repeat(RtcSignal::MAX_SDP_BYTES),
    };
    phone
        .send(&ClientMessage::RtcSignal {
            signal: longest.clone(),
        })
        .await;
    let (mic, relayed) = signal_at(&mut stage).await;
    assert_eq!(relayed, longest);

    close(phone).await;
    assert_eq!(
        stage.recv().await,
        ServerMessage::MicClosed { mic: mic.clone() },
        "a Phone that has only signalled is still its Mic's connection"
    );
    stage
        .send(&ClientMessage::StageRtcSignal {
            mic,
            signal: RtcSignal::Close { link: 2 },
        })
        .await;
    heard_nothing(&mut stage).await;
}

#[tokio::test]
async fn a_mic_bridges_step_is_dropped() {
    let app = TestApp::start().await;
    let mut stage = open_stage(&app).await;
    let mut bridge = app.connect_ws_at("/ws/bridge").await;
    bridge
        .send(&ClientMessage::RtcSignal { signal: offer(1) })
        .await;
    heard_nothing(&mut stage).await;
}

#[tokio::test]
async fn every_phone_that_signalled_hears_when_the_active_stage_changes() {
    let app = TestApp::start().await;
    let mut old_stage = open_stage(&app).await;
    let mut phone = open_phone(&app).await;
    let mut silent = open_phone(&app).await;
    phone
        .send(&ClientMessage::RtcSignal { signal: offer(1) })
        .await;
    let (mic, _) = signal_at(&mut old_stage).await;

    let mut new_stage = app.connect_stage().await;
    skip_greeting(&mut new_stage).await;
    assert_eq!(
        next_relayed(&mut phone).await,
        ServerMessage::RtcStageChanged
    );
    assert_eq!(old_stage.recv().await, ServerMessage::StageMoved);

    // The new Stage takes the Phone's next offer; the old one hears nothing.
    phone
        .send(&ClientMessage::RtcSignal { signal: offer(2) })
        .await;
    assert_eq!(
        next_relayed(&mut new_stage).await,
        ServerMessage::RtcSignal {
            mic,
            signal: offer(2)
        }
    );
    heard_nothing(&mut old_stage).await;

    // The Stage closing is a change too.
    close(new_stage).await;
    assert_eq!(
        next_relayed(&mut phone).await,
        ServerMessage::RtcStageChanged
    );

    // A Phone that never offered a link is never told.
    loop {
        silent.send(&ClientMessage::Ping { nonce: 9 }).await;
        match silent.recv().await {
            ServerMessage::Pong { nonce: 9 } => break,
            ServerMessage::RtcStageChanged => panic!("a silent Phone heard rtcStageChanged"),
            _ => {}
        }
    }
}
