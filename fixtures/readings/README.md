# Recorded Pitch readings

Real Pitch readings from a Phone, saved by the Phone mic latency prototype
(wayfinder #10, branch `prototype/phone-mic-latency`) at commit `b61f2dc`, from
`prototypes/phone-mic-latency/results/`. Readings and the run metadata replay
needs only: no audio, no lyrics. All were recorded on one Android Phone
(OnePlus 12, Chrome 157).

They feed two things:

- the **Beat-value regression test** (`web/src/scoring/readingsRegression.test.ts`,
  in `just check`);
- the **`?perf&lanes=8` synthetic lanes**, which replay them as Players' readings.

## The runs

Each prototype run file held one or more melody tests; each melody test is one
file here, labelled by `kind`. The Stage played the same 16-tone sawtooth melody
in each.

- **`bleed`**: nobody sang; the Phone heard only the Stage's speakers.
- **`singing`**: someone sang along with the melody.

| File                             | Kind    | Echo cancellation | Mic delay (ms) |
| -------------------------------- | ------- | ----------------- | -------------- |
| `run-1795538002867-bleed.json`   | bleed   | off               | 268.7          |
| `run-1795538002867-singing.json` | singing | off               | 268.7          |
| `run-1795539021796-bleed.json`   | bleed   | off               | 335.2          |
| `run-1795539383810-bleed.json`   | bleed   | off               | 329            |
| `run-1795539383810-singing.json` | singing | off               | 329            |
| `run-1795539764423-bleed.json`   | bleed   | on                | 73.8           |
| `run-1795539764423-singing.json` | singing | on                | 73.8           |
| `run-1795539929216-bleed.json`   | bleed   | on                | 105.4          |
| `run-1795539929216-singing.json` | singing | on                | 105.4          |
| `run-1795540001045-bleed.json`   | bleed   | on                | 96.9           |
| `run-1795540001045-singing.json` | singing | on                | 96.9           |

The run `run-1795539021796` has no singing test.

## Format: `run-*.json`

| Field            | Meaning                                                                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`           | `bleed` or `singing`.                                                                                                                                                                                                                                                                                                  |
| `source`         | Where it came from: `commit`, `file` (the prototype run file), `test` (the melody test's start, its id in that file), `phoneId`, `device`, and the Phone's `echoCancellation`, `noiseSuppression` and `autoGainControl`.                                                                                               |
| `micKind`        | Always `phone`.                                                                                                                                                                                                                                                                                                        |
| `micDelayMs`     | The Mic delay to place with: the prototype's beep-test loop median for that Phone, measured just before.                                                                                                                                                                                                               |
| `notes`          | The melody as played: `startMs`, `endMs` (Song time, ms) and `midi` (MIDI note number). Every boundary is a multiple of 50 ms: tone _i_ runs from _i_ × 1000 to _i_ × 1000 + 900 ms.                                                                                                                                   |
| `readingColumns` | `["captureMs", "pitch", "clarity", "loudness"]`: the order of each reading row.                                                                                                                                                                                                                                        |
| `readings`       | One row per reading, in capture order, from 1 s before the first tone to 1.5 s after the last. `captureMs`: the window-centre stamp on the Stage's clock, ms, with the first tone's start at 0. `pitch`, `clarity`, `loudness` as in the generated `PitchReading`: fractional MIDI note number (or `null`), 0–1, dBFS. |

The Song clock is steady and starts at the first tone, so a reading's Song time
(seconds) is `(captureMs − micDelayMs) / 1000`. `pitch` is `null` on the few
readings where the prototype's detector (`pitchy`, McLeod) reported no frequency;
otherwise clarity tells unvoiced readings apart. About 92 readings a second.

**Synthetic lanes** replay a run by sending each row as a Pitch reading at
`captureMs` after the lane's start (with `micDelayMs` as its Mic delay, or by
placing `captureMs − micDelayMs` directly), against a Song whose Notes are
`notes`. The rows are 18–19 s long; a lane loops them, shifting `captureMs` by
the run's length on each pass.

## The regression test

Each run is placed on a 50 ms Beat grid (`#GAP:0`, a Beat of 50 ms), as in the
replay that set the scoring thresholds (#22), and goes through `beatValues` at the
Phone fallback Mic threshold (`MIC_THRESHOLD.phoneFallbackDbfs`, −30 dBFS) with
the scoring constants of `SCORING`. Only Beats inside the `notes` count (18 per
tone, 288 per run).

- **Bleed runs** hit at most `bleedHitBeatsMaxPct` (4 %) of their Beats. A hit is
  `beatHits` for a Normal Note at Medium (±150 cents, octave folded), the
  prototype's own hit rule. Without the Mic threshold the same runs hit more than
  half their Beats, so the threshold is what keeps Bleed out.
- **Singing runs** have at least `singingVoicedBeatsMinPct` of their Beats
  voiced (a `pitch` Beat value).

`floors.json` holds both numbers. Measured on 2026-11-26: every Bleed run hit 0 %;
singing runs were voiced on 29.9, 63.2, 60.4, 66.3 and 69.1 % of Beats (in the
table's order). The floor, 29.8 %, was set from that first passing run, and
raised to 30.2 % on 2026-12-01 when the voiced clarity floor dropped to 0.5
(below). **It only ever rises** (fixtures rule 5): raise it when the code gets
better; lowering it is a spec change, not a test fix.

## The voiced clarity floor

A reading is voiced when it passes the Mic threshold, has a pitch and has
clarity ≥ `SCORING.voicedMinClarity` (`web/src/scoring/constants.ts`). It was
0.8 until 2026-12-01 and is now 0.5, chosen from these measurements:

| Floor | Singing runs: Beats voiced (%) | Singing runs: Medium hits (%) | Loud pitched readings in Notes rejected (%) | Bleed hits (%) |
| ----- | ------------------------------ | ----------------------------- | ------------------------------------------- | -------------- |
| 0.8   | 29.9, 63.2, 60.4, 66.3, 69.1   | 12.5, 14.6, 20.5, 21.5, 21.9  | 0.5, 5.8, 20.7, 10.8, 8.3                   | 0 in every run |
| 0.7   | 30.2, 65.3, 69.1, 71.9, 72.9   | 12.8, 14.6, 22.6, 22.6, 24.0  | 0.3, 2.5, 9.9, 3.5, 3.2                     | 0 in every run |
| 0.6   | 30.2, 66.3, 71.9, 73.6, 74.7   | 12.8, 14.2, 23.6, 22.9, 24.0  | 0.0, 1.8, 4.1, 1.4, 1.2                     | 0 in every run |
| 0.5   | 30.2, 67.0, 73.6, 74.0, 75.3   | 12.8, 14.2, 23.3, 22.9, 24.0  | 0.0, 0.5, 1.4, 0.7, 0.4                     | 0 in every run |
| 0     | 30.2, 67.4, 74.3, 74.7, 75.7   | 12.8, 14.2, 23.3, 23.3, 24.3  | 0                                           | 0 in every run |

Under 0.5 almost nothing more is gained. What 0.5 keeps out is noise:

- **The detector on noise** (MPM, 2048-sample windows, 2 000 windows each):
  white noise and 3–8 kHz hiss never reach clarity 0.15, pink noise never
  reaches 0.5, and very low rumble (brown noise) reaches 0.5 in 7 % of windows
  and 0.6 in 1.4 %. A sawtooth "voice" with as much noise as signal (0 dB)
  reads 0.50, and 6 dB above the noise only 0.80: the old floor needed a voice
  well clear of the room.
- **These runs, reading by reading**: does a reading agree (±100 cents, octave
  folded) with the clear readings (0.8 and up) within 60 ms of it? In the Bleed
  runs without a Mic threshold, readings under 0.5 agree 12–22 % of the time,
  about chance (17 %), and readings from 0.5 to 0.8 agree 30–60 % of the time.
  In the singing runs at −30 dBFS, readings from 0.5 to 0.8 agree 50–61 % of
  the time, against 82–96 % at 0.8 and up: rougher, but singing. The Beat value's lower median over at least half the Beat's readings
  absorbs the rough ones.
- **The Vocadito excerpts** (`fixtures/vocadito/`), counting only readings the
  scorer calls voiced (no Mic threshold): 95.45 % of voiced reference frames
  are hit at 0.8 (vocadito_26 only 84.8 %) and 98.23 % at 0.5, against 98.27 %
  with every reading. Every reading newly voiced on an unvoiced reference frame
  lies within 150 ms of annotated singing (a window straddling a phrase's edge),
  not in a pause.

The Bleed runs stay at 0 % hits at every floor, at the Phone fallback threshold:
the Mic threshold, not clarity, keeps Bleed out (the speakers' tones are clear,
0.9 and up). Calibration keeps its own floor of 0.8 (`CALIBRATION.minClarity`)
on purpose: it has no Mic threshold to lean on, and it times each tone's start.
