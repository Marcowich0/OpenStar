# Pitch readings bypass the live Party task

Accepted, 2026-12-01. Part of the rework of real-time pitch feedback for the lowest latency; amends [ADR 0002](0002-one-task-owns-the-live-party-state.md).

Pitch readings, clock pings, the Stage's clock pongs and Mic page reports no longer go through the live Party task. The connection handler that receives one relays it at once, through a small shared relay (`crates/server/src/live/relay.rs`), onto a priority lane of the connection it is for. The task still decides who may send as which Mic and which connection is the Stage, and publishes that to the relay as routes whenever it changes. The relay keeps only what relaying needs besides: which connection last sent for each Phone's Mic, and each connection's priority lane.

This is the one exception to "one task owns the live state". It is safe because readings are relayed, not Party state: the relay never changes a reading, never scores, never touches SQLite, and changes no Party, Line-up, Queue or Stage. It reads the routes the task wrote and nothing else of the task's.

Recorded reasons: every Mic sends about 100 readings a second, and the task awaits other work in the same loop (database calls such as starting a Party, joins, Mic settings). Behind one slow command every Mic's readings and every clock ping waited. The sing screen judges singing a fixed delay behind the playhead, sized to the readings' worst recent arrival lag, so each stall widened the visible lag for the rest of the Song, and ping jitter hurt clock sync. Measured over loopback with four Phones at 100 readings a second while the Stage started a new Party every 50 ms and the database's write lock was held 20 ms in every 60: p99 arrival lag went from about 20 ms to under 1 ms, the worst from about 34 ms to under 4 ms (`crates/server/tests/reading_relay.rs`, `relay_latency_under_load`).

## How it stays correct

- One short `std::sync::Mutex` guards the relay. It is held for map lookups, a JSON encode and a `try_send`, never across an `await`. A reading is routed by the routes in force at the instant it is queued, so none goes to a Stage after that Stage was told it moved, and none follows its Mic's `micClosed`.
- The task publishes the routes after every command, and at once where a change is followed by an `await` or a Mic closed (a new Stage, a bridge's Local mics closing).
- A message that may change who its own connection sends as (`hello`, `join`, a bridge's hello or interfaces) still goes through the task, and that connection's readings behind it go through the task too until the task has finished it. They wait as they did before, in order, rather than being dropped for a Phone id the task has not seen yet.
- Every message for a Mic (`pitchReading`, `clockPing`, `micPage`, `micClosed`, `clockPong`) travels on the priority lane, so they keep their order with each other. A connection writes its lane before its ordinary queue, but only after its first message, the live state.
- A connection whose lane is full is dropped, like one whose ordinary queue is full.

## Rejected alternatives

- Publishing the routes alone through a `watch` channel or a swapped `Arc`: which connection last sent for a Phone's Mic changes on the reading path, and deciding a Mic closed must see it at once. Sending that back through the task would reopen the wait this removes, or let a `micClosed` follow a newer connection's reading.
- A priority lane only, readings still through the task: the stall is in the task, not the queue.

## Consequences

- A new message for a Mic is relayed in `relay.rs`, not given an arm in the task. Anything that changes the routes must be in `LiveState::publish_routes`.
- The relay is where a Phone's Direct link (a WebRTC data channel to the Stage) falls back to, and it relays the link's signalling ([ADR 0010](0010-direct-link-for-pitch-readings.md)).

## Where it shows up

- `crates/server/src/live/relay.rs` (module docs), `crates/server/src/live/connection.rs`, `crates/server/src/live/hub.rs`, `LiveState::publish_routes` in `crates/server/src/live/mod.rs`.
- `crates/server/tests/reading_relay.rs`, `crates/server/tests/relay.rs`.
