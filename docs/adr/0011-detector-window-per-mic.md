# The detector chooses its window per Mic, and Local mics read every 5 ms

Accepted, 2026-12-01. Part of the rework of real-time pitch feedback for the lowest latency; amends the detector and cadence of [ADR 0005](0005-pitch-detected-on-the-capturing-device.md).

A Pitch reading is stamped at the centre of its detector window, so half the window is lag that no transport can remove, and the hop between readings adds up to one more hop. The judged point ([ADR 0009](0009-what-you-see-is-what-you-score.md)) sizes its display delay to the worst recent lateness of the readings, so both show as distance between the head ball and the playhead. Before, every reading came from the newest 2048 samples (21.3 ms of lag at 48 kHz) every 10 ms.

- **Two windows, chosen per Mic.** The reading maker (`crates/detector` `ReadingMaker`) reads the newest 1024 samples (10.7 ms of lag at 48 kHz), or the newest 1536 (16 ms) for a voice too low for them. From the short window it consults the long one when the short one is unclear and not quieter than −70 dBFS, or clearly hears a period longer than a quarter of itself. If the long window then clearly hears such a period (clarity 0.8 or more, longer than 256 samples: under 188 Hz at 48 kHz), the long window takes over. It hands back to the short window after 50 ms of clear periods of at most a fifth of the short window (above 234 Hz at 48 kHz). The choice sticks to the voice: a high voice and its pauses stay in the short window, a low voice in the long one.
- **Each reading carries its window.** A reading says how long its window was (`windowLen`), and the capture clock stamps it at its own centre: `stamp(endFrame, windowLen, sampleRate, handledMs)` in `crates/capture-clock`, the same code natively and as WASM. The spreads of the frame mapping rest on `endFrame` alone, so readings of both lengths share one mapping. The wire `PitchReading` is unchanged: `captureMs` was and is the window's centre on the Stage's clock. A Mic's readings stay in centre order: the one reading whose centre would not come after the previous one's, just after the long window takes over at a 5 ms hop, is not made.
- **Hop per kind of Mic.** A Local mic reads every 5 ms: the Stage browser's own (`createPitchNode(…, { localMic: true })`, its ring drained every 4 ms) and a Mic bridge's (which now also reads its capture every 5 ms). A Phone stays at 10 ms. The Stage's Pitch buffers are sized for 200 readings a second.

## Measured

On the Vocadito excerpts (`fixtures/vocadito/`), octave-folded accuracy within 50 cents:

| Excerpt (f0)              | Before (2048, 10 ms) | Phone (10 ms) | Local mic (5 ms) |
| ------------------------- | -------------------- | ------------- | ---------------- |
| `vocadito_2` (345–416 Hz) | 100.00               | 100.00        | 100.00           |
| `vocadito_4` (95–155 Hz)  | 98.09                | 99.15         | 99.36            |
| `vocadito_6` (203–377 Hz) | 99.39                | 99.79         | 100.00           |
| `vocadito_26` (76–153 Hz) | 94.44                | 95.17         | 95.65            |
| `vocadito_35` (97–186 Hz) | 98.74                | 99.16         | 99.37            |
| Overall                   | 98.27                | 98.78         | 98.99            |
| Overall, voiced only      | 98.23                | 98.78         | 98.95            |

Every floor in `fixtures/vocadito/floors.json` rose to the lower of the two new runs. The synthetic cases (`fixtures/detector/`, C2 to C6, with and without vibrato) keep their limits at both cadences.

The judged point's display delay with a Mic delay of 0 (`web/src/pitch/judgedPointLag.test.ts`: the real WASM reading maker, capture clock, `PitchBuffer` and `JudgedPoint`, at 48 kHz):

| Mic                                        | Before  | After                            |
| ------------------------------------------ | ------- | -------------------------------- |
| Local mic, A4                              | 39.7 ms | 23.7 ms (29.0 ms at a 10 ms hop) |
| Local mic, G2 (long window)                | 39.7 ms | 29.0 ms                          |
| Phone over a modelled Wi-Fi trip, mean gap | 84.9 ms | 74.2 ms (A4), 79.5 ms (G2)       |

Detector cost per reading in Node's WASM (the worklet's engine), 44.1 kHz: a high voice or a quiet room 48–50 µs (before: 110–117 µs, whatever the input), a low voice 108–111 µs, steady noise at −50 dBFS 162 µs (both windows read). Per second of audio on a Phone: 4.2 ms (high voice), 9.4 ms (low voice), 13.9 ms (noise); before: 9.4–9.9 ms. A Local mic makes twice as many readings: 8.2, 18.9 and 27.5 ms. Natively, the mean over the Vocadito excerpts went from 84 to 66 µs per reading.

Calibration takes each tone's onset from the first reading that hears it. Before, that reading's stamp lay about 9.6 ms before the true onset (mean over 97 phases of an A4 with the tone run's 5 ms ramp), so every Mic delay it measured read about 10 ms short. Now it lies +1.1 ms from it on a Phone's cadence and −1.6 ms on a Local mic's (`a_calibration_tones_first_reading_is_stamped_at_its_onset` in `crates/detector/tests/fixtures.rs`).

## Recorded reasons

MPM needs about two periods of the pitch in its window. 1024 samples hold two periods down to about 94 Hz at 48 kHz, but the measurements show they read voices near that limit worse than the old window did (`vocadito_35`, 97–186 Hz, fell to 98.53 % from a fixed 1024 window, and `vocadito_26`, 76–153 Hz, to 77.78 %). A fixed 1536-sample window read every excerpt better than 2048 did (98.86 % overall) and every synthetic tone down to C2 as well, at the same cost: its autocorrelation needs the same 4096-point FFT. So the long window is 1536, not 2048, and the short one serves every voice that stays clear of its limit. The thresholds were tuned on the excerpts, with the clarity at which the long window is consulted set to the scorer's voiced floor (0.5).

The 5 ms hop pays for a Local mic: nothing but the hop, the half window and the drain stands between its sound and the judged point, and the hop cut 5.3 ms of 29. On a Phone the Wi-Fi trip and its jitter make up most of the delay, and every reading costs a radio send (WebSocket relay or the data channel), so doubling them would buy 5 ms of about 75 and is not done. A Mic bridge goes over the network too, but usually wired and to a computer in the room. Its readings have no radio to wake, and it has the CPU, so it reads like the Stage browser's Local mics.

## Rejected alternatives

- **A window per Song, from the Voices' lowest Note, announced by the Stage to every sender.** It needs a new protocol message, and it guesses wrong: scoring folds octaves, so a singer may take a Song an octave (or two) below its Notes, and that singer's voice decides what the detector needs, not the Notes. The window per Mic follows the voice it hears and needs no message.
- **Choosing the window afresh for each reading.** Readings from both windows would interleave: their centres jump back and forth, so the judged point would size its delay to the long window anyway (it covers the worst lateness of the last 2 s), and readings would arrive out of capture order. Sticking to one window per voice keeps the lateness steady.
- **A fixed 1024-sample window.** It fails the low excerpts, above.
- **A third, 512-sample window for high voices.** It would save another 5 ms only for sopranos, with one more switch to tune; the head ball's lag is now dominated by the hop, the drain and the 5 ms margin.
- **A 5 ms hop for Phones.** Above.

## Consequences

- The level meter of a pitch node whose detector is off keeps its own 2048-frame window and 10 ms hop: a meter needs no lower lag. A reading's `zero` (exact digital silence) still comes from it.
- The recorded Phone readings in `fixtures/readings/` were made with a 2048-sample window (by `pitchy`, before this detector). They stay as they are: they pin the scorer and the judged point on real readings, whatever window made them, and they are never re-run through the detector.
- Mic delays measured by Calibration before this change read about 10 ms short. Running Calibration again measures them afresh. Nothing converts stored values: a Mic delay set by hand cannot be told apart, and 10 ms is a small share of a Beat.
- A Phone's detector costs more than before only in steady noise loud enough to be consulted (about 40 % more at −50 dBFS), and less in every other case.

## Where it shows up

- `crates/detector/src/reading.rs` (`ReadingMaker`, the window choice, `SHORT_WINDOW_LEN`, `LONG_WINDOW_LEN`, `PHONE_HOP_MS`, `LOCAL_MIC_HOP_MS`), `crates/detector/src/mpm.rs` (scratch per window length).
- `crates/capture-clock/src/mapping.rs` (`stamp` takes the window length), `crates/detector-wasm` (`openstar_detector_start(sampleRate, localMic)`, `openstar_detector_window_len`, `openstar_clock_stamp`).
- `web/src/pitch/worklet/` (`windowLen` on a reading and in the reading ring, `localMic` on a node), `web/src/mics/localMicCapture.ts`, `web/src/pitch/pitchCapacity.ts`.
- `crates/mic-bridge/src/sender.rs`, `crates/mic-bridge/src/client.rs` (`CAPTURE_INTERVAL`).
- `fixtures/vocadito/floors.json`, `fixtures/detector/`, `fixtures/capture-clock/`, `web/src/pitch/judgedPointLag.test.ts`.
