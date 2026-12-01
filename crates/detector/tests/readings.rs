//! The reading maker: audio blocks of any size in, Pitch readings out at the
//! decided cadence, each from the window the voice needs. A stub detector
//! stands in for MPM here, which also shows that nothing about readings
//! depends on which detector sits behind the interface.

use std::cell::Cell;
use std::rc::Rc;

use openstar_detector::{
    Detection, Detector, LOCAL_MIC_HOP_MS, LONG_WINDOW_LEN, PHONE_HOP_MS, PitchReading,
    ReadingMaker, SHORT_WINDOW_LEN,
};

/// What the stub reports for a window: a frequency and a clarity.
type Report = (Option<f64>, f64);

/// What the stub reports from the short window and from the long one; the
/// test may change it mid-stream.
type Script = Rc<Cell<(Report, Report)>>;

/// Reports what its script says per window length and remembers what it
/// was given.
struct StubDetector {
    script: Script,
    windows: Vec<(Vec<f32>, f64)>,
}

impl StubDetector {
    fn new(frequency: Option<f64>) -> Self {
        Self::each((frequency, 0.5), (frequency, 0.5)).0
    }

    /// A stub reporting `short` and `long`, and its script.
    fn each(short: Report, long: Report) -> (Self, Script) {
        let script = Rc::new(Cell::new((short, long)));
        let stub = Self {
            script: Rc::clone(&script),
            windows: Vec::new(),
        };
        (stub, script)
    }
}

impl Detector for StubDetector {
    fn detect(&mut self, window: &[f32], sample_rate: f64) -> Detection {
        self.windows.push((window.to_vec(), sample_rate));
        let (short, long) = self.script.get();
        let (frequency, clarity) = if window.len() == SHORT_WINDOW_LEN {
            short
        } else {
            long
        };
        Detection { frequency, clarity }
    }
}

/// Feeds `total` frames of a ramp (sample value = frame index) in blocks of
/// `block` frames and collects every reading.
fn feed(maker: &mut ReadingMaker<StubDetector>, total: usize, block: usize) -> Vec<PitchReading> {
    let samples: Vec<f32> = (0..total).map(|i| i as f32).collect();
    samples
        .chunks(block)
        .filter_map(|b| maker.push_block(b))
        .collect()
}

fn phone(detector: StubDetector, rate: f64) -> ReadingMaker<StubDetector> {
    ReadingMaker::new(detector, rate, PHONE_HOP_MS)
}

fn ends(readings: &[PitchReading]) -> Vec<u64> {
    readings.iter().map(|r| r.end_frame).collect()
}

#[test]
fn the_windows_are_1024_and_1536_samples_and_the_hops_10_and_5_ms() {
    assert_eq!(SHORT_WINDOW_LEN, 1024);
    assert_eq!(LONG_WINDOW_LEN, 1536);
    assert_eq!(PHONE_HOP_MS, 10.0);
    assert_eq!(LOCAL_MIC_HOP_MS, 5.0);
}

#[test]
fn first_reading_comes_once_the_long_window_has_filled() {
    let mut maker = phone(StubDetector::new(Some(440.0)), 48_000.0);
    let readings = feed(&mut maker, 1535, 128);
    assert!(readings.is_empty(), "no reading before 1536 samples");

    let readings = feed(&mut maker, 1, 1);
    assert_eq!(readings.len(), 1);
}

#[test]
fn at_48_khz_with_128_frame_blocks_a_phone_reads_every_512_frames_a_local_mic_every_256() {
    let mut maker = phone(StubDetector::new(Some(440.0)), 48_000.0);
    let got = ends(&feed(&mut maker, 48_000, 128));
    assert_eq!(got[0], 1536);
    assert!(got.windows(2).all(|w| w[1] - w[0] == 512), "{got:?}");

    let mut maker = ReadingMaker::new(StubDetector::new(Some(440.0)), 48_000.0, LOCAL_MIC_HOP_MS);
    let got = ends(&feed(&mut maker, 48_000, 128));
    assert_eq!(got[0], 1536);
    // 240 new samples need 2 blocks.
    assert!(got.windows(2).all(|w| w[1] - w[0] == 256), "{got:?}");
}

#[test]
fn at_44_1_khz_the_hop_is_441_or_221_samples_checked_at_block_ends() {
    let mut maker = phone(StubDetector::new(Some(440.0)), 44_100.0);
    // 128-frame blocks: 441 new samples need 4 blocks, so 512 frames apart.
    let got = ends(&feed(&mut maker, 10_000, 128));
    assert!(got.windows(2).all(|w| w[1] - w[0] == 512));

    // 1-frame blocks: exactly one reading every 441 frames.
    let mut maker = phone(StubDetector::new(Some(440.0)), 44_100.0);
    let got = ends(&feed(&mut maker, 10_000, 1));
    assert_eq!(got[0], 1536);
    assert!(got.windows(2).all(|w| w[1] - w[0] == 441));

    let mut maker = ReadingMaker::new(StubDetector::new(Some(440.0)), 44_100.0, LOCAL_MIC_HOP_MS);
    let got = ends(&feed(&mut maker, 10_000, 1));
    assert!(got.windows(2).all(|w| w[1] - w[0] == 221));
}

#[test]
fn works_with_blocks_larger_than_the_window() {
    // A Mic bridge may deliver big blocks: one reading per block, on its newest samples.
    let mut maker = phone(StubDetector::new(Some(440.0)), 48_000.0);
    let got = ends(&feed(&mut maker, 5 * 3000, 3000));
    assert_eq!(got, vec![3000, 6000, 9000, 12000, 15000]);
}

#[test]
fn detector_sees_the_newest_1024_samples_in_order_and_the_sample_rate() {
    let mut maker = phone(StubDetector::new(Some(440.0)), 44_100.0);
    let readings = feed(&mut maker, 5000, 100);
    let last = readings.last().expect("readings");
    assert_eq!(last.window_len, 1024);
    let (window, rate) = maker.detector().windows.last().expect("windows").clone();
    assert_eq!(rate, 44_100.0);
    let end = last.end_frame as usize;
    let expected: Vec<f32> = (end - 1024..end).map(|i| i as f32).collect();
    assert_eq!(window, expected);
}

#[test]
fn a_reading_is_stamped_at_the_centre_of_its_own_window() {
    let mut maker = phone(StubDetector::new(Some(440.0)), 48_000.0);
    let readings = feed(&mut maker, 4096, 128);
    for (reading, (window, _)) in readings.iter().zip(&maker.detector().windows) {
        // The ramp's value is the frame index, so the newest sample is endFrame − 1.
        assert_eq!(*window.last().unwrap(), (reading.end_frame - 1) as f32);
        assert_eq!(window.len(), reading.window_len);
        assert_eq!(reading.window_centre_frame(), reading.end_frame - 512);
    }
    let long = PitchReading {
        window_len: 1536,
        ..readings[0]
    };
    assert_eq!(long.window_centre_frame(), long.end_frame - 768);
}

/// 48 kHz: the long window takes over for a clear period over 256 samples
/// (under 187.5 Hz); the short one again after clear periods of at most 204.8
/// samples (234.4 Hz and up).
const RATE: f64 = 48_000.0;
const HIGH: Report = (Some(300.0), 0.95);
const LOW: Report = (Some(100.0), 0.95);
const NOTHING: Report = (None, 0.0);

#[test]
fn a_clear_high_voice_and_its_pauses_are_read_from_the_short_window_alone() {
    let (stub, script) = StubDetector::each(HIGH, HIGH);
    let mut maker = phone(stub, RATE);
    let readings = feed(&mut maker, 9600, 128);
    assert!(readings.iter().all(|r| r.window_len == 1024));
    assert_eq!(maker.detector().windows.len(), readings.len());

    // Noise: the long window is consulted, hears nothing either, and the
    // short reading stands.
    script.set((NOTHING, NOTHING));
    let readings = feed(&mut maker, 9600, 128);
    assert!(
        readings
            .iter()
            .all(|r| r.window_len == 1024 && r.pitch.is_none())
    );
    assert!(!maker.reads_long());
}

#[test]
fn a_quiet_window_is_read_from_the_short_window_without_consulting_the_long_one() {
    // The ramp feed is loud; this feeds −80 dBFS (amplitude 1e-4) and silence.
    let (stub, _) = StubDetector::each((None, 0.3), LOW);
    let mut maker = phone(stub, RATE);
    let quiet = vec![1e-4_f32; 9600];
    let readings: Vec<PitchReading> = quiet
        .chunks(128)
        .chain(vec![0.0_f32; 9600].chunks(128).collect::<Vec<_>>())
        .filter_map(|b| maker.push_block(b))
        .collect();
    assert!(readings.iter().all(|r| r.window_len == 1024));
    assert_eq!(maker.detector().windows.len(), readings.len());
    assert!(!maker.reads_long());
}

#[test]
fn a_low_voice_is_read_from_the_long_window_until_a_high_one_has_sung_for_50_ms() {
    // The short window hears nothing clear in a 100 Hz voice; the long one does.
    let (stub, script) = StubDetector::each((None, 0.3), LOW);
    let mut maker = phone(stub, RATE);
    let readings = feed(&mut maker, 9600, 128);
    assert!(maker.reads_long());
    assert_eq!(readings[0].end_frame, 1536, "from the very first reading");
    assert!(
        readings
            .iter()
            .all(|r| r.window_len == 1536 && r.pitch.is_some())
    );
    // Long from then on: one window per reading after the first.
    assert_eq!(maker.detector().windows.len(), readings.len() + 1);

    // A pause keeps the long window.
    script.set((NOTHING, NOTHING));
    assert!(
        feed(&mut maker, 9600, 128)
            .iter()
            .all(|r| r.window_len == 1536)
    );

    // A high voice: 5 clear long readings (50 ms at 512 frames each), then
    // the short window.
    script.set((HIGH, HIGH));
    let readings = feed(&mut maker, 9600, 128);
    let windows: Vec<usize> = readings.iter().map(|r| r.window_len).collect();
    assert_eq!(windows[..5], [1536; 5]);
    assert!(windows[5..].iter().all(|&w| w == 1024), "{windows:?}");

    // 200 Hz (240 samples) lies between the two: whichever window reads it keeps it.
    script.set(((Some(200.0), 0.95), (Some(200.0), 0.95)));
    assert!(
        feed(&mut maker, 9600, 128)
            .iter()
            .all(|r| r.window_len == 1024)
    );
}

#[test]
fn a_clear_low_period_in_the_short_window_needs_the_long_window_to_agree() {
    // The short window clearly hears 150 Hz (320 samples), the long one
    // nothing clear: the short reading stands.
    let (stub, script) = StubDetector::each((Some(150.0), 0.9), (Some(150.0), 0.6));
    let mut maker = phone(stub, RATE);
    let readings = feed(&mut maker, 4800, 128);
    assert!(readings.iter().all(|r| r.window_len == 1024));
    assert!(!maker.reads_long());
    // Once the long one clearly hears it too, it takes over.
    script.set(((Some(150.0), 0.9), (Some(150.0), 0.9)));
    let readings = feed(&mut maker, 4800, 128);
    assert!(readings.iter().all(|r| r.window_len == 1536));
}

#[test]
fn readings_stay_in_centre_order_when_the_long_window_takes_over() {
    // A Local mic at 48 kHz reads every 256 frames: the first long reading's
    // centre (768 before its end) is the previous short one's, so it is not
    // made, and the next comes 512 frames after the last short one.
    let (stub, script) = StubDetector::each(HIGH, HIGH);
    let mut maker = ReadingMaker::new(stub, RATE, LOCAL_MIC_HOP_MS);
    let mut readings = feed(&mut maker, 4096, 128);
    let last_short = *readings.last().expect("readings");
    script.set(((None, 0.3), LOW));
    let more = feed(&mut maker, 4096, 128);
    assert_eq!(more[0].window_len, 1536);
    assert_eq!(more[0].end_frame, last_short.end_frame + 512);
    readings.extend(more);
    assert!(
        readings
            .windows(2)
            .all(|w| w[0].window_centre_frame() < w[1].window_centre_frame())
    );
}

#[test]
fn pitch_is_a_fractional_midi_note_number() {
    let cases = [
        (440.0, 69.0),
        (880.0, 81.0),
        (220.0, 57.0),
        (261.625_565, 60.0),
        (466.163_76, 70.0),
    ];
    for (frequency, midi) in cases {
        let mut maker = phone(StubDetector::new(Some(frequency)), 48_000.0);
        let reading = feed(&mut maker, 2048, 2048).remove(0);
        let pitch = reading.pitch.expect("pitch");
        assert!(
            (pitch - midi).abs() < 1e-4,
            "{frequency} Hz → {pitch}, expected {midi}"
        );
    }
}

#[test]
fn pitch_is_empty_when_the_detector_found_no_frequency() {
    let mut maker = phone(StubDetector::new(None), 48_000.0);
    let reading = feed(&mut maker, 2048, 128).remove(0);
    assert_eq!(reading.pitch, None);
    assert_eq!(reading.clarity, 0.5, "clarity is passed through");
}

#[test]
fn loudness_is_the_rms_of_the_readings_window_in_dbfs() {
    // A constant 0.5 has RMS 0.5 = −6.02 dBFS; a full-scale square wave 0 dBFS.
    let mut maker = phone(StubDetector::new(None), 48_000.0);
    let reading = maker.push_block(&[0.5; 2048]).unwrap();
    assert!(
        (reading.loudness_dbfs - (-6.0206)).abs() < 1e-3,
        "{}",
        reading.loudness_dbfs
    );

    let square: Vec<f32> = (0..2048)
        .map(|i| if i % 2 == 0 { 1.0 } else { -1.0 })
        .collect();
    let mut maker = phone(StubDetector::new(None), 48_000.0);
    let reading = maker.push_block(&square).unwrap();
    assert!(reading.loudness_dbfs.abs() < 1e-6);

    // Only the reading's own window counts: silence, then 1024 samples of 0.5.
    let mut block = vec![0.0; 2048];
    block[1024..].fill(0.5);
    let mut maker = phone(StubDetector::new(None), 48_000.0);
    let reading = maker.push_block(&block).unwrap();
    assert_eq!(reading.window_len, 1024);
    assert!((reading.loudness_dbfs - (-6.0206)).abs() < 1e-3);
}

#[test]
fn digital_silence_reads_minus_120_dbfs() {
    let mut maker = phone(StubDetector::new(None), 48_000.0);
    let reading = maker.push_block(&[0.0; 2048]).unwrap();
    assert_eq!(reading.loudness_dbfs, -120.0);

    // Anything quieter than −120 dBFS reads −120 too.
    let mut maker = phone(StubDetector::new(None), 48_000.0);
    let reading = maker.push_block(&[1e-9; 2048]).unwrap();
    assert_eq!(reading.loudness_dbfs, -120.0);
}
