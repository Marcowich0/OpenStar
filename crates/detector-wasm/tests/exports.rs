//! The C ABI, called natively: it reports exactly what a `ReadingMaker` over
//! `Mpm` reports for the same blocks. (The WASM build of the same exports runs
//! in Vitest, `web/src/pitch/worklet/`.)

use openstar_detector::{LOCAL_MIC_HOP_MS, Mpm, PHONE_HOP_MS, PitchReading, ReadingMaker};
use openstar_detector_wasm::*;

fn tone(len: usize, hz: f64, rate: f64) -> Vec<f32> {
    (0..len)
        .map(|n| (0.3 * (std::f64::consts::TAU * hz * n as f64 / rate).sin()) as f32)
        .collect()
}

fn via_exports(samples: &[f32], rate: f64, local_mic: bool) -> Vec<PitchReading> {
    let input = openstar_detector_start(rate, u32::from(local_mic));
    assert!(!input.is_null());
    let mut readings = Vec::new();
    for block in samples.chunks(openstar_detector_block_capacity() as usize) {
        write_input(block);
        if openstar_detector_push(block.len() as u32) == 1 {
            let pitch = openstar_detector_pitch();
            readings.push(PitchReading {
                pitch: (!pitch.is_nan()).then_some(pitch),
                clarity: openstar_detector_clarity(),
                loudness_dbfs: openstar_detector_loudness(),
                end_frame: openstar_detector_end_frame() as u64,
                window_len: openstar_detector_window_len() as usize,
            });
        }
    }
    readings
}

fn native(samples: &[f32], rate: f64, hop_ms: f64) -> Vec<PitchReading> {
    let mut maker = ReadingMaker::new(Mpm::new(), rate, hop_ms);
    samples
        .chunks(128)
        .filter_map(|b| maker.push_block(b))
        .collect()
}

#[test]
fn the_exports_report_what_the_reading_maker_reports() {
    for rate in [44_100.0, 48_000.0] {
        // A high tone (short window), a low one (long window), then silence.
        let mut samples = tone(24_000, 220.0, rate);
        samples.extend(tone(24_000, 98.0, rate));
        samples.extend(vec![0.0; 8_000]);
        for (local_mic, hop_ms) in [(false, PHONE_HOP_MS), (true, LOCAL_MIC_HOP_MS)] {
            let readings = via_exports(&samples, rate, local_mic);
            assert_eq!(readings, native(&samples, rate, hop_ms));
            assert!(readings.iter().any(|r| r.pitch.is_some()));
            assert!(readings.iter().any(|r| r.loudness_dbfs == -120.0));
            assert!(readings.iter().any(|r| r.window_len == 1024));
            assert!(readings.iter().any(|r| r.window_len == 1536));
        }
    }
}

#[test]
fn a_restart_counts_frames_from_zero_again() {
    let samples = tone(4_096, 440.0, 48_000.0);
    let first = via_exports(&samples, 48_000.0, false);
    let second = via_exports(&samples, 48_000.0, false);
    assert_eq!(first, second);
    assert_eq!(first[0].end_frame, 1536);
}

#[test]
fn a_block_over_the_capacity_is_cut_to_it() {
    openstar_detector_start(48_000.0, 0);
    for _ in 0..11 {
        assert_eq!(openstar_detector_push(10_000), 0);
    }
    // 12 × 128 = 1536 frames: the long window is full.
    assert_eq!(openstar_detector_push(10_000), 1);
    assert_eq!(openstar_detector_end_frame(), 1536.0);
    assert_eq!(openstar_detector_window_len(), 1024.0);
}

/// The clock exports run the same session as the crate: NaN is "none", and
/// each id is its own session.
#[test]
fn clock_sessions_behind_the_exports() {
    let phone = openstar_clock_new(0);
    let local = openstar_clock_new(1);
    assert_ne!(phone, 0);
    assert_ne!(phone, local);
    let half = 512.0 / 48.0;

    openstar_clock_start_capture(phone, 0.0);
    openstar_clock_start_capture(local, 0.0);
    assert_eq!(openstar_clock_poll_ping(phone, 0.0), 0.0);
    assert_eq!(openstar_clock_next_ping_at(phone), 200.0);
    assert!(openstar_clock_poll_ping(local, 0.0).is_nan());
    assert!(openstar_clock_next_ping_at(local).is_nan());

    // Before a pong a Phone's reading is dropped; a Local mic's is not.
    assert!(openstar_clock_stamp(phone, 4800.0, 1024.0, 48000.0, 101.0).is_nan());
    assert_eq!(
        openstar_clock_stamp(local, 4800.0, 1024.0, 48000.0, 101.0),
        101.0 - half
    );
    assert!(openstar_clock_offset(phone).is_nan());
    assert_eq!(openstar_clock_offset(local), 0.0);

    openstar_clock_receive_pong(phone, 0.0, 4.0, 1002.0, 7.0);
    assert_eq!(openstar_clock_offset(phone), 1000.0);
    let stamp = openstar_clock_stamp(phone, 9600.0, 1024.0, 48000.0, 201.0);
    assert!((stamp - (201.0 - half + 1000.0)).abs() < 1e-9, "{stamp}");

    openstar_clock_restart_sync(phone, 300.0);
    assert!(openstar_clock_offset(phone).is_nan());
    openstar_clock_stop_capture(phone);
    assert!(openstar_clock_next_ping_at(phone).is_nan());

    // A freed id reads as none and is given out again.
    openstar_clock_free(phone);
    assert!(openstar_clock_offset(phone).is_nan());
    assert!(openstar_clock_stamp(phone, 9600.0, 1024.0, 48000.0, 201.0).is_nan());
    assert_eq!(openstar_clock_new(0), phone);
    assert!(openstar_clock_offset(0).is_nan());
}
