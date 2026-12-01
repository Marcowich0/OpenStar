# What you see is what you score: the judged point and per-Beat cells

Accepted, 2026-12-01. Decided with the owner on the rework of the sing screen's real-time pitch feedback ("as satisfying as UltraStar Deluxe, with the best possible performance").

Each Player has one judged point: the Song time up to which every one of their Pitch readings has arrived. The live scorer judges a Beat once its end is at or before the judged point, from the Beat value committed there, and the pitch line draws exactly those committed values, one cell per Beat. The Beat that contains the judged point is the only one drawn from its readings so far, and nothing left of it is ever redrawn. The head ball rides the judged point.

- **The judged point.** A Mic's readings arrive in order, every 10 ms from a Phone and every 5 ms from a Local mic ([ADR 0011](0011-detector-window-per-mic.md)), voiced or not, so the Song time of the newest arrived reading (the watermark) says how far every reading is in. The judged point is `min(Song time − D, watermark)`, where the display delay `D` is the most lateness (Song time − watermark) seen over the last 2 s plus 5 ms. `D` rises at once and falls back at 20 ms a second (a 2 % change of speed that nobody sees), or by half its excess a second when that is faster, after a stall. So the judged point moves at Song speed a steady distance behind, holds only when the readings truly stall, and never moves back. It never trails Song time by more than the Mic delay plus `SCORING.maxTripMs` (400 ms), so a stalled or lost Mic cannot freeze scoring: its Beats are then committed without the late readings, and the lost-Mic rule takes over. A jump in Song time (a skip, a Restart) starts the lateness measurement afresh.
- **Time base.** Lateness is a property of the Song clock: readings are placed on it (`songTimeAt(capture − Mic delay)`), and the scorer and the judged point use `songTime()`. The A/V offset only moves the drawing: the line and the head ball are drawn at the judged point, never past the drawn playhead (`songTime() − A/V offset`), so the head ball's gap to the playhead is `D` less the A/V offset.
- **Per-Beat cells.** A committed Beat is drawn from its committed value with the scorer's own hit test (`beatHits`). Bars are drawn only inside Notes: a hit fills the Note at its own height, thickness and outline in the Party colour; a miss is a thin bar at the sung semitone, folded to within six semitones of the Note. Adjacent Beats on one level merge, and every Note starts a new bar. Outside Notes the head ball alone shows the sung semitone, folded to the Note under or nearest the Beat.
- **One object, two readers.** The judged point and the committed values live in one object per Player (`scoring/judgedPoint.ts`), owned by the live scoring and handed to the Player's lane. The scoring tick and the render loop both advance it with the Song time they read; advancing is idempotent, so whichever comes first in a frame commits. The frame itself only reads it.

Recorded reasons: UltraStar Deluxe judges each Beat once, a fixed delay behind the music, draws exactly that judgement and never revisits it. It feels good not because it is fast (it is about 200 ms behind) but because the lag is constant, nothing is ever redrawn, and what you see is what you score. The trace it replaces smoothed readings (a median of 7), waited 30–60 ms before switching level, guessed a level from the newest reading to the playhead, and redrew the past once a new level was accepted: a change of pitch took 70–170 ms to show and then snapped into place. Measuring the delay per Mic, instead of UltraStar's fixed 140 ms plus half a Beat, keeps a Local mic's line close behind the playhead while a Phone on Wi-Fi still never shows a guess.

## Rejected alternatives

- A fixed delay per Mic kind: too late for a Local mic, and too early for a Phone on a slow network, which would then hold or redraw.
- Drawing ahead of the judged point from the newest readings (guessing to the playhead): the guess is what had to be redrawn.
- Scoring at a fixed grace period after the Beat (the Mic delay plus 300 ms): the scorer and the drawing would disagree whenever a reading arrived between the two.
- The scorer and the drawing each computing Beat values on their own: the same function on the same readings agrees almost always, but the lost-Mic rule and the cap would make them differ. One committed value cannot.

## Consequences

- A Beat is scored as soon as its readings are in, usually 100–200 ms after it ends, at most the Mic delay plus 400 ms. A reading whose trip to the Stage takes longer than 400 ms may miss its Beat; the Phone's mic diagnostics count such readings as late.
- The line shows nothing between Notes, and an unvoiced Beat inside a Note breaks it.
- A batch run (`scoreBeats`) over the committed values still gives the live Score.

## Where it shows up

- `web/src/scoring/judgedPoint.ts`, `web/src/scoring/liveScoring.ts`, `SCORING.maxTripMs` in `web/src/scoring/constants.ts`.
- `web/src/stage/sing/pitchTrace.ts` (the line and the head ball), `web/src/stage/sing/renderLoop.ts` (`advanceTraces`).
- `web/src/stage/sing/pitchTraceReadings.test.ts` (the model's promises, on recorded and made-up singing).
