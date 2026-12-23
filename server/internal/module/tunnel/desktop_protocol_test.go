package tunnel

import (
	"slices"
	"testing"
)

func TestDesktopTransportConsistency(t *testing.T) {
	q, w := &airhandQUICPeer{}, &airhandWSPeer{}
	m := Manager{
		airhandQUIC: map[uint64]*airhandQUICPeer{1: q, 3: q},
		airhandWS:   map[uint64]*airhandWSPeer{2: w, 3: w},
		gpuTunnels:  map[uint64]*gpuDesktopTunnel{3: {}},
	}
	for _, tc := range []struct {
		id         uint64
		pref, want string
		peer       airhandPeer
		protocols  []string
	}{
		{0, "auto", "", nil, []string{"mjpeg"}},
		{1, "ws", "quic", q, []string{"airhand", "mjpeg"}},
		{2, "quic", "ws", w, []string{"airhand", "mjpeg"}},
		{3, " WS ", "ws", w, []string{"airhand", "weylus", "mjpeg"}},
		{3, "auto", "quic", q, []string{"airhand", "weylus", "mjpeg"}},
	} {
		caps := m.DesktopCapabilities(tc.id, tc.pref)
		if caps.AirhandTransport != tc.want || m.AirhandTransportForDevice(tc.id, tc.pref) != tc.want || m.getAirhandPeer(tc.id, tc.pref) != tc.peer || !slices.Equal(caps.SupportedProtocols, tc.protocols) {
			t.Errorf("device %d preference %q: expected %q and %v, got %+v", tc.id, tc.pref, tc.want, tc.protocols, caps)
		}
	}
}
