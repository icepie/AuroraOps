package ops

import (
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"strings"
)

// ParseWakeMAC accepts colon, hyphen, dot, or bare 12-hex MAC formats.
func ParseWakeMAC(raw string) (net.HardwareAddr, error) {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return nil, errors.New("设备未配置 MAC 地址")
	}
	cleaned = strings.NewReplacer(":", "", "-", "", ".", "", " ", "").Replace(cleaned)
	if len(cleaned) != 12 {
		return nil, fmt.Errorf("无效的 MAC 地址: %s", raw)
	}
	b, err := hex.DecodeString(cleaned)
	if err != nil || len(b) != 6 {
		return nil, fmt.Errorf("无效的 MAC 地址: %s", raw)
	}
	return net.HardwareAddr(b), nil
}

// BuildMagicPacket constructs a standard 102-byte Wake-on-LAN magic packet.
func BuildMagicPacket(mac net.HardwareAddr) ([]byte, error) {
	if len(mac) != 6 {
		return nil, errors.New("MAC 地址长度必须为 6 字节")
	}
	pkt := make([]byte, 102)
	for i := 0; i < 6; i++ {
		pkt[i] = 0xFF
	}
	for i := 0; i < 16; i++ {
		copy(pkt[6+i*6:], mac)
	}
	return pkt, nil
}

// SendWakeOnLAN broadcasts the WoL magic packet on UDP port 9 (and optional subnet broadcast).
func SendWakeOnLAN(rawMAC, deviceIP string) ([]string, error) {
	mac, err := ParseWakeMAC(rawMAC)
	if err != nil {
		return nil, err
	}
	pkt, err := BuildMagicPacket(mac)
	if err != nil {
		return nil, err
	}

	targets := []string{"255.255.255.255:9"}
	if ip := net.ParseIP(strings.TrimSpace(deviceIP)).To4(); ip != nil {
		targets = append(targets, fmt.Sprintf("%d.%d.%d.255:9", ip[0], ip[1], ip[2]))
	}

	sent := make([]string, 0, len(targets))
	var lastErr error
	for _, addr := range targets {
		conn, dialErr := net.Dial("udp", addr)
		if dialErr != nil {
			lastErr = dialErr
			continue
		}
		_, writeErr := conn.Write(pkt)
		_ = conn.Close()
		if writeErr != nil {
			lastErr = writeErr
			continue
		}
		sent = append(sent, addr)
	}
	if len(sent) == 0 && lastErr != nil {
		return nil, lastErr
	}
	return sent, nil
}
