package agentproto

import "encoding/json"

// Frame is the multiplexed control & data message exchanged between
// AuroraOps server and enrolled device agents over /api/v1/client/channel/ws.
type Frame struct {
	Type       string          `json:"type"`
	RequestID  string          `json:"requestId,omitempty"`
	SessionID  string          `json:"sessionId,omitempty"`
	IntervalMs int             `json:"intervalMs,omitempty"`
	Action     string          `json:"action,omitempty"`
	PID        int32           `json:"pid,omitempty"`
	Cols       int             `json:"cols,omitempty"`
	Rows       int             `json:"rows,omitempty"`
	Payload    json.RawMessage `json:"payload,omitempty"`
	Data       string          `json:"data,omitempty"` // base64 for binary payloads
	Error      string          `json:"error,omitempty"`
}

const (
	FrameAuth                = "auth"
	FrameAuthRes             = "auth_res"
	FramePing                = "ping"
	FramePong                = "pong"
	FrameTelemetryProfile    = "telemetry_profile"
	FrameTelemetryMetrics    = "telemetry_metrics"
	FrameTelemetrySubscribe  = "telemetry_subscribe"
	FrameTelemetryInspect    = "telemetry_inspect"
	FrameTelemetryInspectRes = "telemetry_inspect_res"
	FramePowerCommand        = "power_command"
	FramePowerCommandRes     = "power_command_res"
	FrameExecCommand         = "exec_command"
	FrameExecCommandRes      = "exec_command_res"
	FrameCollectInventory    = "collect_inventory"
	FrameCollectInventoryRes = "collect_inventory_res"
	FrameSetWallpaper        = "set_wallpaper"
	FrameSetWallpaperRes     = "set_wallpaper_res"
	FrameGetWallpaper        = "get_wallpaper"
	FrameGetWallpaperRes     = "get_wallpaper_res"

	FrameTermOpen   = "term_open"
	FrameTermInput  = "term_input"
	FrameTermResize = "term_resize"
	FrameTermClose  = "term_close"
	FrameTermOutput = "term_output"
	FrameTermExit   = "term_exit"

	FrameFileReq = "file_req"
	FrameFileRes = "file_res"

	FrameNetworkReq = "network_req"
	FrameNetworkRes = "network_res"

	FramePlatformReq = "platform_req"
	FramePlatformRes = "platform_res"

	FrameDesktopOpen      = "desktop_open"
	FrameDesktopConfig    = "desktop_config"
	FrameDesktopInput     = "desktop_input"
	FrameDesktopClipboard = "desktop_clipboard"
	FrameDesktopAudioCtrl = "desktop_audio_ctrl"
	FrameDesktopAudio     = "desktop_audio"
	FrameDesktopCursor    = "desktop_cursor"
	FrameDesktopClose     = "desktop_close"
	FrameDesktopFrame     = "desktop_frame"
	FrameDesktopClosed    = "desktop_closed"

	FrameChatSend       = "chat_send"
	FrameChatPush       = "chat_push"
	FrameChatAck        = "chat_ack"
	FrameChatCleared    = "chat_cleared"
	FrameSupportRequest = "support_request"
	FrameSupportCancel  = "support_cancel"
	FrameSupportStatus  = "support_status"

	FrameClientUpdate    = "client_update"
	FrameClientUpdateRes = "client_update_res"

	FrameTamperPolicy       = "tamper_policy"
	FrameTamperLease        = "tamper_lease"
	FrameClientUninstall    = "client_uninstall"
	FrameClientUninstallRes = "client_uninstall_res"
	FrameTamperAlert        = "tamper_alert"

	FrameCuaReq = "cua_req"
	FrameCuaRes = "cua_res"

	FramePeripheralPolicy    = "peripheral_policy"
	FramePeripheralPolicyAck = "peripheral_policy_ack"
	FramePeripheralEvent     = "peripheral_event"

	// RDev-compatible SSH gateway frames (interactive PTY, exec, SFTP, -L/-R port forwarding).
	FrameSSHOpen        = "ssh_open"
	FrameSSHData        = "ssh_data"
	FrameSSHStderr      = "ssh_stderr"
	FrameSSHStdinClose  = "ssh_stdin_close"
	FrameSSHResize      = "ssh_resize"
	FrameSSHClose       = "ssh_close"
	FrameSSHExit        = "ssh_exit"
	FrameTCPConnect     = "tcp_connect"
	FrameTCPOpen        = "tcp_open"
	FrameTCPFail        = "tcp_fail"
	FrameTCPData        = "tcp_data"
	FrameTCPClose       = "tcp_close"
	FrameTCPListen      = "tcp_listen"
	FrameTCPListenOK    = "tcp_listen_ok"
	FrameTCPAccept      = "tcp_accept"
	FrameTCPListenClose = "tcp_listen_close"
)
