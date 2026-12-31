# Calibration cases

Synthetic Pitch reading streams from a Calibration run and what the Calibration
analysis returns for each Mic (#95, rules in v1 spec #52). Vitest runs them in
`web/src/calibration/calibrationAnalysis.test.ts`; a second implementation runs the
same files. No audio is involved: the readings are written as the detector would
send them.

## Format

Each file is one run: one tone schedule and one OpenStar volume, and one or more Mics
analysed against it (each Mic alone).

| Field               | Meaning                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`       | What the file covers.                                                                                                                                                           |
| `toneOutputTimesMs` | Each tone's reported output time on the Stage's clock (ms). 8 tones; 1000 ms from start to start as the Stage plays them, or 600 ms in the files made for its earlier schedule. |
| `volume`            | The OpenStar volume (0 to 100) during the run.                                                                                                                                  |
| `mics[].name`       | The case's name.                                                                                                                                                                |
| `mics[].comment`    | How the expected values were worked out by hand.                                                                                                                                |
| `mics[].readings`   | The Mic's Pitch readings, each `[captureMs, pitch, clarity, loudness]` as in `PitchReading`: window-centre stamp (ms), MIDI note number or `null`, 0–1, dBFS.                   |
| `mics[].expected`   | `{ "result": "calibrated", micDelayMs, bleedLevelDbfs, tonesHeard }` (bleed level at the reference volume, to 1e-6) or `{ "result": "failed", reason, tonesHeard }`.            |

`tonesHeard` counts the delays that are left for a calibrated Mic, every tone heard for
a failed one. `reason` is `noReadings`, `tooFewTones` or `delaysTooSpread`. A failed result carries nothing else.

## The rules

- A reading **counts for a tone** when its capture time is from 50 ms before to 900 ms
  after the tone's output time (both ends included), its pitch is within ±50 cents of
  A4 (MIDI 69) after octave folding (both ends included), and its clarity is ≥ 0.8 (stricter than the scorer's voiced floor of 0.5, see `CALIBRATION.minClarity`). A
  reading inside two tones' windows counts for the later tone.
- The **level** at a counting reading is the median loudness of the counting readings
  from it (included) to 150 ms after it (excluded). A counting reading **starts a tone**
  when it is at most 6 dB under that level and no counting reading less than 200 ms
  before it is that loud. Only those count for a tone's delay, so neither the end of a
  tone heard late nor the room's echo of the previous tone is taken for a tone's start,
  and an echo does not hide the next one.
- A tone's **delay** is the capture time of its earliest counting reading that starts a
  tone, minus the tone's output time. A tone with no such reading is not heard.
- No readings at all → `noReadings`. Fewer than 5 tones heard → `tooFewTones`.
- Delays more than 75 ms from the median of all of them are **left out**. Fewer than 5
  left → `delaysTooSpread`. Otherwise a **sample** standard deviation
  (divided by n − 1, as in the measurements behind the limit) of the delays above
  25 ms → `delaysTooSpread`.
- The **Mic delay** is the median of the delays that are left (the mean of the middle two for an even
  count).
- The **bleed level** takes every reading, whatever its pitch or clarity, whose capture
  time minus the Mic delay is in `[output time, output time + 200 ms)` of one of the
  tones; it is the nearest-rank 95th percentile of their loudness (the ⌈0.95 n⌉-th
  smallest of n), minus the volume's level `40 log10(volume / 80)` (volume 0 counts
  as 5).
