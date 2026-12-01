//! The reading relay's fast path (ADR 0008,
//! `docs/adr/0008-readings-bypass-the-party-task.md`): Pitch readings, clock pings,
//! the Stage's clock pongs and Mic page reports go from the connection that
//! sent them straight to the connection they are for, without waiting on the
//! live Party task. They are relayed, not Party state: the relay never
//! changes one, never scores and never touches SQLite.
//!
//! The task decides who may send as which Mic and which connection is the
//! Stage, and publishes it here as [`Routes`] whenever that changes. The
//! relay keeps the rest of what relaying needs: which connection last sent
//! for each Phone's Mic (its pongs and Mic report go there, and its close is
//! a Mic closed only while it is that one) and each connection's priority
//! lane. One short lock guards it all. It is held only for map lookups, a
//! JSON encode and a `try_send`, never across an `await`, so a reading is
//! routed by the routes in force at the instant it is queued: none is sent
//! by a stale view to a Stage that has moved or for a Mic that has closed.
//!
//! Every message for a Mic travels on its connection's priority lane, which
//! the connection writes before anything else ([`super::connection`]), so a
//! reading never waits behind a whole Party snapshot.
//!
//! Each connection sends its own messages in order. A message that changes
//! who that connection sends as (a `hello`, a join, a bridge's hello or
//! interfaces) goes through the task, so the readings behind it go through
//! the task too until the task has finished it ([`Relay::relay`]'s
//! `ordered`): they queue behind it, as they did before the fast path, and
//! are neither dropped nor sent ahead of it.
//!
//! The steps of a Phone's Direct link (ADR 0010,
//! `docs/adr/0010-direct-link-for-pitch-readings.md`) are relayed here too,
//! by the same rules: a Phone's `rtcSignal` goes to the Stage naming the Mic
//! its connection sends as (and claims it, like a reading), and the Stage's
//! `stageRtcSignal` goes to the connection that last sent for that Phone's
//! Mic, like a pong. When the active Stage changes, every connection that
//! has sent a step is told (`rtcStageChanged`), so no Direct link stays with
//! a Stage the server no longer relays to, and an offer dropped while there
//! was no Stage is made again.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::extract::ws::Utf8Bytes;
use openstar_protocol::bridge::BridgeId;
use openstar_protocol::{BridgeLocalMic, ClientMessage, MicId, PhoneId, RtcSignal, ServerMessage};
use tokio::sync::{Notify, mpsc};

use super::hub::{ConnectionId, encode};

/// Who may send readings as which Mic, and where they go: decided by the
/// live Party task and published to the relay whenever it changes.
#[derive(Default, Clone, PartialEq)]
pub(super) struct Routes {
    /// The active Stage's connection, while one is open.
    pub stage: Option<ConnectionId>,
    /// The Phone id each connection presented.
    pub phones: HashMap<ConnectionId, PhoneId>,
    /// Connections opened on `/ws/bridge`: they send as a bridge's Local
    /// mic or not at all, never as a Phone.
    pub bridge_sockets: HashSet<ConnectionId>,
    /// Approved bridges that are open, by connection.
    pub bridges: HashMap<ConnectionId, BridgeRoute>,
}

/// What an open, approved bridge offers.
#[derive(Clone, PartialEq)]
pub(super) struct BridgeRoute {
    pub bridge_id: BridgeId,
    /// Each hardware channel it offers, with its Local mic id.
    pub local_mics: Vec<(BridgeLocalMic, String)>,
}

impl BridgeRoute {
    fn mic(&self, local_mic: &BridgeLocalMic) -> Option<MicId> {
        self.local_mics
            .iter()
            .find(|(offered, _)| offered == local_mic)
            .map(|(_, local_mic_id)| MicId::Bridge {
                bridge_id: self.bridge_id.clone(),
                local_mic_id: local_mic_id.clone(),
            })
    }
}

/// A connection's priority lane: the relay's way to it.
pub(super) struct Lane {
    pub sender: mpsc::Sender<Utf8Bytes>,
    /// Notified to drop the connection: its handler closes the socket.
    pub drop_signal: Arc<Notify>,
}

/// What became of a message offered to [`Relay::relay`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Offered {
    /// Relayed, or dropped under the drop rules.
    Relayed,
    /// Not a message the relay takes: it goes to the task.
    NotForTheRelay,
    /// An earlier message of this connection is still with the task: this
    /// one goes there too, behind it.
    Behind,
    /// A clock pong or a Direct link step for a Phone from a connection
    /// that is not the active Stage.
    NotTheStage,
}

/// The relay, shared by the live task and every connection handler.
#[derive(Default)]
pub struct Relay {
    table: Mutex<Table>,
}

#[derive(Default)]
struct Table {
    routes: Routes,
    lanes: HashMap<ConnectionId, Lane>,
    /// Phone Mics: each Phone whose connection has sent a reading, a clock
    /// ping, a Mic page report or a Mic report request, with the connection
    /// that sent the latest one (a reconnect or a second tab of the same
    /// Phone takes it over).
    claims: HashMap<PhoneId, ConnectionId>,
    /// The last of each connection's ordered messages the task finished.
    finished: HashMap<ConnectionId, u64>,
    /// Phone connections that have sent a Direct link step: they hear
    /// `rtcStageChanged`.
    signalled: HashSet<ConnectionId>,
}

/// Whether `message` may change who its connection sends as: it goes
/// through the task, and that connection's readings wait for it.
pub fn orders(message: &ClientMessage) -> bool {
    matches!(
        message,
        ClientMessage::Hello { .. }
            | ClientMessage::Join { .. }
            | ClientMessage::BridgeHello { .. }
            | ClientMessage::BridgeInterfaces { .. }
    )
}

impl Relay {
    fn table(&self) -> MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Relays a message from connection `id`, if it is one the relay takes.
    /// From a handler, `ordered` is the number of ordered messages it has
    /// sent the task: until the task has finished them all, the message is
    /// [`Offered::Behind`]. The task passes `None`.
    pub fn relay(
        &self,
        id: ConnectionId,
        message: &ClientMessage,
        ordered: Option<u64>,
    ) -> Offered {
        let relayed = matches!(
            message,
            ClientMessage::PitchReading { .. }
                | ClientMessage::ClockPing { .. }
                | ClientMessage::MicPage { .. }
                | ClientMessage::ClockPong { .. }
                | ClientMessage::RtcSignal { .. }
                | ClientMessage::StageRtcSignal { .. }
        );
        if !relayed {
            return Offered::NotForTheRelay;
        }
        let mut table = self.table();
        if let Some(ordered) = ordered
            && ordered > table.finished.get(&id).copied().unwrap_or(0)
        {
            return Offered::Behind;
        }
        match message {
            ClientMessage::PitchReading { reading, local_mic } => {
                if let Some(mic) = table.sending_mic(id, local_mic.as_ref()) {
                    table.send_to_stage(&ServerMessage::PitchReading {
                        mic,
                        reading: *reading,
                    });
                }
            }
            ClientMessage::ClockPing { t0, local_mic } => {
                if let Some(mic) = table.sending_mic(id, local_mic.as_ref()) {
                    table.send_to_stage(&ServerMessage::ClockPing { mic, t0: *t0 });
                }
            }
            ClientMessage::MicPage { visible } => {
                if let Some(mic) = table.acting_mic(id) {
                    table.send_to_stage(&ServerMessage::MicPage {
                        mic,
                        visible: *visible,
                    });
                }
            }
            ClientMessage::ClockPong { mic, t0, ts, epoch } => {
                if table.routes.stage != Some(id) {
                    return Offered::NotTheStage;
                }
                table.pong(mic, *t0, *ts, *epoch);
            }
            ClientMessage::RtcSignal { signal } => {
                // A Phone's only: never from a bridge socket.
                if signal.fits()
                    && !table.routes.bridge_sockets.contains(&id)
                    && let Some(mic) = table.acting_mic(id)
                {
                    table.signalled.insert(id);
                    table.send_to_stage(&ServerMessage::RtcSignal {
                        mic,
                        signal: signal.clone(),
                    });
                }
            }
            ClientMessage::StageRtcSignal { mic, signal } => {
                if table.routes.stage != Some(id) {
                    return Offered::NotTheStage;
                }
                table.rtc_signal(mic, signal);
            }
            _ => unreachable!("checked above"),
        }
        Offered::Relayed
    }

    /// A new connection's priority lane.
    pub(super) fn add(&self, id: ConnectionId, lane: Lane) {
        self.table().lanes.insert(id, lane);
    }

    /// The task's routes, in force from now on. When the active Stage is
    /// now another connection or none, or one opened where there was none,
    /// every connection that has sent a Direct link step hears
    /// `rtcStageChanged`, behind the readings already relayed.
    pub(super) fn publish(&self, routes: Routes) {
        let mut table = self.table();
        let stage_changed = table.routes.stage != routes.stage;
        table.routes = routes;
        if stage_changed {
            let told: Vec<ConnectionId> = table.signalled.iter().copied().collect();
            for id in told {
                table.deliver(id, &ServerMessage::RtcStageChanged);
            }
        }
    }

    /// The task finished connection `id`'s ordered message number `seq`.
    pub(super) fn finished(&self, id: ConnectionId, seq: u64) {
        let mut table = self.table();
        let finished = table.finished.entry(id).or_default();
        *finished = (*finished).max(seq);
    }

    /// Connection `id` closed: its lane goes, and each Phone Mic it was the
    /// one sending for is reported closed to the Stage.
    pub(super) fn remove(&self, id: ConnectionId) {
        let mut table = self.table();
        table.lanes.remove(&id);
        table.finished.remove(&id);
        table.signalled.remove(&id);
        let closed: Vec<PhoneId> = table
            .claims
            .iter()
            .filter(|&(_, &connection)| connection == id)
            .map(|(phone_id, _)| phone_id.clone())
            .collect();
        for phone_id in closed {
            table.claims.remove(&phone_id);
            table.send_to_stage(&ServerMessage::MicClosed {
                mic: MicId::Phone { phone_id },
            });
        }
    }

    /// The Mic connection `id`'s Phone sends as, which it now sends for
    /// (see [`Table::acting_mic`]).
    pub(super) fn claim(&self, id: ConnectionId) -> Option<MicId> {
        self.table().acting_mic(id)
    }

    /// The connection that last sent for `phone_id`'s Mic.
    pub(super) fn claimant(&self, phone_id: &PhoneId) -> Option<ConnectionId> {
        self.table().claims.get(phone_id).copied()
    }

    /// Sends a Mic's message (a bridge's Local mic closed) to the active
    /// Stage on its priority lane, behind the readings already relayed.
    pub(super) fn send_to_stage(&self, message: &ServerMessage) {
        self.table().send_to_stage(message);
    }

    /// Forgets every lane and route: the task stopped.
    pub(super) fn clear(&self) {
        *self.table() = Table::default();
    }
}

impl Table {
    /// The Mic a reading or ping from connection `id` is relayed as: one of
    /// an approved, open bridge's Local mics on a bridge socket (never a
    /// Phone), otherwise the Phone's ([`Self::acting_mic`]). `None` drops it.
    fn sending_mic(
        &mut self,
        id: ConnectionId,
        local_mic: Option<&BridgeLocalMic>,
    ) -> Option<MicId> {
        if self.routes.bridge_sockets.contains(&id) {
            self.routes.bridges.get(&id)?.mic(local_mic?)
        } else {
            self.acting_mic(id)
        }
    }

    /// The Mic connection `id` sends as: the Phone id it presented, now
    /// that connection's Mic. `None` for a connection that presented no
    /// Phone id: what it sends for a Mic is dropped.
    fn acting_mic(&mut self, id: ConnectionId) -> Option<MicId> {
        let phone_id = self.routes.phones.get(&id)?.clone();
        self.claims.insert(phone_id.clone(), id);
        Some(MicId::Phone { phone_id })
    }

    /// The Stage's pong: to the connection that last sent for a Phone's
    /// Mic, or to the open connection of the bridge offering that Local
    /// mic, naming it. Dropped when the Mic has gone.
    fn pong(&mut self, mic: &MicId, t0: f64, ts: f64, epoch: f64) {
        let target = match mic {
            MicId::Phone { phone_id } => self.claims.get(phone_id).map(|&id| (id, None)),
            MicId::Bridge {
                bridge_id,
                local_mic_id,
            } => self.routes.bridges.iter().find_map(|(&id, bridge)| {
                (&bridge.bridge_id == bridge_id)
                    .then(|| {
                        bridge
                            .local_mics
                            .iter()
                            .find(|(_, offered)| offered == local_mic_id)
                            .map(|(local_mic, _)| (id, Some(local_mic.clone())))
                    })
                    .flatten()
            }),
        };
        if let Some((id, local_mic)) = target {
            self.deliver(
                id,
                &ServerMessage::ClockPong {
                    t0,
                    ts,
                    epoch,
                    local_mic,
                },
            );
        }
    }

    /// The Stage's Direct link step for a Phone's Mic: to the connection that
    /// last sent for it, naming it. Dropped when it has gone, is a bridge's,
    /// or is too long.
    fn rtc_signal(&mut self, mic: &MicId, signal: &RtcSignal) {
        let MicId::Phone { phone_id } = mic else {
            return;
        };
        if !signal.fits() {
            return;
        }
        if let Some(&id) = self.claims.get(phone_id) {
            self.deliver(
                id,
                &ServerMessage::RtcSignal {
                    mic: mic.clone(),
                    signal: signal.clone(),
                },
            );
        }
    }

    /// To the active Stage, if one is open; dropped, not queued, otherwise.
    fn send_to_stage(&mut self, message: &ServerMessage) {
        if let Some(stage) = self.routes.stage {
            self.deliver(stage, message);
        }
    }

    /// Queues `message` on connection `id`'s lane without waiting. A
    /// connection whose lane is full is dropped, like one whose ordinary
    /// queue is ([`super::hub`]): its browser reconnects.
    fn deliver(&mut self, id: ConnectionId, message: &ServerMessage) {
        let Some(lane) = self.lanes.get(&id) else {
            return;
        };
        let Some(text) = encode(message) else {
            return;
        };
        match lane.sender.try_send(text) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => {
                tracing::warn!(
                    connection = id,
                    "dropping a WebSocket connection that is not keeping up with readings"
                );
                if let Some(lane) = self.lanes.remove(&id) {
                    lane.drop_signal.notify_one();
                }
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                self.lanes.remove(&id);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use openstar_protocol::PitchReading;

    use super::*;

    fn lane(capacity: usize) -> (Lane, mpsc::Receiver<Utf8Bytes>, Arc<Notify>) {
        let (sender, receiver) = mpsc::channel(capacity);
        let drop_signal = Arc::new(Notify::new());
        let lane = Lane {
            sender,
            drop_signal: Arc::clone(&drop_signal),
        };
        (lane, receiver, drop_signal)
    }

    fn reading() -> ClientMessage {
        ClientMessage::PitchReading {
            reading: PitchReading {
                capture_ms: 1.0,
                pitch: Some(60.0),
                clarity: 0.9,
                loudness: -20.0,
            },
            local_mic: None,
        }
    }

    /// A relay with Stage connection 0 and Phone `p` on connection 1.
    fn relay(stage_capacity: usize) -> (Relay, mpsc::Receiver<Utf8Bytes>, Arc<Notify>) {
        let relay = Relay::default();
        let (stage, received, dropped) = lane(stage_capacity);
        relay.add(0, stage);
        relay.publish(Routes {
            stage: Some(0),
            phones: HashMap::from([(1, PhoneId("p".into()))]),
            ..Routes::default()
        });
        (relay, received, dropped)
    }

    #[tokio::test]
    async fn a_stage_whose_lane_is_full_is_dropped() {
        let (relay, mut received, dropped) = relay(2);
        for _ in 0..3 {
            assert_eq!(relay.relay(1, &reading(), None), Offered::Relayed);
        }
        // The third did not fit: the Stage's handler is told to close.
        tokio::time::timeout(std::time::Duration::from_secs(1), dropped.notified())
            .await
            .expect("the Stage is dropped");
        assert!(received.recv().await.is_some());
        assert!(received.recv().await.is_some());
        // Its lane is gone with it.
        assert!(received.recv().await.is_none());
    }

    #[test]
    fn readings_wait_behind_an_ordered_message_until_the_task_has_finished_it() {
        let (relay, mut received, _dropped) = relay(8);
        assert_eq!(relay.relay(1, &reading(), Some(0)), Offered::Relayed);
        assert_eq!(relay.relay(1, &reading(), Some(1)), Offered::Behind);
        relay.finished(1, 1);
        assert_eq!(relay.relay(1, &reading(), Some(1)), Offered::Relayed);
        assert_eq!(
            relay.relay(1, &ClientMessage::NewParty, Some(1)),
            Offered::NotForTheRelay
        );
        assert!(received.try_recv().is_ok());
        assert!(received.try_recv().is_ok());
        assert!(received.try_recv().is_err());
    }

    #[test]
    fn only_the_last_connection_to_send_for_a_phone_closes_its_mic() {
        let (relay, mut received, _dropped) = relay(8);
        let mut routes = Routes {
            stage: Some(0),
            phones: HashMap::from([(1, PhoneId("p".into())), (2, PhoneId("p".into()))]),
            ..Routes::default()
        };
        relay.publish(routes.clone());
        relay.relay(1, &reading(), None);
        relay.relay(2, &reading(), None);
        routes.phones.remove(&1);
        relay.publish(routes);
        relay.remove(1);
        let texts: Vec<String> = std::iter::from_fn(|| received.try_recv().ok())
            .map(|text| text.as_str().to_owned())
            .collect();
        assert_eq!(texts.len(), 2, "two readings and no Mic closed: {texts:?}");
        relay.remove(2);
        let closed = received.try_recv().unwrap();
        assert!(closed.as_str().contains("micClosed"), "{}", closed.as_str());
    }
}
