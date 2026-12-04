# Cross-origin isolation of the Stage

The Stage's documents (`/stage` and every path below it) are served with

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

(`crates/server/src/frontend.rs`; `pnpm dev` sends the same through a plugin in
`web/vite.config.ts`). No other document gets them.

## Why

A cross-origin-isolated page may use `SharedArrayBuffer`. The Stage uses it for its own
Local mics: each pitch node writes its readings into a reading ring
(`web/src/pitch/worklet/readingRing.ts`) that the main thread drains, instead of posting
each reading to the main thread. A busy main thread (React, WebSocket messages, painting)
queues those messages, which adds lag and jitter to every reading. The sing screen sizes
its display delay to that lag, so the jitter is visible. The ring is drained:

- at the start of every sing-screen frame, before scoring reads the Pitch buffers
  (`PitchRouter.pump`, called from `stage/scenes/sing/stageSong.ts`);
- by a 4 ms timer while any capture device is open (`localMicCapture.ts`), so meters,
  Calibration and the lost-Mic rule keep getting readings on other screens;
- when the worklet posts a `wake` message: it posts one only after 32 records wait unread
  (a hidden tab whose timers are throttled), so no reading is lost.

A page that is not isolated (a browser without `credentialless`, plain `http://` to a LAN
address, a proxy that strips the headers) posts every reading as before. Both paths hand
the main thread the same messages in the same order (`pitchProcessor.test.ts`).

## The clock on the ring path

The frame mapping (`crates/capture-clock`, shared with Phones and the Mic bridge) needs a
handled time per reading, and keeps the lower envelope of handled time − frame time over
the last 100 readings. On the ring path the handled time is the `performance.now()` read
right after a drain found the reading. That is never earlier than the reading was
written, so the envelope stays an upper bound as it is for a posted message. Over 100
readings some drain lands within a fraction of a millisecond of a write, so the envelope
converges to the true worklet-to-main-thread delay. Measured in Chromium, the ring's
envelope sat 0–1 ms later than the posting path's. Calibration measures the Mic delay on
whichever path the Stage runs, so the delay it stores includes that offset.

Rejected: mapping frames through the context's own clock (`getOutputTimestamp()` or
`currentTime` against `performance.now()`). That maps the output's presentation time, not
the input's, and browsers report it with different accuracy. It would also make Local mics
the only Mics not on the lower envelope, so the Mic delays Calibration found so far would
no longer hold. Input latency stays in the Mic delay, as before. Nothing changed in
`crates/capture-clock`.

## Why only the Stage

- Only the Stage runs Local mic capture. A Phone posts its readings to the server, which
  relays them. Its worklet → main thread hop is one of many on that path, and the Phone
  has none of the Stage's rendering load.
- Isolation narrows what a page may embed and who may open it. Scoping the headers to the
  Stage's documents keeps the Phone, the landing page, the Admin area and the `/bridge`
  page exactly as they were, on every browser. That includes iOS Safari, which has no
  `credentialless`.
- Every way onto the Stage is a full page load (`PhoneScreen`'s `reloadDocument`, the
  Admin area's `location.assign("/stage")`, the landing page's Start the Stage), because
  the live client decides at load whether the page is the Stage. A Stage document is
  therefore always one served with the headers. Client-side navigation from the Stage to
  another route keeps the isolated document, which is harmless.

## Why `credentialless`, and what was checked

`require-corp` blocks every cross-origin subresource that does not send
`Cross-Origin-Resource-Policy`. `credentialless` loads such a subresource without cookies
instead. Supported by Chromium 96+ and Firefox 119+. Safari ignores it, so the Stage there
is not isolated and posts its readings.

What the Stage's documents load, audited for this change:

- **Scripts, styles, fonts, the worklet and the WASM:** all from OpenStar's own origin
  (Fredoka is bundled from `@fontsource`, never Google Fonts).
- **Song media and covers:** OpenStar's own `/api/…` (same origin). USDB covers go
  through the server's cache (`/api/usdb/songs/{id}/cover`).
- **A video's thumbnail in the video picker** (a Song's Video and Picture pickers): an `<img>` from
  the video host's origin, with no credentials and no CORP header. `credentialless` loads
  it; `require-corp` would not. Covered by `e2e/tests/cross-origin-isolation.spec.ts`.
- **Popups and openers:** the frontend opens no windows and reads no `window.opener`. The
  Stage's way into the Admin area is a same-tab load. The Stage-tab check
  (`stageTab.ts`) uses a `BroadcastChannel`, which COOP does not affect.
- **No iframes, workers or service workers.** The AudioWorklet inherits the document's
  policy.
- **The Phones' Direct links** (ADR 0010): WebRTC data channels are not fetches, so
  COEP does not apply to them, and COOP does not touch `RTCPeerConnection`. Covered by
  `e2e/tests/direct-link.spec.ts`, which checks the Stage is isolated while a Phone's
  readings reach it over its link.

## Checks

- `crates/server/tests/routes.rs`: `/stage` and below get both headers; `/`, the Admin
  area, `/bridge` and the API get neither.
- `e2e/tests/cross-origin-isolation.spec.ts`: `/stage` is `crossOriginIsolated` and `/`
  is not; a cross-origin image without CORP still loads on the Stage; the Local mics'
  pitch nodes get a ring and their meters move.
- `web/src/pitch/worklet/readingRing.test.ts` and `pitchProcessor.test.ts`: the ring
  itself, and that the ring and posting paths deliver identical messages.
