//! One-way remote system audio loopback packetizer & configuration helpers.

use serde::{Deserialize, Serialize};

pub const DEFAULT_AUDIO_SAMPLE_RATE: u32 = 48_000;
pub const DEFAULT_AUDIO_CHANNELS: u16 = 2;
pub const AUDIO_FRAME_DURATION_MS: u32 = 20;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAudioCtrl {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub sample_rate: u32,
    #[serde(default)]
    pub channels: u16,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAudioMeta {
    pub format: &'static str,
    pub sample_rate: u32,
    pub channels: u16,
    pub ts: i64,
}

/// Normalizes audio stream metadata and computes the 20ms PCM16LE chunk byte size.
pub fn normalize_audio_params(sample_rate: u32, channels: u16) -> (u32, u16, usize) {
    let rate = if sample_rate == 0 {
        DEFAULT_AUDIO_SAMPLE_RATE
    } else {
        sample_rate.clamp(8_000, 96_000)
    };
    let ch = if channels == 1 || channels == 2 {
        channels
    } else {
        DEFAULT_AUDIO_CHANNELS
    };
    let chunk_bytes = (rate as usize) * (ch as usize) * 2 * (AUDIO_FRAME_DURATION_MS as usize) / 1000;
    (rate, ch, chunk_bytes)
}

pub fn build_audio_meta(sample_rate: u32, channels: u16, ts_millis: i64) -> DesktopAudioMeta {
    let (rate, ch, _) = normalize_audio_params(sample_rate, channels);
    DesktopAudioMeta {
        format: "pcm_s16le",
        sample_rate: rate,
        channels: ch,
        ts: ts_millis,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_pcm16_audio_params_and_chunk_size() {
        let (rate, ch, bytes) = normalize_audio_params(0, 0);
        assert_eq!((rate, ch, bytes), (48_000, 2, 3840));

        let meta = build_audio_meta(44_100, 1, 1_700_000_000_000);
        assert_eq!(meta.format, "pcm_s16le");
        assert_eq!(meta.sample_rate, 44_100);
        assert_eq!(meta.channels, 1);
    }
}
