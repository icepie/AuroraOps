//! Virtual display / headless monitor specification and host capability probing.

use serde::{Deserialize, Serialize};

pub const DEFAULT_VIRTUAL_WIDTH: u32 = 1920;
pub const DEFAULT_VIRTUAL_HEIGHT: u32 = 1080;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualDisplaySpec {
    #[serde(default = "default_display_number")]
    pub display_number: u16,
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_depth")]
    pub depth: u8,
}

fn default_display_number() -> u16 {
    99
}
fn default_width() -> u32 {
    DEFAULT_VIRTUAL_WIDTH
}
fn default_height() -> u32 {
    DEFAULT_VIRTUAL_HEIGHT
}
fn default_depth() -> u8 {
    24
}

impl Default for VirtualDisplaySpec {
    fn default() -> Self {
        Self {
            display_number: default_display_number(),
            width: default_width(),
            height: default_height(),
            depth: default_depth(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualDisplayStatus {
    pub available: bool,
    pub backend: String,
    #[serde(default)]
    pub reason: String,
}

pub fn normalize_virtual_display_spec(mut spec: VirtualDisplaySpec) -> VirtualDisplaySpec {
    if spec.display_number == 0 || spec.display_number > 255 {
        spec.display_number = 99;
    }
    spec.width = if spec.width == 0 {
        DEFAULT_VIRTUAL_WIDTH
    } else {
        spec.width.clamp(640, 3840)
    };
    spec.height = if spec.height == 0 {
        DEFAULT_VIRTUAL_HEIGHT
    } else {
        spec.height.clamp(480, 2160)
    };
    if !matches!(spec.depth, 16 | 24 | 32) {
        spec.depth = 24;
    }
    spec
}

/// Builds safe, parameterized `Xvfb` arguments (TCP disabled, RANDR enabled).
pub fn build_linux_xvfb_args(spec: VirtualDisplaySpec) -> Vec<String> {
    let n = normalize_virtual_display_spec(spec);
    vec![
        format!(":{}", n.display_number),
        "-screen".to_string(),
        "0".to_string(),
        format!("{}x{}x{}", n.width, n.height, n.depth),
        "-nolisten".to_string(),
        "tcp".to_string(),
        "+extension".to_string(),
        "RANDR".to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_virtual_display_and_builds_xvfb_args() {
        let norm = normalize_virtual_display_spec(VirtualDisplaySpec {
            display_number: 999,
            width: 100,
            height: 8000,
            depth: 8,
        });
        assert_eq!(norm.display_number, 99);
        assert_eq!(norm.width, 640);
        assert_eq!(norm.height, 2160);
        assert_eq!(norm.depth, 24);

        let args = build_linux_xvfb_args(VirtualDisplaySpec {
            display_number: 42,
            width: 1280,
            height: 720,
            depth: 24,
        });
        assert_eq!(
            args,
            vec![":42", "-screen", "0", "1280x720x24", "-nolisten", "tcp", "+extension", "RANDR"]
        );
    }
}
