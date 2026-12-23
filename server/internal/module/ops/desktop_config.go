package ops

import (
	"context"
	"strings"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const (
	DesktopProtocolAuto    = "auto"
	DesktopProtocolAirhand = "airhand"
	DesktopProtocolWeylus  = "weylus"
	DesktopProtocolMjpeg   = "mjpeg"

	DesktopTransportAuto = "auto"
	DesktopTransportQUIC = "quic"
	DesktopTransportWS   = "ws"
)

// OpsDesktopConfig stores global server-side remote desktop protocol and quality defaults.
// Singleton row with ID = 1 in <prefix>ops_desktop_config.
type OpsDesktopConfig struct {
	ID                 uint64    `json:"id" gorm:"primaryKey;column:id"`
	DefaultProtocol    string    `json:"defaultProtocol" gorm:"column:default_protocol;size:16;not null;default:'auto'"`
	AllowSessionSwitch bool      `json:"allowSessionSwitch" gorm:"column:allow_session_switch;not null;default:true"`
	TransportMode      string    `json:"transportMode" gorm:"column:transport_mode;size:16;not null;default:'auto'"`
	PreferredCodec     string    `json:"preferredCodec" gorm:"column:preferred_codec;size:16;not null;default:'auto'"`
	MaxFps             int       `json:"maxFps" gorm:"column:max_fps;not null;default:60"`
	BitrateKbps        int       `json:"bitrateKbps" gorm:"column:bitrate_kbps;not null;default:8000"`
	AdaptiveBitrate    bool      `json:"adaptiveBitrate" gorm:"column:adaptive_bitrate;not null;default:true"`
	LocalCursor        bool      `json:"localCursor" gorm:"column:local_cursor;not null;default:true"`
	AudioEnabled       bool      `json:"audioEnabled" gorm:"column:audio_enabled;not null;default:false"`
	UpdatedAt          time.Time `json:"updatedAt" gorm:"column:updated_at"`
}

func (OpsDesktopConfig) TableName() string { return "hg_ops_desktop_config" }

func DefaultDesktopConfig() OpsDesktopConfig {
	return OpsDesktopConfig{
		ID:                 1,
		DefaultProtocol:    DesktopProtocolAuto,
		AllowSessionSwitch: true,
		TransportMode:      DesktopTransportAuto,
		PreferredCodec:     "auto",
		MaxFps:             60,
		BitrateKbps:        8000,
		AdaptiveBitrate:    true,
		LocalCursor:        true,
		AudioEnabled:       false,
	}
}

func normalizeDesktopProtocol(v string, allowEmpty bool) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case DesktopProtocolAirhand:
		return DesktopProtocolAirhand
	case DesktopProtocolWeylus:
		return DesktopProtocolWeylus
	case DesktopProtocolMjpeg:
		return DesktopProtocolMjpeg
	case DesktopProtocolAuto:
		return DesktopProtocolAuto
	case "":
		if allowEmpty {
			return ""
		}
		return DesktopProtocolAuto
	default:
		if allowEmpty {
			return ""
		}
		return DesktopProtocolAuto
	}
}

func normalizeDesktopTransport(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case DesktopTransportQUIC:
		return DesktopTransportQUIC
	case DesktopTransportWS:
		return DesktopTransportWS
	default:
		return DesktopTransportAuto
	}
}

func normalizePreferredCodec(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "av1", "h265", "hevc":
		if strings.ToLower(strings.TrimSpace(v)) == "hevc" {
			return "h265"
		}
		return strings.ToLower(strings.TrimSpace(v))
	case "h264":
		return "h264"
	default:
		return "auto"
	}
}

func (h *Handler) LoadDesktopConfig(ctx context.Context) OpsDesktopConfig {
	cfg := DefaultDesktopConfig()
	if h == nil || h.db == nil {
		return cfg
	}
	var row OpsDesktopConfig
	if err := h.db.WithContext(ctx).First(&row, 1).Error; err != nil {
		return cfg
	}
	row.DefaultProtocol = normalizeDesktopProtocol(row.DefaultProtocol, false)
	row.TransportMode = normalizeDesktopTransport(row.TransportMode)
	row.PreferredCodec = normalizePreferredCodec(row.PreferredCodec)
	if row.MaxFps < 15 || row.MaxFps > 120 {
		row.MaxFps = 60
	}
	if row.BitrateKbps < 500 || row.BitrateKbps > 50000 {
		row.BitrateKbps = 8000
	}
	return row
}

// DesktopConfigGet returns the server-persisted remote desktop protocol configuration
// along with live UDP 4433 QUIC listener status.
func (h *Handler) DesktopConfigGet(c *gin.Context) {
	cfg := h.LoadDesktopConfig(c.Request.Context())
	quicInfo := gin.H{
		"running":          false,
		"address":          "",
		"fingerprint":      "",
		"connectedDevices": 0,
	}
	if h.tunnel != nil {
		st := h.tunnel.AirhandQUICStatus()
		quicInfo = gin.H{
			"running":          st.Running,
			"address":          st.Address,
			"fingerprint":      st.Fingerprint,
			"connectedDevices": st.ConnectedDevices,
		}
	}
	response.OK(c, gin.H{
		"config": cfg,
		"quic":   quicInfo,
	})
}

type desktopConfigSaveReq struct {
	DefaultProtocol    *string `json:"defaultProtocol"`
	AllowSessionSwitch *bool   `json:"allowSessionSwitch"`
	TransportMode      *string `json:"transportMode"`
	PreferredCodec     *string `json:"preferredCodec"`
	MaxFps             *int    `json:"maxFps"`
	BitrateKbps        *int    `json:"bitrateKbps"`
	AdaptiveBitrate    *bool   `json:"adaptiveBitrate"`
	LocalCursor        *bool   `json:"localCursor"`
	AudioEnabled       *bool   `json:"audioEnabled"`
}

// DesktopConfigSave updates the server-persisted remote desktop protocol configuration.
func (h *Handler) DesktopConfigSave(c *gin.Context) {
	var req desktopConfigSaveReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	cfg := h.LoadDesktopConfig(c.Request.Context())
	cfg.ID = 1
	if req.DefaultProtocol != nil {
		cfg.DefaultProtocol = normalizeDesktopProtocol(*req.DefaultProtocol, false)
	}
	if req.AllowSessionSwitch != nil {
		cfg.AllowSessionSwitch = *req.AllowSessionSwitch
	}
	if req.TransportMode != nil {
		cfg.TransportMode = normalizeDesktopTransport(*req.TransportMode)
	}
	if req.PreferredCodec != nil {
		cfg.PreferredCodec = normalizePreferredCodec(*req.PreferredCodec)
	}
	if req.MaxFps != nil {
		fps := *req.MaxFps
		if fps < 15 {
			fps = 15
		}
		if fps > 120 {
			fps = 120
		}
		cfg.MaxFps = fps
	}
	if req.BitrateKbps != nil {
		kbps := *req.BitrateKbps
		if kbps < 500 {
			kbps = 500
		}
		if kbps > 50000 {
			kbps = 50000
		}
		cfg.BitrateKbps = kbps
	}
	if req.AdaptiveBitrate != nil {
		cfg.AdaptiveBitrate = *req.AdaptiveBitrate
	}
	if req.LocalCursor != nil {
		cfg.LocalCursor = *req.LocalCursor
	}
	if req.AudioEnabled != nil {
		cfg.AudioEnabled = *req.AudioEnabled
	}
	cfg.UpdatedAt = time.Now()

	if err := h.db.WithContext(c.Request.Context()).Save(&cfg).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"config": cfg})
}

func resolveDesktopProtocol(
	requested string,
	deviceOverride string,
	globalCfg OpsDesktopConfig,
	hasAirhand bool,
	hasWeylus bool,
) string {
	isSupported := func(p string) bool {
		switch p {
		case DesktopProtocolAirhand:
			return hasAirhand
		case DesktopProtocolWeylus:
			return hasWeylus
		case DesktopProtocolMjpeg:
			return true
		default:
			return false
		}
	}

	reqNorm := normalizeDesktopProtocol(requested, true)
	if globalCfg.AllowSessionSwitch && reqNorm != "" && reqNorm != DesktopProtocolAuto && isSupported(reqNorm) {
		return reqNorm
	}

	devNorm := normalizeDesktopProtocol(deviceOverride, true)
	if devNorm != "" && devNorm != DesktopProtocolAuto && isSupported(devNorm) {
		return devNorm
	}

	globalNorm := normalizeDesktopProtocol(globalCfg.DefaultProtocol, false)
	if globalNorm != DesktopProtocolAuto && isSupported(globalNorm) {
		return globalNorm
	}

	if hasAirhand {
		return DesktopProtocolAirhand
	}
	if hasWeylus {
		return DesktopProtocolWeylus
	}
	return DesktopProtocolMjpeg
}
