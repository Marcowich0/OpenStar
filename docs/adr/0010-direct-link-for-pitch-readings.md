# A Direct link carries a Phone's Pitch readings past the server

Accepted, 2026-12-01. Part of the rework of real-time pitch feedback for the lowest latency; amends [ADR 0005](0005-pitch-detected-on-the-capturing-device.md) (readings no longer always go through the server) and builds on [ADR 0008](0008-readings-bypass-the-party-task.md) (the relay is the fallback and the signalling).

Each Phone whose mic is on opens a Direct link to the Stage: a WebRTC data channel, unordered and never retransmitted (`ordered: false, maxRetransmits: 0`), that carries its Pitch readings and clock pings straight to the Stage page. The server only relays the steps that set it up (`rtcSignal`, `stageRtcSignal`), by the same sending-Mic rules as readings. The WebSocket stays the way whenever the link is not open or stalls, and the Stage takes readings from either way through one gate.

Recorded reasons: over Wi-Fi a TCP connection holds every later reading behind one lost packet until it is retransmitted (head-of-line blocking, often 100–300 ms), and every reading also crosses the server. The judged point (ADR 0009) sizes the visible lag to the worst lateness of the last 2 s, so each such stall widens the gap between the head ball and the playhead for seconds, and holds scoring. An unordered channel without retransmits delivers each reading on its own: a lost one is lost (and the next message repeats it), and nothing waits behind it.

ADR 0005 rejected a data channel because an A/B run showed the Wi-Fi radio stalls both transports alike. That still holds for a radio that stops for a moment; it is not what a lost packet does to TCP, and before ADR 0009 the drawing hid stalls with a guess, so they did not set the lag. Measured with `scripts/bench-direct-link.sh` (a Phone in its own network namespace behind a veth with `tc netem` both ways, the server and the Stage unimpaired, the real app in Chromium, 60 s of readings per run, about 5 170 readings each), the lateness of each reading the Stage takes, from capture to arrival, in ms. "Display delay" is the worst lateness of each 2 s, the judged point's `D` (ADR 0009): its mean over the run and its largest.

| Phone's link (both ways)                        | Way         | p50  | p95  | p99   | max   | display delay mean / max | not taken |
| ----------------------------------------------- | ----------- | ---- | ---- | ----- | ----- | ------------------------ | --------- |
| clean                                           | WebSocket   | 29.0 | 33.5 | 34.8  | 38.9  | 35.9 / 38.9              | 0 %       |
|                                                 | Direct link | 29.0 | 33.5 | 35.5  | 40.6  | 36.7 / 40.6              | 0 %       |
| 3 ± 2 ms, 1 % loss                              | WebSocket   | 32.0 | 37.9 | 53.8  | 246.5 | 62.1 / 246.5             | 0 %       |
|                                                 | Direct link | 31.8 | 37.1 | 39.7  | 54.0  | 43.8 / 54.0              | 0 %       |
| 5 ± 4 ms, 3 % loss                              | WebSocket   | 35.2 | 67.5 | 269.2 | 710.3 | 146.6 / 710.3            | 0 %       |
|                                                 | Direct link | 33.7 | 40.7 | 46.7  | 64.4  | 49.5 / 64.4              | 0 %       |
| 5 ± 3 ms, bursty loss (Gilbert-Elliott, ~2.3 %) | WebSocket   | 34.6 | 69.2 | 297.1 | 711.2 | 148.7 / 711.2            | 0 %       |
|                                                 | Direct link | 34.1 | 40.2 | 44.7  | 63.1  | 50.0 / 63.1              | 0.17 %    |

About 29 ms of every figure is the detector's half window and the audio path, the same both ways. Over the WebSocket each lost packet holds every later reading until TCP retransmits it (at least its 200 ms minimum timeout), which sets the display delay for the next 2 s; over the link a lost message is covered by the repeats in the next one.

## How it works

- **Setting up.** The Phone offers once its mic is open (so the browser shows its real host address rather than an mDNS name) and the WebSocket is open; the Stage answers. No ICE servers: host candidates only, so nothing leaves the local network, and where the two cannot reach each other (another network, client isolation on guest Wi-Fi) the link never opens and readings go over the WebSocket. One side's real address is enough: the other side's checks come back as peer-reflexive candidates, so a Stage that only shows an mDNS name still connects. `link` numbers each attempt so steps of an old one are ignored. An attempt that does not open in 10 s, a `close` from the Stage, a closed channel or a failed connection is retried after 1 s, doubling to 30 s.
- **What it carries** (`web/src/pitch/directLink/wire.ts`): binary messages of float64s, so a reading arrives exactly as over the WebSocket. A readings message carries the new reading and the two before it, so one lost message loses nothing. A ping is answered at once on the link with a pong. The Stage acks the newest capture time it has taken from the Phone, at most every 40 ms. The channel's label names the format's version; the Stage refuses another.
- **The gate** (`readingGate.ts`): every relayed reading passes it, by either way, before the Pitch router and the reading listeners. A reading goes through only when its capture time is newer than every one taken before from its Mic, so duplicates and overtaken readings are dropped and the Pitch buffer and the judged point still see each Mic's readings in Song-time order. A reading stamped more than 1 s ahead of the Stage's clock (stamped for a Stage page that has gone) passes as before and never moves the gate.
- **Switching without losing readings.** WebSocket to link: the faster link would overtake readings still on the WebSocket, so the link's messages name a barrier, the last reading sent over the WebSocket, and the gate holds them until that one is through (at most 200 ms). Link to WebSocket: when the channel closes, every reading the Stage has not acked goes again over the WebSocket. When the Stage says nothing on the link for 150 ms while the Phone sends (Wi-Fi trouble), the Phone sends the unacked readings again over the WebSocket and every reading and ping both ways until an ack comes back; the gate drops the second copy. A reading also goes both ways while the channel still holds bytes from the previous send (`bufferedAmount`): after a burst of loss the channel's congestion control holds messages back for tens of milliseconds without falling silent for 150 ms (measured: with netem's correlated loss the link's p95 was 71 ms before this rule).
- **Clock sync.** Readings are stamped on the Stage's clock on the Phone, so the way a reading takes does not change it. Pings go on the link when it carries, and both ways while it stalls; a pong by either way is one sample, and the sync takes the sample with the quickest round trip, which the link gives (no server hop, no head-of-line wait).
- **Lost Mics, pages and Stages behave as before.** The lost-Mic signals (`micClosed`, `micPage`) still come from the server. The link closes when the mic stops (a hidden page, Turn off), when the Phone's WebSocket drops (its close is the Mic closed signal, and the Stage closes that Mic's link on `micClosed`, so no reading arrives by the link after it), and when the active Stage changes: the relay tells every connection that has signalled (`rtcStageChanged`), and the Phone offers the new Stage at once. A page that stops being the Stage closes all its links, and only the active Stage answers.

## Rejected alternatives

- Readings over the link only, no fallback: a Phone that cannot reach the Stage directly (client isolation, another network, no WebRTC) would have no readings at all.
- Sending every reading both ways all the time: twice the traffic on the radio that is already the bottleneck, and the WebSocket copy would still stall behind lost packets.
- A reorder buffer at the Stage that waits for missing readings: every lost reading would cost the wait in lateness; repeats and the barrier cover the cases that matter without waiting.
- Ordering by a sequence number instead of the capture time: a new field on the wire for both ways, while the capture time already orders a Mic's readings.
- A STUN server for reflexive candidates: nothing may leave the network, and a LAN needs none.

## Consequences

- The Stage's WebSocket no longer sees most Phone readings; anything that counts them listens to the live store (`onPitchReading`, which also says the way each came) or the gate's counts.
- A Mic bridge still sends over its WebSocket only.
- The Phone's mic diagnostics show which way readings go (`path`: `webSocket`, `directLink` or `both`).

## Where it shows up

- `web/src/pitch/directLink/` (`phoneLink.ts`, `stageLinks.ts`, `readingGate.ts`, `wire.ts`), `web/src/live/liveStore.ts` (the gate), `web/src/phone/mic/phoneMic.ts`, `web/src/live/browserLive.ts`.
- `RtcSignal` in `crates/protocol/src/pitch.rs`; `crates/server/src/live/relay.rs`.
- `crates/server/tests/direct_link.rs`, `web/src/pitch/directLink/*.test.ts`, `e2e/tests/direct-link.spec.ts`, `scripts/bench-direct-link.sh`.
