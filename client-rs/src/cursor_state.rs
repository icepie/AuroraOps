//! Remote cursor state & heartbeat throttling for zero-latency separate cursor rendering.

use serde::{Deserialize, Serialize};

pub const CURSOR_HEARTBEAT_INTERVAL_MS: u64 = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorState {
    pub render_mode: String,
    pub shape: String,
    pub visible: bool,
    pub x: i32,
    pub y: i32,
    #[serde(default)]
    pub hotspot_x: i32,
    #[serde(default)]
    pub hotspot_y: i32,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub hidden_reason: String,
    #[serde(default)]
    pub ts: i64,
}

impl Default for CursorState {
    fn default() -> Self {
        Self {
            render_mode: "unknown".to_string(),
            shape: "default".to_string(),
            visible: true,
            x: 0,
            y: 0,
            hotspot_x: 0,
            hotspot_y: 0,
            width: 0,
            height: 0,
            hidden_reason: String::new(),
            ts: 0,
        }
    }
}

/// Returns `true` when `next` differs from `prev` (ignoring timestamp) or when
/// the 500ms cursor heartbeat interval has elapsed.
pub fn should_emit_cursor(prev: &CursorState, next: &CursorState, last_emit_ms: u64, now_ms: u64) -> bool {
    if last_emit_ms == 0 || now_ms < last_emit_ms {
        return true;
    }
    let changed = prev.render_mode != next.render_mode
        || prev.shape != next.shape
        || prev.visible != next.visible
        || prev.x != next.x
        || prev.y != next.y
        || prev.hotspot_x != next.hotspot_x
        || prev.hotspot_y != next.hotspot_y
        || prev.width != next.width
        || prev.height != next.height
        || prev.hidden_reason != next.hidden_reason;
    changed || (now_ms - last_emit_ms >= CURSOR_HEARTBEAT_INTERVAL_MS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn throttles_identical_cursor_and_emits_on_change_or_heartbeat() {
        let base = CursorState {
            render_mode: "separate".into(),
            shape: "default".into(),
            visible: true,
            x: 120,
            y: 240,
            ..Default::default()
        };
        assert!(should_emit_cursor(&CursorState::default(), &base, 0, 1000));
        assert!(!should_emit_cursor(&base, &base, 1000, 1300));
        assert!(should_emit_cursor(&base, &base, 1000, 1500));

        let mut pointer = base.clone();
        pointer.shape = "pointer".into();
        assert!(should_emit_cursor(&base, &pointer, 1000, 1050));
    }
}
