package discovery

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net"
	"os"
	"runtime"
	"sort"
	"strings"
	"time"
)

const (
	ProtocolMagic      = "auroraops-discover-v1"
	DefaultServerPort  = 18097
	DefaultClientPort  = 18098
	DefaultProbeWindow = 1200 * time.Millisecond
)

type WirePacket struct {
	Magic                  string   `json:"magic"`
	Kind                   string   `json:"kind"`
	Nonce                  string   `json:"nonce,omitempty"`
	ServerID               string   `json:"serverId,omitempty"`
	ServerName             string   `json:"serverName,omitempty"`
	Scheme                 string   `json:"scheme,omitempty"`
	HTTPPort               int      `json:"httpPort,omitempty"`
	TCPPort                int      `json:"tcpPort,omitempty"`
	KCPPort                int      `json:"kcpPort,omitempty"`
	AccessPasswordRequired bool     `json:"accessPasswordRequired,omitempty"`
	Version                string   `json:"version,omitempty"`
	DeviceUUID             string   `json:"deviceUuid,omitempty"`
	DeviceName             string   `json:"deviceName,omitempty"`
	Hostname               string   `json:"hostname,omitempty"`
	OSName                 string   `json:"osName,omitempty"`
	Arch                   string   `json:"arch,omitempty"`
	LocalIPs               []string `json:"localIps,omitempty"`
	MACAddresses           []string `json:"macAddresses,omitempty"`
	Enrolled               bool     `json:"enrolled,omitempty"`
	ServerURL              string   `json:"serverUrl,omitempty"`
	ClientVersion          string   `json:"clientVersion,omitempty"`
	EnrollmentToken        string   `json:"enrollmentToken,omitempty"`
	OK                     bool     `json:"ok,omitempty"`
	Error                  string   `json:"error,omitempty"`
	DeviceID               uint64   `json:"deviceId,omitempty"`
}

type ServerCandidate struct {
	ID                     string
	Name                   string
	ServerURL              string
	AccessPasswordRequired bool
	Version                string
}

type ClientInfo struct {
	DeviceUUID    string
	DeviceName    string
	Enrolled      bool
	ServerURL     string
	ClientVersion string
}

type AdoptRequest struct {
	ServerURL       string
	EnrollmentToken string
	DeviceName      string
}

func broadcastTargets(port int) []*net.UDPAddr {
	seen := map[string]bool{}
	var out []*net.UDPAddr
	add := func(ip net.IP) {
		if ip == nil {
			return
		}
		v4 := ip.To4()
		if v4 == nil {
			return
		}
		s := v4.String()
		if seen[s] {
			return
		}
		seen[s] = true
		out = append(out, &net.UDPAddr{IP: v4, Port: port})
	}
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			addrs, err := iface.Addrs()
			if err != nil {
				continue
			}
			for _, a := range addrs {
				ipNet, ok := a.(*net.IPNet)
				if !ok {
					continue
				}
				v4 := ipNet.IP.To4()
				if v4 == nil || len(ipNet.Mask) != 4 {
					continue
				}
				bcast := make(net.IP, 4)
				for i := 0; i < 4; i++ {
					bcast[i] = v4[i] | ^ipNet.Mask[i]
				}
				add(bcast)
			}
		}
	}
	add(net.IPv4bcast)
	add(net.IPv4(127, 0, 0, 1))
	return out
}

func localIPsAndMACs() ([]string, []string) {
	var ips []string
	var macs []string
	seenIP := map[string]bool{}
	seenMAC := map[string]bool{}
	ifaces, err := net.Interfaces()
	if err != nil {
		return ips, macs
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		if mac := strings.ToLower(strings.TrimSpace(iface.HardwareAddr.String())); mac != "" && !seenMAC[mac] {
			seenMAC[mac] = true
			macs = append(macs, mac)
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			if v4 := ipNet.IP.To4(); v4 != nil && !v4.IsLoopback() {
				s := v4.String()
				if !seenIP[s] {
					seenIP[s] = true
					ips = append(ips, s)
				}
			}
		}
	}
	return ips, macs
}

// DiscoverServers broadcasts a LAN UDP probe to DefaultServerPort and returns
// every responding AuroraOps server discovered within timeout.
func DiscoverServers(ctx context.Context, serverPort int, timeout time.Duration) ([]ServerCandidate, error) {
	if serverPort <= 0 {
		serverPort = DefaultServerPort
	}
	if timeout <= 0 || timeout > 5*time.Second {
		timeout = DefaultProbeWindow
	}
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	nb := make([]byte, 8)
	_, _ = rand.Read(nb)
	nonce := hex.EncodeToString(nb)

	probe := WirePacket{
		Magic: ProtocolMagic,
		Kind:  "discover_server",
		Nonce: nonce,
	}
	raw, err := json.Marshal(probe)
	if err != nil {
		return nil, err
	}

	targets := broadcastTargets(serverPort)
	for _, dst := range targets {
		_, _ = conn.WriteToUDP(raw, dst)
	}
	go func() {
		select {
		case <-ctx.Done():
			return
		case <-time.After(250 * time.Millisecond):
			for _, dst := range targets {
				_, _ = conn.WriteToUDP(raw, dst)
			}
		}
	}()

	deadline := time.Now().Add(timeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	_ = conn.SetReadDeadline(deadline)

	byKey := map[string]ServerCandidate{}
	buf := make([]byte, 4096)
	for {
		n, raddr, err := conn.ReadFromUDP(buf)
		if err != nil {
			break
		}
		var pkt WirePacket
		if err := json.Unmarshal(buf[:n], &pkt); err != nil {
			continue
		}
		if pkt.Magic != ProtocolMagic || pkt.Kind != "server_announce" {
			continue
		}
		if pkt.Nonce != "" && pkt.Nonce != nonce {
			continue
		}
		host := "127.0.0.1"
		if raddr != nil && raddr.IP != nil {
			host = raddr.IP.String()
		}
		scheme := strings.TrimSpace(pkt.Scheme)
		if scheme == "" {
			scheme = "http"
		}
		port := pkt.HTTPPort
		if port <= 0 {
			port = 8000
		}
		serverURL := scheme + "://" + net.JoinHostPort(host, strconvItoa(port))
		id := strings.TrimSpace(pkt.ServerID)
		if id == "" {
			id = serverURL
		}
		// Prefer non-loopback IP if the same server replies on both LAN and 127.0.0.1.
		if existing, ok := byKey[id]; ok {
			if strings.Contains(existing.ServerURL, "://127.0.0.1:") && host != "127.0.0.1" {
				existing.ServerURL = serverURL
				byKey[id] = existing
			}
			continue
		}
		name := strings.TrimSpace(pkt.ServerName)
		if name == "" {
			name = "AuroraOps"
		}
		byKey[id] = ServerCandidate{
			ID:                     id,
			Name:                   name,
			ServerURL:              serverURL,
			AccessPasswordRequired: pkt.AccessPasswordRequired,
			Version:                pkt.Version,
		}
	}

	out := make([]ServerCandidate, 0, len(byKey))
	for _, c := range byKey {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].ServerURL < out[j].ServerURL
	})
	return out, nil
}

func strconvItoa(n int) string {
	if n == 0 {
		return "0"
	}
	var digits [16]byte
	i := len(digits)
	for n > 0 {
		i--
		digits[i] = byte('0' + n%10)
		n /= 10
	}
	return string(digits[i:])
}

// ServeClientResponder listens on UDP DefaultClientPort so AuroraOps servers on
// the LAN can scan this terminal and optionally trigger one-click adoption when unenrolled.
func ServeClientResponder(
	ctx context.Context,
	clientPort int,
	getInfo func() ClientInfo,
	onAdopt func(ctx context.Context, req AdoptRequest) (uint64, error),
) error {
	if clientPort <= 0 {
		clientPort = DefaultClientPort
	}
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: clientPort})
	if err != nil {
		return err
	}
	go func() {
		<-ctx.Done()
		_ = conn.Close()
	}()

	buf := make([]byte, 8192)
	for {
		n, raddr, err := conn.ReadFromUDP(buf)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			continue
		}
		var req WirePacket
		if err := json.Unmarshal(buf[:n], &req); err != nil || req.Magic != ProtocolMagic {
			continue
		}
		switch req.Kind {
		case "discover_client":
			info := getInfo()
			hostname, _ := os.Hostname()
			ips, macs := localIPsAndMACs()
			reply := WirePacket{
				Magic:         ProtocolMagic,
				Kind:          "client_announce",
				Nonce:         req.Nonce,
				DeviceUUID:    info.DeviceUUID,
				DeviceName:    info.DeviceName,
				Hostname:      hostname,
				OSName:        runtime.GOOS,
				Arch:          runtime.GOARCH,
				LocalIPs:      ips,
				MACAddresses:  macs,
				Enrolled:      info.Enrolled,
				ServerURL:     info.ServerURL,
				ClientVersion: info.ClientVersion,
			}
			if raw, err := json.Marshal(reply); err == nil {
				_, _ = conn.WriteToUDP(raw, raddr)
			}
		case "adopt_invite":
			if onAdopt == nil {
				continue
			}
			go func(pkt WirePacket, dst *net.UDPAddr) {
				adoptCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				defer cancel()
				devID, err := onAdopt(adoptCtx, AdoptRequest{
					ServerURL:       pkt.ServerURL,
					EnrollmentToken: pkt.EnrollmentToken,
					DeviceName:      pkt.DeviceName,
				})
				ack := WirePacket{
					Magic:    ProtocolMagic,
					Kind:     "adopt_ack",
					Nonce:    pkt.Nonce,
					OK:       err == nil,
					DeviceID: devID,
				}
				if err != nil {
					ack.Error = err.Error()
				}
				if raw, err := json.Marshal(ack); err == nil {
					_, _ = conn.WriteToUDP(raw, dst)
				}
			}(req, raddr)
		}
	}
}
