package tunnel

import "strings"

// DesktopCapabilities summarizes all live remote desktop protocol transports
// currently available for a given device. Shared across DesktopCreate, device
// inspection, and protocol-switching endpoints.
type DesktopCapabilities struct {
	HasAirhand         bool     `json:"hasAirhand"`
	HasAirhandQUIC     bool     `json:"hasAirhandQuic"`
	HasAirhandWS       bool     `json:"hasAirhandWs"`
	HasWeylus          bool     `json:"hasWeylus"`
	AirhandTransport   string   `json:"airhandTransport"`
	SupportedProtocols []string `json:"supportedProtocols"`
}

// DesktopCapabilities returns a unified snapshot of all remote desktop protocols
// (Airhand QUIC/WS, Weylus GPU, MJPEG) available for deviceID.
func (m *Manager) DesktopCapabilities(deviceID uint64, transportPref string) DesktopCapabilities {
	m.mu.RLock()
	hasQuic := m.airhandQUIC[deviceID] != nil
	hasWS := m.airhandWS[deviceID] != nil
	hasWeylus := m.gpuTunnels[deviceID] != nil
	m.mu.RUnlock()

	hasAirhand := hasQuic || hasWS
	airhandTransport := selectAirhandTransport(transportPref, hasQuic, hasWS)

	supported := make([]string, 0, 3)
	if hasAirhand {
		supported = append(supported, "airhand")
	}
	if hasWeylus {
		supported = append(supported, "weylus")
	}
	supported = append(supported, "mjpeg")

	return DesktopCapabilities{
		HasAirhand:         hasAirhand,
		HasAirhandQUIC:     hasQuic,
		HasAirhandWS:       hasWS,
		HasWeylus:          hasWeylus,
		AirhandTransport:   airhandTransport,
		SupportedProtocols: supported,
	}
}

func selectAirhandTransport(preferred string, quic, ws bool) string {
	if ws && (!quic || strings.EqualFold(strings.TrimSpace(preferred), "ws")) {
		return "ws"
	}
	if quic {
		return "quic"
	}
	return ""
}
