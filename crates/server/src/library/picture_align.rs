//! Lining up a picture with a Song's audio by their sound: the `#VIDEOGAP`
//! a picture-only Video change sets.
//!
//! A music video usually holds the same recording as the Song's audio,
//! shifted by an intro and perhaps cut or lengthened later. Both are decoded
//! to mono at [`SAMPLE_RATE`] and reduced to two features per 10 ms frame:
//! the log loudness envelope and its rises (onsets). The first
//! [`WINDOW_SECONDS`] of the Song's audio are slid along the video's sound
//! from −[`MAX_GAP_SECONDS`] to +[`MAX_GAP_SECONDS`], and each shift scores
//! the Pearson correlation of the overlapping frames. The best loudness
//! shift is the gap: the video's time is the audio's time plus it.
//!
//! The gap is sure only when the loudness peak is clear (at least
//! [`MIN_LOUDNESS`], and the best shift more than [`RIVAL_AWAY_FRAMES`]
//! away scores at most [`MAX_RIVAL_RATIO`] of it) and the onsets agree
//! (their own peak reaches [`MIN_ONSETS`] within [`AGREE_FRAMES`] of it).
//! Tuned on real pairs: Gracie Abrams' and Death Cab for Cutie's official
//! audio against their music videos land within 50 ms of the `#VIDEOGAP`
//! their USDB texts give (3.65 s, 27.04 s), and unrelated pairs are not sure.

use std::ffi::OsString;
use std::path::Path;

use openstar_protocol::UserMessage;

use crate::jobs::Slot;

/// The sample rate the sound is decoded to: plenty for a loudness envelope.
pub(crate) const SAMPLE_RATE: u32 = 8000;

/// Samples per 10 ms frame.
const HOP: usize = (SAMPLE_RATE / 100) as usize;

/// How much of the Song's audio is matched, from its start.
pub(crate) const WINDOW_SECONDS: u32 = 60;

/// The largest gap looked for, either way.
pub(crate) const MAX_GAP_SECONDS: u32 = 120;

const FRAMES_PER_SECOND: i64 = 100;
const MIN_LOUDNESS: f32 = 0.5;
const MAX_RIVAL_RATIO: f32 = 0.8;
const RIVAL_AWAY_FRAMES: i64 = 200;
const MIN_ONSETS: f32 = 0.3;
const AGREE_FRAMES: i64 = 10;

/// Where a picture lines up with the audio.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Alignment {
    /// The video's time is the audio's time plus this, in whole 10 ms.
    pub gap_seconds: f64,
    /// Whether the match is clear (see the module docs).
    pub sure: bool,
}

/// Lines up `video` (the picture's sound) with `audio` (the Song's), both
/// mono at [`SAMPLE_RATE`]. `None` when either is too short to compare.
pub(crate) fn align(audio: &[f32], video: &[f32]) -> Option<Alignment> {
    let window = (WINDOW_SECONDS as usize) * 100;
    let (audio_loud, audio_onsets) = features(audio);
    let (video_loud, video_onsets) = features(video);
    let audio_loud = &audio_loud[..audio_loud.len().min(window)];
    let audio_onsets = &audio_onsets[..audio_onsets.len().min(window)];
    if audio_loud.len() < 2 * FRAMES_PER_SECOND as usize {
        return None;
    }
    let max_lag = i64::from(MAX_GAP_SECONDS) * FRAMES_PER_SECOND;
    let loud = correlations(audio_loud, &video_loud, max_lag);
    let (best_lag, best) = peak(&loud)?;
    let rival = loud
        .iter()
        .filter(|(lag, _)| (lag - best_lag).abs() > RIVAL_AWAY_FRAMES)
        .map(|(_, score)| *score)
        .fold(f32::MIN, f32::max);
    let onsets = correlations(audio_onsets, &video_onsets, max_lag);
    let onsets_agree = peak(&onsets)
        .is_some_and(|(lag, score)| score >= MIN_ONSETS && (lag - best_lag).abs() <= AGREE_FRAMES);
    let sure = best >= MIN_LOUDNESS && rival <= MAX_RIVAL_RATIO * best && onsets_agree;
    #[expect(clippy::cast_precision_loss, reason = "at most ±12 000 frames")]
    let gap_seconds = best_lag as f64 / FRAMES_PER_SECOND as f64;
    Some(Alignment { gap_seconds, sure })
}

/// The log loudness envelope and its rises, one value per 10 ms frame.
fn features(samples: &[f32]) -> (Vec<f32>, Vec<f32>) {
    let loudness: Vec<f32> = samples
        .as_chunks::<HOP>()
        .0
        .iter()
        .map(|frame| {
            #[expect(clippy::cast_precision_loss, reason = "80 samples")]
            let mean = frame.iter().map(|s| s * s).sum::<f32>() / HOP as f32;
            (mean.sqrt() + 1e-4).ln()
        })
        .collect();
    let onsets = std::iter::once(0.0)
        .chain(loudness.windows(2).map(|pair| (pair[1] - pair[0]).max(0.0)))
        .collect();
    (loudness, onsets)
}

/// The Pearson correlation of `audio` with `video` shifted by each lag from
/// −`max_lag` to +`max_lag` frames (video index = audio index + lag), for
/// the lags whose overlap covers at least half of `audio`.
fn correlations(audio: &[f32], video: &[f32], max_lag: i64) -> Vec<(i64, f32)> {
    let len = i64::try_from(audio.len()).unwrap_or(i64::MAX);
    let video_len = i64::try_from(video.len()).unwrap_or(i64::MAX);
    let sums = |values: &[f32]| {
        let mut sum = vec![0.0f64; values.len() + 1];
        let mut squares = vec![0.0f64; values.len() + 1];
        for (i, v) in values.iter().enumerate() {
            sum[i + 1] = sum[i] + f64::from(*v);
            squares[i + 1] = squares[i] + f64::from(*v) * f64::from(*v);
        }
        (sum, squares)
    };
    let (audio_sum, audio_squares) = sums(audio);
    let (video_sum, video_squares) = sums(video);
    let mut out = Vec::new();
    for lag in -max_lag..=max_lag {
        let start = 0.max(-lag);
        let end = len.min(video_len - lag);
        if end - start < len / 2 {
            continue;
        }
        #[expect(
            clippy::cast_sign_loss,
            clippy::cast_possible_truncation,
            reason = "in range"
        )]
        let (a0, a1, v0, v1) = (
            start as usize,
            end as usize,
            (start + lag) as usize,
            (end + lag) as usize,
        );
        let dot: f64 = audio[a0..a1]
            .iter()
            .zip(&video[v0..v1])
            .map(|(a, v)| f64::from(*a) * f64::from(*v))
            .sum();
        #[expect(clippy::cast_precision_loss, reason = "at most a few thousand frames")]
        let n = (a1 - a0) as f64;
        let (sa, sv) = (audio_sum[a1] - audio_sum[a0], video_sum[v1] - video_sum[v0]);
        let (qa, qv) = (
            audio_squares[a1] - audio_squares[a0],
            video_squares[v1] - video_squares[v0],
        );
        let covariance = dot - sa * sv / n;
        let spread = ((qa - sa * sa / n) * (qv - sv * sv / n)).sqrt();
        #[expect(clippy::cast_possible_truncation, reason = "a correlation, −1 to 1")]
        let score = if spread > 1e-9 {
            (covariance / spread) as f32
        } else {
            0.0
        };
        out.push((lag, score));
    }
    out
}

/// The best-scoring lag, the earliest on a tie.
fn peak(scores: &[(i64, f32)]) -> Option<(i64, f32)> {
    scores
        .iter()
        .copied()
        .fold(None, |best: Option<(i64, f32)>, (lag, score)| match best {
            Some((_, top)) if top >= score => best,
            _ => Some((lag, score)),
        })
}

/// The ffmpeg arguments that decode the first `seconds` of `source`'s first
/// audio stream to mono `f32` PCM at [`SAMPLE_RATE`] on stdout.
fn decode_args(source: &Path, seconds: u32) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "error"]
        .map(OsString::from)
        .to_vec();
    args.push("-i".into());
    args.push(source.as_os_str().to_owned());
    args.extend(["-map", "0:a:0", "-ac", "1", "-ar"].map(OsString::from));
    args.push(SAMPLE_RATE.to_string().into());
    args.push("-t".into());
    args.push(seconds.to_string().into());
    args.extend(["-f", "f32le", "-"].map(OsString::from));
    args
}

/// Decodes the first `seconds` of `source`'s sound with ffmpeg in the job's
/// slot (a cancel kills it).
pub(crate) async fn decode(
    slot: &Slot,
    source: &Path,
    seconds: u32,
) -> Result<Vec<f32>, UserMessage> {
    let mut command = slot.command("ffmpeg");
    for arg in decode_args(source, seconds) {
        command = command.arg(arg);
    }
    let mut bytes: Vec<u8> = Vec::new();
    command
        .run_bytes(|chunk| bytes.extend_from_slice(chunk))
        .await?;
    Ok(bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|sample| f32::from_le_bytes(*sample))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A sound with an uneven loudness: noise whose level jumps every so
    /// often, from a seeded generator, `seconds` long.
    fn sound(seed: u64, seconds: usize) -> Vec<f32> {
        let mut state = seed;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            #[expect(clippy::cast_precision_loss, reason = "a test signal")]
            let unit = (state >> 11) as f32 / (1u64 << 53) as f32;
            unit
        };
        let mut level = 0.5;
        (0..seconds * SAMPLE_RATE as usize)
            .map(|i| {
                if i % 1300 == 0 {
                    level = 0.05 + next();
                }
                level * (next() - 0.5)
            })
            .collect()
    }

    fn silence(seconds: f64) -> Vec<f32> {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a test length"
        )]
        let n = (seconds * f64::from(SAMPLE_RATE)) as usize;
        vec![0.0; n]
    }

    #[test]
    fn a_video_with_an_intro_lines_up_after_it() {
        let audio = sound(1, 20);
        let video: Vec<f32> = silence(3.7)
            .into_iter()
            .chain(audio.iter().copied())
            .chain(sound(2, 5))
            .collect();
        let found = align(&audio, &video).unwrap();
        assert!((found.gap_seconds - 3.7).abs() < 0.011, "{found:?}");
        assert!(found.sure, "{found:?}");
    }

    #[test]
    fn a_video_that_starts_later_than_the_audio_has_a_negative_gap() {
        let audio = sound(3, 20);
        let video = audio[2 * SAMPLE_RATE as usize..].to_vec();
        let found = align(&audio, &video).unwrap();
        assert!((found.gap_seconds + 2.0).abs() < 0.011, "{found:?}");
        assert!(found.sure, "{found:?}");
    }

    #[test]
    fn another_recording_is_not_sure() {
        let found = align(&sound(4, 20), &sound(5, 30)).unwrap();
        assert!(!found.sure, "{found:?}");
    }

    #[test]
    fn audio_too_short_to_match_gives_nothing() {
        assert_eq!(align(&sound(6, 1), &sound(6, 10)), None);
        assert_eq!(align(&silence(0.0), &sound(6, 10)), None);
    }

    #[test]
    fn decodes_the_start_of_the_first_audio_stream_to_mono_f32() {
        let args = decode_args(Path::new("/songs/a b/video.mp4"), 60);
        let args: Vec<&str> = args.iter().map(|a| a.to_str().unwrap()).collect();
        assert_eq!(
            args,
            [
                "-hide_banner",
                "-nostdin",
                "-nostats",
                "-loglevel",
                "error",
                "-i",
                "/songs/a b/video.mp4",
                "-map",
                "0:a:0",
                "-ac",
                "1",
                "-ar",
                "8000",
                "-t",
                "60",
                "-f",
                "f32le",
                "-"
            ]
        );
    }
}
