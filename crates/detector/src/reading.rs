use crate::detector::Detector;

/// The short detector window: the newest 1024 samples. Most voices are read
/// from it, so most readings are stamped 512 frames (10.7 ms at 48 kHz)
/// before their end. See [`ReadingMaker`] for when the long one is used.
pub const SHORT_WINDOW_LEN: usize = 1024;

/// The long detector window: the newest 1536 samples, for a voice too low for
/// the short one. It holds two periods down to 63 Hz at 48 kHz (C2 is 65 Hz).
pub const LONG_WINDOW_LEN: usize = 1536;

/// A Phone's cadence: a reading every 10 ms of new audio. Each one crosses
/// Wi-Fi, where a reading's trip varies by far more than the hop.
pub const PHONE_HOP_MS: f64 = 10.0;

/// A Local mic's cadence (the Stage browser's own, and a Mic bridge's): a
/// reading every 5 ms of new audio. Its readings cross no Wi-Fi radio, so
/// the hop is a real part of how far the judged point trails the music.
pub const LOCAL_MIC_HOP_MS: f64 = 5.0;

/// The loudness reported for digital silence, and the floor for anything quieter.
pub const SILENCE_DBFS: f64 = -120.0;

/// The hop in samples: a reading is due once this many new samples (`hop_ms`)
/// have arrived.
pub fn hop_len(sample_rate: f64, hop_ms: f64) -> u64 {
    (sample_rate * hop_ms / 1000.0).round() as u64
}

/// A fractional MIDI note number, `69 + 12 × log2(f / 440 Hz)` (A4 = 69).
pub fn frequency_to_midi(frequency: f64) -> f64 {
    69.0 + 12.0 * (frequency / 440.0).log2()
}

/// The RMS of `samples` in dBFS (a full-scale square wave is 0 dBFS), floored
/// at [`SILENCE_DBFS`].
pub fn loudness_dbfs(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return SILENCE_DBFS;
    }
    let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    let mean_sq = sum_sq / samples.len() as f64;
    if mean_sq <= 0.0 {
        return SILENCE_DBFS;
    }
    (10.0 * mean_sq.log10()).max(SILENCE_DBFS)
}

/// One measurement of what a Mic heard over one window.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PitchReading {
    /// Fractional MIDI note number; `None` when the detector found no frequency.
    pub pitch: Option<f64>,
    /// The detector's clarity, 0 to 1.
    pub clarity: f64,
    /// The RMS of the same window in dBFS; digital silence is −120.
    pub loudness_dbfs: f64,
    /// The frame index just after the newest sample in the window, counted
    /// from the first sample fed to the [`ReadingMaker`].
    pub end_frame: u64,
    /// The samples in the reading's window: [`SHORT_WINDOW_LEN`] or
    /// [`LONG_WINDOW_LEN`].
    pub window_len: usize,
}

impl PitchReading {
    /// The frame at the centre of the reading's window, where it is stamped.
    pub fn window_centre_frame(&self) -> u64 {
        self.end_frame - (self.window_len as u64 / 2)
    }
}

/// Which window a [`ReadingMaker`] reads from, chosen per Mic.
///
/// The numbers were tuned on the Vocadito excerpts (`fixtures/vocadito/`,
/// ADR 0011): every excerpt read at least as well as from the old fixed
/// 2048-sample window.
mod choice {
    /// A window whose clarity is at least this clearly hears its pitch.
    pub const CLEAR: f64 = 0.8;
    /// In the short window, a reading less clear than this (the scorer's
    /// voiced floor) has the long window consulted…
    pub const CONSULT_BELOW: f64 = 0.5;
    /// …unless the short window is quieter than this, dBFS: far below any
    /// voice a Mic threshold lets through (Calibration puts them at the
    /// bleed level + 6 dB, singing sits around −40 to −20), so a quiet room
    /// costs one detection per reading, not two.
    pub const QUIET_DBFS: f64 = -70.0;
    /// The long window takes over when it clearly hears a period longer than
    /// this share of the short window (256 samples: under 172 Hz at 44.1 kHz,
    /// 188 Hz at 48 kHz). The short window clearly hearing such a period has
    /// the long one consulted too.
    pub const LONG_FROM_PERIOD: f64 = 0.25;
    /// The short window takes over again once the long one has clearly heard
    /// periods no longer than this share of the short window (205 samples)…
    pub const SHORT_FROM_PERIOD: f64 = 0.2;
    /// …for this long without a break, ms.
    pub const SHORT_AFTER_MS: f64 = 50.0;
}

/// Turns a stream of mono audio blocks into Pitch readings.
///
/// It keeps the newest [`LONG_WINDOW_LEN`] samples. At the end of each block
/// it makes a reading if that window has filled and at least [`hop_len`] new
/// samples arrived since the previous reading, so it makes at most one reading
/// per block.
///
/// **The window.** Each reading comes from the short window
/// ([`SHORT_WINDOW_LEN`]) or the long one ([`LONG_WINDOW_LEN`]), and says
/// which ([`PitchReading::window_len`]), so it is stamped at its own centre.
/// The choice sticks to the voice, not to one reading:
///
/// - Reading from the short window, it consults the long window when the
///   short one is unclear but not quiet (noise, breath, a voice below its
///   reach) or clearly hears a long period. If the long window clearly hears
///   a period longer than a quarter of the short window, the long window
///   takes over, from this reading on; otherwise the short reading stands.
/// - Reading from the long window, the short window takes over again once
///   the long one has clearly heard only short periods for 50 ms.
///
/// So a high voice, and the pauses around it, are read from the short window
/// and a low voice from the long one, and the window rarely changes within a
/// Song. A Mic's readings are stamped in order: a reading whose centre would
/// not come after the previous reading's (just after the long window takes
/// over) is not made.
///
/// It never allocates after [`ReadingMaker::new`], which
/// [prepares](Detector::prepare) the detector for both windows.
pub struct ReadingMaker<D> {
    detector: D,
    sample_rate: f64,
    hop: u64,
    /// How many long-window readings in a row must suit the short window
    /// before it takes over again (50 ms of them).
    short_after: u32,
    /// Ring buffer of the newest samples; `next` is where the next one goes.
    ring: Vec<f32>,
    next: usize,
    /// The long window, oldest sample first; the short window is its tail.
    window: Vec<f32>,
    frames: u64,
    last_reading_end: Option<u64>,
    /// The centre of the last reading made, which the next must come after.
    last_centre: Option<u64>,
    /// Whether the long window reads this Mic now.
    long: bool,
    /// Long-window readings in a row so far that suit the short window.
    short_streak: u32,
}

impl<D: Detector> ReadingMaker<D> {
    /// A reading maker at `sample_rate` making a reading every `hop_ms` of
    /// new audio ([`PHONE_HOP_MS`] or [`LOCAL_MIC_HOP_MS`]).
    pub fn new(mut detector: D, sample_rate: f64, hop_ms: f64) -> Self {
        detector.prepare(SHORT_WINDOW_LEN);
        detector.prepare(LONG_WINDOW_LEN);
        let hop = hop_len(sample_rate, hop_ms).max(1);
        let short_after_frames = sample_rate * choice::SHORT_AFTER_MS / 1000.0;
        Self {
            detector,
            sample_rate,
            hop,
            short_after: (short_after_frames / hop as f64).ceil().max(1.0) as u32,
            ring: vec![0.0; LONG_WINDOW_LEN],
            next: 0,
            window: vec![0.0; LONG_WINDOW_LEN],
            frames: 0,
            last_reading_end: None,
            last_centre: None,
            long: false,
            short_streak: 0,
        }
    }

    /// Feeds one block of mono samples; returns the reading made at its end, if one was due.
    pub fn push_block(&mut self, block: &[f32]) -> Option<PitchReading> {
        // Only the newest LONG_WINDOW_LEN samples of a big block can matter.
        let keep = &block[block.len().saturating_sub(LONG_WINDOW_LEN)..];
        for &sample in keep {
            self.ring[self.next] = sample;
            self.next = (self.next + 1) % LONG_WINDOW_LEN;
        }
        self.frames += block.len() as u64;

        if self.frames < LONG_WINDOW_LEN as u64 {
            return None;
        }
        if let Some(last) = self.last_reading_end
            && self.frames - last < self.hop
        {
            return None;
        }
        self.last_reading_end = Some(self.frames);
        let reading = self.make_reading();
        let centre = reading.window_centre_frame();
        if self.last_centre.is_some_and(|last| centre <= last) {
            return None;
        }
        self.last_centre = Some(centre);
        Some(reading)
    }

    fn make_reading(&mut self) -> PitchReading {
        let (newer, older) = self.ring.split_at(self.next);
        self.window[..older.len()].copy_from_slice(older);
        self.window[older.len()..].copy_from_slice(newer);

        if self.long {
            let (reading, period) = self.read(LONG_WINDOW_LEN);
            if clearly_within(reading.clarity, period, choice::SHORT_FROM_PERIOD) {
                self.short_streak += 1;
                if self.short_streak >= self.short_after {
                    self.long = false;
                    self.short_streak = 0;
                }
            } else {
                self.short_streak = 0;
            }
            return reading;
        }
        let (short, period) = self.read(SHORT_WINDOW_LEN);
        let unclear =
            short.clarity < choice::CONSULT_BELOW && short.loudness_dbfs >= choice::QUIET_DBFS;
        let low = short.clarity >= choice::CLEAR
            && !clearly_within(short.clarity, period, choice::LONG_FROM_PERIOD);
        if !(unclear || low) {
            return short;
        }
        let (long, period) = self.read(LONG_WINDOW_LEN);
        if long.clarity >= choice::CLEAR
            && !clearly_within(long.clarity, period, choice::LONG_FROM_PERIOD)
        {
            self.long = true;
            self.short_streak = 0;
            return long;
        }
        short
    }

    /// A reading from the newest `len` samples, and the period it heard in
    /// samples.
    fn read(&mut self, len: usize) -> (PitchReading, Option<f64>) {
        let window = &self.window[LONG_WINDOW_LEN - len..];
        let detection = self.detector.detect(window, self.sample_rate);
        let reading = PitchReading {
            pitch: detection.frequency.map(frequency_to_midi),
            clarity: detection.clarity,
            loudness_dbfs: loudness_dbfs(window),
            end_frame: self.frames,
            window_len: len,
        };
        let period = detection.frequency.map(|f| self.sample_rate / f);
        (reading, period)
    }

    /// The detector behind this reading maker.
    pub fn detector(&self) -> &D {
        &self.detector
    }

    /// The capture's sample rate, as given to [`ReadingMaker::new`].
    pub fn sample_rate(&self) -> f64 {
        self.sample_rate
    }

    /// Whether the long window reads this Mic now.
    pub fn reads_long(&self) -> bool {
        self.long
    }
}

/// Whether a window clearly heard a period of at most `share` of the short
/// window.
fn clearly_within(clarity: f64, period: Option<f64>, share: f64) -> bool {
    clarity >= choice::CLEAR
        && period.is_some_and(|period| period <= share * SHORT_WINDOW_LEN as f64)
}
