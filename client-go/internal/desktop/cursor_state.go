package desktop

const (
	CursorRenderSeparate = "separate"
	CursorRenderEmbedded = "embedded"
	CursorRenderHidden   = "hidden"
	CursorRenderUnknown  = "unknown"

	cursorHeartbeatIntervalMS uint64 = 500
)

// CursorState describes host cursor visibility, shape, hotspot, and rendering
// mode so the remote viewer can draw a zero-latency local cursor or suppress
// duplicate cursors when already embedded in the video frame.
type CursorState struct {
	RenderMode   string `json:"renderMode"`
	Shape        string `json:"shape"`
	Visible      bool   `json:"visible"`
	X            int    `json:"x"`
	Y            int    `json:"y"`
	HotspotX     int    `json:"hotspotX,omitempty"`
	HotspotY     int    `json:"hotspotY,omitempty"`
	Width        int    `json:"width,omitempty"`
	Height       int    `json:"height,omitempty"`
	HiddenReason string `json:"hiddenReason,omitempty"`
	TS           int64  `json:"ts,omitempty"`
}

// ShouldEmitCursor reports whether a newly sampled cursor state should be
// transmitted (either because state changed or the 500ms heartbeat elapsed).
func ShouldEmitCursor(prev, next CursorState, lastEmitMS, nowMS uint64) bool {
	if lastEmitMS == 0 || nowMS < lastEmitMS {
		return true
	}
	if prev.RenderMode != next.RenderMode ||
		prev.Shape != next.Shape ||
		prev.Visible != next.Visible ||
		prev.X != next.X ||
		prev.Y != next.Y ||
		prev.HotspotX != next.HotspotX ||
		prev.HotspotY != next.HotspotY ||
		prev.Width != next.Width ||
		prev.Height != next.Height ||
		prev.HiddenReason != next.HiddenReason {
		return true
	}
	return nowMS-lastEmitMS >= cursorHeartbeatIntervalMS
}
