package discovery

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"time"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// NetworkConfigPayload matches client-rs `network::NetworkApplyRequest`.
type NetworkConfigPayload struct {
	Iface          string   `json:"iface"`
	ConnectionName string   `json:"connectionName,omitempty"`
	Mode           string   `json:"mode"` // "dhcp" | "static"
	IP             string   `json:"ip,omitempty"`
	Prefix         uint8    `json:"prefix,omitempty"`
	Gateway        string   `json:"gateway,omitempty"`
	DNS            []string `json:"dns,omitempty"`
	RollbackSec    uint64   `json:"rollbackSec"`
}

// CanonicalNetworkPayload builds the exact pipe-delimited string signed by both Go server and Rust client.
func CanonicalNetworkPayload(nonce string, timestamp int64, deviceUUID, targetMAC string, cfg NetworkConfigPayload) string {
	cleanedDNS := make([]string, 0, len(cfg.DNS))
	for _, d := range cfg.DNS {
		if t := strings.TrimSpace(d); t != "" {
			cleanedDNS = append(cleanedDNS, t)
		}
	}
	return fmt.Sprintf(
		"%s|%d|%s|%s|%s|%s|%s|%d|%s|%s|%d",
		strings.TrimSpace(nonce),
		timestamp,
		strings.TrimSpace(deviceUUID),
		normalizeMAC(targetMAC),
		strings.TrimSpace(cfg.Iface),
		strings.ToLower(strings.TrimSpace(cfg.Mode)),
		strings.TrimSpace(cfg.IP),
		cfg.Prefix,
		strings.TrimSpace(cfg.Gateway),
		strings.Join(cleanedDNS, ","),
		cfg.RollbackSec,
	)
}

// SignNetworkConfigHMAC computes lowercase hex HMAC-SHA256 using the device's per-device credentialHash.
func SignNetworkConfigHMAC(credentialHash, nonce string, timestamp int64, deviceUUID, targetMAC string, cfg NetworkConfigPayload) string {
	mac := hmac.New(sha256.New, []byte(credentialHash))
	mac.Write([]byte(CanonicalNetworkPayload(nonce, timestamp, deviceUUID, targetMAC, cfg)))
	return hex.EncodeToString(mac.Sum(nil))
}

func randomHexNonce() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// UDPNetworkResult describes the outcome of sending a signed LAN UDP network rescue packet.
type UDPNetworkResult struct {
	SentTargets []string `json:"sentTargets"`
	Acked       bool     `json:"acked"`
	AckFrom     string   `json:"ackFrom,omitempty"`
	OK          bool     `json:"ok"`
	Message     string   `json:"message"`
}

// SendNetworkConfigUDP sends an HMAC-SHA256 signed net_config packet to a LAN device (broadcast + optional unicast)
// and waits briefly for a matching net_config_ack response.
func (s *Service) SendNetworkConfigUDP(
	ctx context.Context,
	deviceUUID string,
	targetMAC string,
	credentialHash string,
	targetIP string,
	clientPort int,
	cfg NetworkConfigPayload,
	waitTimeout time.Duration,
) (*UDPNetworkResult, error) {
	if strings.TrimSpace(credentialHash) == "" {
		return nil, fmt.Errorf("设备缺少入网凭据哈希，无法签名 UDP 改配报文")
	}
	if clientPort <= 0 {
		clientPort = s.cfg.ClientPort
		if clientPort <= 0 {
			clientPort = DefaultClientPort
		}
	}
	if waitTimeout <= 0 {
		waitTimeout = 2500 * time.Millisecond
	}

	nonce := randomHexNonce()
	ts := time.Now().Unix()
	sig := SignNetworkConfigHMAC(credentialHash, nonce, ts, deviceUUID, targetMAC, cfg)

	pkt := wirePacket{
		Magic:      ProtocolMagic,
		Kind:       "net_config",
		Nonce:      nonce,
		DeviceUUID: strings.TrimSpace(deviceUUID),
		TargetMAC:  normalizeMAC(targetMAC),
		Timestamp:  ts,
		HMAC:       sig,
		NetConfig:  &cfg,
	}
	raw, err := json.Marshal(pkt)
	if err != nil {
		return nil, err
	}

	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
	if err != nil {
		return nil, fmt.Errorf("创建 UDP 套接字失败: %w", err)
	}
	defer conn.Close()

	addrs, _ := BroadcastTargets(clientPort)
	if ip := net.ParseIP(strings.TrimSpace(targetIP)); ip != nil && ip.To4() != nil {
		addrs = append([]*net.UDPAddr{{IP: ip.To4(), Port: clientPort}}, addrs...)
	}

	sent := make([]string, 0, len(addrs))
	for _, dst := range addrs {
		if _, err := conn.WriteToUDP(raw, dst); err == nil {
			sent = append(sent, dst.String())
		}
	}

	res := &UDPNetworkResult{
		SentTargets: sent,
		Message:     "已向局域网广播签名 UDP 配置包，等待客户端确认或重新上线",
	}

	deadline := time.Now().Add(waitTimeout)
	if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}
	_ = conn.SetReadDeadline(deadline)

	buf := make([]byte, 4096)
	for {
		n, raddr, err := conn.ReadFromUDP(buf)
		if err != nil {
			break
		}
		var ack wirePacket
		if err := json.Unmarshal(buf[:n], &ack); err != nil {
			continue
		}
		if ack.Magic != ProtocolMagic || ack.Kind != "net_config_ack" || ack.Nonce != nonce {
			continue
		}
		res.Acked = true
		res.AckFrom = raddr.IP.String()
		res.OK = ack.OK
		if ack.Message != "" {
			res.Message = ack.Message
		} else if ack.Error != "" {
			res.Message = ack.Error
		} else if ack.OK {
			res.Message = "客户端已接收并应用 UDP 网络配置"
		}
		break
	}
	return res, nil
}

type udpApplyNetworkHTTPRequest struct {
	DeviceID       uint64   `json:"deviceId" binding:"required"`
	Iface          string   `json:"iface" binding:"required"`
	ConnectionName string   `json:"connectionName"`
	Mode           string   `json:"mode" binding:"required"`
	IP             string   `json:"ip"`
	Prefix         uint8    `json:"prefix"`
	Gateway        string   `json:"gateway"`
	DNS            []string `json:"dns"`
	RollbackSec    uint64   `json:"rollbackSec"`
}

// UDPApplyNetwork sends a signed LAN UDP network-rescue packet to a managed device.
func (h *Handler) UDPApplyNetwork(c *gin.Context) {
	var req udpApplyNetworkHTTPRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	if h.svc == nil || h.svc.db == nil {
		response.Fail(c, response.CodeInternal, "UDP 发现服务未启用")
		return
	}
	var dev ops.OpsDevice
	if err := h.svc.db.WithContext(c.Request.Context()).First(&dev, req.DeviceID).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "设备不存在")
		return
	}
	var enroll enrollment.DeviceEnrollment
	if err := h.svc.db.WithContext(c.Request.Context()).Where("device_id = ?", dev.ID).First(&enroll).Error; err != nil {
		response.Fail(c, response.CodeBadRequest, "该设备尚未通过安全入网绑定，缺少 UDP 签名凭据")
		return
	}
	if req.RollbackSec > 300 {
		req.RollbackSec = 300
	}
	cfg := NetworkConfigPayload{
		Iface:          strings.TrimSpace(req.Iface),
		ConnectionName: strings.TrimSpace(req.ConnectionName),
		Mode:           strings.ToLower(strings.TrimSpace(req.Mode)),
		IP:             strings.TrimSpace(req.IP),
		Prefix:         req.Prefix,
		Gateway:        strings.TrimSpace(req.Gateway),
		DNS:            req.DNS,
		RollbackSec:    req.RollbackSec,
	}
	res, err := h.svc.SendNetworkConfigUDP(
		c.Request.Context(),
		enroll.DeviceUUID,
		dev.MacAddress,
		enroll.CredentialHash,
		dev.IP,
		0,
		cfg,
		2500*time.Millisecond,
	)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, res)
}
