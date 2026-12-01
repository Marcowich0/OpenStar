//! One WebSocket connection: relays what the browser sends for a Mic
//! straight to where it goes ([`super::relay`]), forwards everything else to
//! the live-state task as commands, and writes what the hub and the relay
//! queue for it. It holds no live state and no lock of its own.

use axum::extract::ws::{Message, Utf8Bytes, WebSocket};
use openstar_protocol::ClientMessage;

use super::relay::{self, Offered};
use super::{LiveHandle, Role};
use crate::clock::Clock;

pub async fn run(mut socket: WebSocket, live: LiveHandle, role: Role, clock: Clock) {
    let Some(mut connection) = live.connect(role, clock.now_millis()).await else {
        return;
    };
    let id = connection.id;
    // The live state is always the first message: the priority lane waits
    // until it has been written.
    let mut greeted = false;
    // How many ordered messages this connection has sent the task.
    let mut ordered = 0;
    loop {
        // Biased: a drop first, then the priority lane, then the rest.
        let text = tokio::select! {
            biased;
            () = connection.dropped.notified() => break,
            urgent = connection.urgent.recv(), if greeted => {
                // The relay dropped the lane: the connection is dropped.
                let Some(text) = urgent else { break };
                text
            }
            outgoing = connection.outgoing.recv() => {
                let Some(text) = outgoing else { break };
                greeted = true;
                text
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if !received(&live, id, &clock, &text, &mut ordered).await {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => {}
                }
                continue;
            }
        };
        if !write(&mut socket, &connection.dropped, text).await {
            break;
        }
    }
    live.disconnect(id).await;
}

/// Writes one message; false when the socket failed or the connection was
/// dropped meanwhile (a stalled socket must not keep a dropped connection
/// alive).
async fn write(socket: &mut WebSocket, dropped: &tokio::sync::Notify, text: Utf8Bytes) -> bool {
    tokio::select! {
        sent = socket.send(Message::Text(text)) => sent.is_ok(),
        () = dropped.notified() => false,
    }
}

/// Handles one message from the browser; false once the task has stopped.
async fn received(
    live: &LiveHandle,
    id: super::hub::ConnectionId,
    clock: &Clock,
    text: &str,
    ordered: &mut u64,
) -> bool {
    let message = serde_json::from_str::<ClientMessage>(text).map_err(|error| {
        tracing::debug!(%error, "rejecting a WebSocket message that is not a ClientMessage");
    });
    let now_ms = clock.now_millis();
    let Ok(message) = message else {
        return live.received(id, now_ms, Err(()), None).await;
    };
    match live.relay().relay(id, &message, Some(*ordered)) {
        Offered::Relayed => true,
        // The task refuses it.
        Offered::NotTheStage => live.received(id, now_ms, Ok(message), None).await,
        Offered::Behind => {
            *ordered += 1;
            live.received(id, now_ms, Ok(message), Some(*ordered)).await
        }
        Offered::NotForTheRelay if relay::orders(&message) => {
            *ordered += 1;
            live.received(id, now_ms, Ok(message), Some(*ordered)).await
        }
        Offered::NotForTheRelay => live.received(id, now_ms, Ok(message), None).await,
    }
}
