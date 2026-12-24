package discovery

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	ProtocolMagic       = "auroraops-discover-v1"
	DefaultServerPort   = 18097 // Servers listen here for client "discover_server" probes
	DefaultClientPort   = 18098 // Clients listen here for server "discover_client" probes & "adopt_invite"
	DefaultScanTimeout  = 1500 * time.Millisecond
	cacheRetentionLimit = 10 * time.Minute
)

type wirePacket struct {
	Magic                  string   `json:"magic"`
	Kind                   string   `json:"kind"` // discover_server | server_announce | discover_client | client_announce | adopt_invite | adopt_ack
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
	OK                     bool                  `json:"ok,omitempty"`
	Error                  string                `json:"error,omitempty"`
	Message                string                `json:"message,omitempty"`
	DeviceID               uint64                `json:"deviceId,omitempty"`
	TargetMAC              string                `json:"targetMac,omitempty"`
	Timestamp              int64                 `json:"timestamp,omitempty"`
	HMAC                   string                `json:"hmac,omitempty"`
	NetConfig              *NetworkConfigPayload `json:"netConfig,omitempty"`
}

// DiscoveredClient represents a LAN client seen via UDP discovery.
type DiscoveredClient struct {
	DeviceUUID     string    `json:"deviceUuid"`
	DeviceName     string    `json:"deviceName"`
	Hostname       string    `json:"hostname"`
	IP             string    `json:"ip"`
	Port           int       `json:"port"`
	LocalIPs       []string  `json:"localIps"`
	MACAddresses   []string  `json:"macAddresses"`
	OSName         string    `json:"osName"`
	Arch           string    `json:"arch"`
	ClientVersion  string    `json:"clientVersion"`
	ClientEnrolled bool      `json:"clientEnrolled"`
	ClientServer   string    `json:"clientServerUrl"`
	Registered     bool      `json:"registered"`
	DeviceID       uint64    `json:"deviceId,omitempty"`
	RegisteredName string    `json:"registeredName,omitempty"`
	Online         bool      `json:"online"`
	LastSeenAt     time.Time `json:"lastSeenAt"`
}

type Config struct {
	ServerName string
	HTTPAddr   string
	TCPAddr    string
	KCPAddr    string
	ServerPort int
	ClientPort int
	Version    string
}

type Service struct {
	cfg        Config
	serverID   string
	db         *gorm.DB
	enrollSvc  *enrollment.Service
	tunnelMgr  *tunnel.Manager
	mu         sync.RWMutex
	seen       map[string]*DiscoveredClient // key: deviceUuid or ip
	listening  bool
	listenErr  string
	lastScanAt *time.Time
}

func NewService(cfg Config, db *gorm.DB, enrollSvc *enrollment.Service, tunnelMgr *tunnel.Manager) *Service {
	if cfg.ServerName == "" {
		cfg.ServerName = "AuroraOps"
	}
	if cfg.ServerPort <= 0 {
		cfg.ServerPort = DefaultServerPort
	}
	if cfg.ClientPort <= 0 {
		cfg.ClientPort = DefaultClientPort
	}
	if cfg.Version == "" {
		cfg.Version = "2.0"
	}
	idBytes := make([]byte, 8)
	_, _ = rand.Read(idBytes)
	return &Service{
		cfg:       cfg,
		serverID:  hex.EncodeToString(idBytes),
		db:        db,
		enrollSvc: enrollSvc,
		tunnelMgr: tunnelMgr,
		seen:      make(map[string]*DiscoveredClient),
	}
}

func parsePort(addr string, fallback int) int {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return fallback
	}
	if i := strings.LastIndex(addr, ":"); i >= 0 && i+1 < len(addr) {
		if p, err := strconv.Atoi(addr[i+1:]); err == nil && p > 0 {
			return p
		}
	}
	return fallback
}

// ServeResponder listens on UDP ServerPort and answers client "discover_server"
// broadcasts so clients on the LAN automatically discover this AuroraOps server.
func (s *Service) ServeResponder(ctx context.Context) error {
	addr := &net.UDPAddr{IP: net.IPv4zero, Port: s.cfg.ServerPort}
	conn, err := net.ListenUDP("udp4", addr)
	if err != nil {
		s.mu.Lock()
		s.listening = false
		s.listenErr = err.Error()
		s.mu.Unlock()
		slog.Warn("LAN UDP discovery responder unavailable", "port", s.cfg.ServerPort, "error", err)
		return err
	}
	s.mu.Lock()
	s.listening = true
	s.listenErr = ""
	s.mu.Unlock()
	slog.Info("AuroraOps LAN UDP discovery responder listening", "udpPort", s.cfg.ServerPort, "clientProbePort", s.cfg.ClientPort)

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
		var req wirePacket
		if err := json.Unmarshal(buf[:n], &req); err != nil || req.Magic != ProtocolMagic {
			continue
		}
		switch req.Kind {
		case "discover_server":
			accessReq := false
			if s.enrollSvc != nil {
				if st, err := s.enrollSvc.GetAccessPasswordStatus(ctx); err == nil && st != nil {
					accessReq = st.Enabled
				}
			}
			reply := wirePacket{
				Magic:                  ProtocolMagic,
				Kind:                   "server_announce",
				Nonce:                  req.Nonce,
				ServerID:               s.serverID,
				ServerName:             s.cfg.ServerName,
				Scheme:                 "http",
				HTTPPort:               parsePort(s.cfg.HTTPAddr, 8000),
				TCPPort:                parsePort(s.cfg.TCPAddr, 8099),
				KCPPort:                parsePort(s.cfg.KCPAddr, 8098),
				AccessPasswordRequired: accessReq,
				Version:                s.cfg.Version,
			}
			if raw, err := json.Marshal(reply); err == nil {
				_, _ = conn.WriteToUDP(raw, raddr)
			}
		case "client_announce":
			s.recordClient(req, raddr)
		}
	}
}

func (s *Service) recordClient(pkt wirePacket, raddr *net.UDPAddr) {
	ip := ""
	port := s.cfg.ClientPort
	if raddr != nil && raddr.IP != nil {
		ip = raddr.IP.String()
		if raddr.Port > 0 {
			port = raddr.Port
		}
	}
	if ip == "" && len(pkt.LocalIPs) > 0 {
		ip = pkt.LocalIPs[0]
	}
	key := strings.TrimSpace(pkt.DeviceUUID)
	if key == "" {
		key = ip
	}
	if key == "" {
		return
	}
	now := time.Now()
	entry := &DiscoveredClient{
		DeviceUUID:     strings.TrimSpace(pkt.DeviceUUID),
		DeviceName:     strings.TrimSpace(pkt.DeviceName),
		Hostname:       strings.TrimSpace(pkt.Hostname),
		IP:             ip,
		Port:           port,
		LocalIPs:       append([]string(nil), pkt.LocalIPs...),
		MACAddresses:   append([]string(nil), pkt.MACAddresses...),
		OSName:         strings.TrimSpace(pkt.OSName),
		Arch:           strings.TrimSpace(pkt.Arch),
		ClientVersion:  strings.TrimSpace(pkt.ClientVersion),
		ClientEnrolled: pkt.Enrolled,
		ClientServer:   strings.TrimSpace(pkt.ServerURL),
		LastSeenAt:     now,
	}
	if entry.DeviceName == "" {
		entry.DeviceName = entry.Hostname
	}
	s.mu.Lock()
	if len(s.seen) >= 2048 {
		for k, v := range s.seen {
			if now.Sub(v.LastSeenAt) > cacheRetentionLimit {
				delete(s.seen, k)
			}
		}
		for k := range s.seen {
			if len(s.seen) < 2048 {
				break
			}
			delete(s.seen, k)
		}
	}
	s.seen[key] = entry
	s.mu.Unlock()
}

// BroadcastTargets returns all active IPv4 subnet broadcast addresses + 255.255.255.255 + 127.0.0.1.
func BroadcastTargets(port int) ([]*net.UDPAddr, []string) {
	seenIP := map[string]bool{}
	var targets []*net.UDPAddr
	var subnets []string
	add := func(ip net.IP) {
		if ip == nil {
			return
		}
		v4 := ip.To4()
		if v4 == nil {
			return
		}
		key := v4.String()
		if seenIP[key] {
			return
		}
		seenIP[key] = true
		targets = append(targets, &net.UDPAddr{IP: v4, Port: port})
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
				subnets = append(subnets, ipNet.String())
			}
		}
	}
	add(net.IPv4bcast)
	add(net.IPv4(127, 0, 0, 1))
	sort.Strings(subnets)
	return targets, subnets
}

// ScanClients broadcasts a LAN client discovery probe and collects responses for timeout.
func (s *Service) ScanClients(ctx context.Context, timeout time.Duration) ([]DiscoveredClient, []string, error) {
	if timeout <= 0 || timeout > 5*time.Second {
		timeout = DefaultScanTimeout
	}
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
	if err != nil {
		return nil, nil, err
	}
	defer conn.Close()

	nonceBytes := make([]byte, 8)
	_, _ = rand.Read(nonceBytes)
	nonce := hex.EncodeToString(nonceBytes)

	probe := wirePacket{
		Magic:      ProtocolMagic,
		Kind:       "discover_client",
		Nonce:      nonce,
		ServerID:   s.serverID,
		ServerName: s.cfg.ServerName,
		HTTPPort:   parsePort(s.cfg.HTTPAddr, 8000),
	}
	raw, err := json.Marshal(probe)
	if err != nil {
		return nil, nil, err
	}

	targets, subnets := BroadcastTargets(s.cfg.ClientPort)
	for _, dst := range targets {
		_, _ = conn.WriteToUDP(raw, dst)
	}
	// Send a second pulse 250ms later to handle UDP packet loss on Wi-Fi / busy switches.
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

	buf := make([]byte, 8192)
	for {
		n, raddr, err := conn.ReadFromUDP(buf)
		if err != nil {
			break
		}
		var pkt wirePacket
		if err := json.Unmarshal(buf[:n], &pkt); err != nil {
			continue
		}
		if pkt.Magic != ProtocolMagic || pkt.Kind != "client_announce" {
			continue
		}
		if pkt.Nonce != "" && pkt.Nonce != nonce {
			continue
		}
		s.recordClient(pkt, raddr)
	}

	now := time.Now()
	s.mu.Lock()
	s.lastScanAt = &now
	s.mu.Unlock()

	items := s.ListDiscovered(ctx)
	return items, subnets, nil
}

// ListDiscovered merges recently seen LAN clients with database OpsDevice & Enrollment tables.
func (s *Service) ListDiscovered(ctx context.Context) []DiscoveredClient {
	now := time.Now()
	s.mu.Lock()
	rawList := make([]DiscoveredClient, 0, len(s.seen))
	for k, item := range s.seen {
		if now.Sub(item.LastSeenAt) > cacheRetentionLimit {
			delete(s.seen, k)
			continue
		}
		rawList = append(rawList, *item)
	}
	s.mu.Unlock()

	// Cross-reference with known enrollments & devices in DB.
	uuidToDevID := map[string]uint64{}
	devByID := map[uint64]ops.OpsDevice{}
	devByIP := map[string]ops.OpsDevice{}
	devByMAC := map[string]ops.OpsDevice{}

	if s.db != nil {
		var bindings []enrollment.DeviceEnrollment
		if err := s.db.WithContext(ctx).
			Select("device_uuid, device_id").
			Where("binding_state = ?", enrollment.BindingEnrolled).
			Find(&bindings).Error; err == nil {
			for _, b := range bindings {
				if b.DeviceUUID != "" && b.DeviceID > 0 {
					uuidToDevID[strings.ToLower(strings.TrimSpace(b.DeviceUUID))] = b.DeviceID
				}
			}
		} else {
			slog.Warn("discovery list enrollment query failed", "error", err)
		}
		var devs []ops.OpsDevice
		if err := s.db.WithContext(ctx).
			Select("id, name, ip, mac_address, heartbeat_at").
			Find(&devs).Error; err == nil {
			for _, d := range devs {
				devByID[d.ID] = d
				if ip := strings.TrimSpace(d.IP); ip != "" {
					devByIP[ip] = d
				}
				if mac := normalizeMAC(d.MacAddress); mac != "" {
					devByMAC[mac] = d
				}
			}
		} else {
			slog.Warn("discovery list device query failed", "error", err)
		}
	}

	for i := range rawList {
		item := &rawList[i]
		var matched *ops.OpsDevice
		if item.DeviceUUID != "" {
			if devID, ok := uuidToDevID[strings.ToLower(item.DeviceUUID)]; ok {
				if d, ok := devByID[devID]; ok {
					matched = &d
				}
			}
		}
		if matched == nil {
			for _, mac := range item.MACAddresses {
				if d, ok := devByMAC[normalizeMAC(mac)]; ok {
					matched = &d
					break
				}
			}
		}
		if matched == nil && item.IP != "" {
			if d, ok := devByIP[item.IP]; ok {
				matched = &d
			}
		}
		if matched != nil {
			item.Registered = true
			item.DeviceID = matched.ID
			item.RegisteredName = matched.Name
			if s.tunnelMgr != nil && s.tunnelMgr.IsDeviceOnline(matched.ID) {
				item.Online = true
			} else if matched.HeartbeatAt != nil && time.Since(*matched.HeartbeatAt) <= 90*time.Second {
				item.Online = true
			}
		}
	}

	sort.Slice(rawList, func(i, j int) bool {
		if rawList[i].Registered != rawList[j].Registered {
			return !rawList[i].Registered // Unregistered candidates first
		}
		return rawList[i].LastSeenAt.After(rawList[j].LastSeenAt)
	})
	return rawList
}

func normalizeMAC(m string) string {
	m = strings.ToLower(strings.TrimSpace(m))
	m = strings.ReplaceAll(m, "-", ":")
	return m
}

// AdoptClient sends a unicast adopt_invite packet with a single-use enrollment token to a discovered LAN client.
func (s *Service) AdoptClient(ctx context.Context, ip string, port int, serverURL, token, deviceName string) (uint64, error) {
	ip = strings.TrimSpace(ip)
	if net.ParseIP(ip) == nil {
		return 0, errors.New("无效的目标客户端 IP 地址")
	}
	if port <= 0 {
		port = s.cfg.ClientPort
	}
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
	if err != nil {
		return 0, err
	}
	defer conn.Close()

	nonceBytes := make([]byte, 8)
	_, _ = rand.Read(nonceBytes)
	nonce := hex.EncodeToString(nonceBytes)

	pkt := wirePacket{
		Magic:           ProtocolMagic,
		Kind:            "adopt_invite",
		Nonce:           nonce,
		ServerURL:       strings.TrimRight(strings.TrimSpace(serverURL), "/"),
		EnrollmentToken: strings.TrimSpace(token),
		DeviceName:      strings.TrimSpace(deviceName),
	}
	raw, err := json.Marshal(pkt)
	if err != nil {
		return 0, err
	}
	dst := &net.UDPAddr{IP: net.ParseIP(ip), Port: port}
	if _, err := conn.WriteToUDP(raw, dst); err != nil {
		return 0, err
	}

	_ = conn.SetReadDeadline(time.Now().Add(6 * time.Second))
	buf := make([]byte, 4096)
	for {
		n, _, err := conn.ReadFromUDP(buf)
		if err != nil {
			return 0, errors.New("等待客户端响应纳管邀请超时，请确认客户端运行正常且与服务端网络互通")
		}
		var ack wirePacket
		if err := json.Unmarshal(buf[:n], &ack); err != nil {
			continue
		}
		if ack.Magic != ProtocolMagic || ack.Kind != "adopt_ack" || ack.Nonce != nonce {
			continue
		}
		if !ack.OK {
			if ack.Error != "" {
				return 0, errors.New(ack.Error)
			}
			return 0, errors.New("客户端拒绝了纳管邀请")
		}
		return ack.DeviceID, nil
	}
}

// ---------- HTTP Handler ----------

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) statusMeta() gin.H {
	h.svc.mu.RLock()
	listening := h.svc.listening
	listenErr := h.svc.listenErr
	lastScan := h.svc.lastScanAt
	h.svc.mu.RUnlock()
	_, subnets := BroadcastTargets(h.svc.cfg.ClientPort)
	return gin.H{
		"enabled":    true,
		"listening":  listening,
		"listenErr":  listenErr,
		"serverPort": h.svc.cfg.ServerPort,
		"clientPort": h.svc.cfg.ClientPort,
		"subnets":    subnets,
		"lastScanAt": lastScan,
	}
}

// GetScan returns cached discovered LAN terminals without blocking.
func (h *Handler) GetScan(c *gin.Context) {
	items := h.svc.ListDiscovered(c.Request.Context())
	response.OK(c, gin.H{
		"list": items,
		"meta": h.statusMeta(),
	})
}

// RunScan actively broadcasts a UDP LAN probe and returns freshly discovered terminals.
func (h *Handler) RunScan(c *gin.Context) {
	items, _, err := h.svc.ScanClients(c.Request.Context(), DefaultScanTimeout)
	if err != nil {
		response.Fail(c, response.CodeInternal, "局域网扫描失败: "+err.Error())
		return
	}
	response.OK(c, gin.H{
		"list": items,
		"meta": h.statusMeta(),
	})
}

// Adopt issues a 5-minute single-use enrollment token and pushes an adopt_invite to a discovered LAN client.
func (h *Handler) Adopt(c *gin.Context) {
	if h.svc.enrollSvc == nil {
		response.Fail(c, response.CodeInternal, "设备登记服务未初始化")
		return
	}
	var req struct {
		IP         string `json:"ip" binding:"required"`
		Port       int    `json:"port"`
		DeviceName string `json:"deviceName"`
		LocationID uint64 `json:"locationId"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请提供目标客户端 IP 地址")
		return
	}
	var actorID uint64
	actorName := "admin"
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		if claims.UserID > 0 {
			actorID = uint64(claims.UserID)
		}
		if claims.Username != "" {
			actorName = claims.Username
		}
	}

	// Pick a server URL reachable from the client's IP.
	scheme := "http"
	if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	serverURL := pickReachableServerURL(req.IP, c.Request.Host, scheme, parsePort(h.svc.cfg.HTTPAddr, 8000))

	var locIDs []uint64
	if req.LocationID > 0 {
		locIDs = []uint64{req.LocationID}
	}
	issued, err := h.svc.enrollSvc.IssueToken(c.Request.Context(), enrollment.IssueTokenInput{
		Label:              fmt.Sprintf("LAN-Adopt-%s", req.IP),
		AllowedLocationIDs: locIDs,
		TTLMinutes:         5,
		ActorUserID:        actorID,
		ActorUsername:      actorName,
	})
	if err != nil {
		response.Fail(c, response.CodeInternal, "签发一次性纳管令牌失败: "+err.Error())
		return
	}

	deviceID, err := h.svc.AdoptClient(c.Request.Context(), req.IP, req.Port, serverURL, issued.Plaintext, req.DeviceName)
	if err != nil {
		_ = h.svc.enrollSvc.RevokeToken(c.Request.Context(), issued.Token.TokenID, "lan adopt failed", actorName)
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	// Refresh cached client state after adoption.
	_, _, _ = h.svc.ScanClients(c.Request.Context(), 600*time.Millisecond)
	response.OK(c, gin.H{
		"ok":        true,
		"deviceId":  deviceID,
		"serverUrl": serverURL,
		"message":   "终端已自动完成登记并接入控制台",
	})
}

func pickReachableServerURL(targetClientIP, requestHost, scheme string, httpPort int) string {
	// Prefer a local outbound interface IP that routes toward targetClientIP.
	if dialConn, err := net.DialTimeout("udp4", net.JoinHostPort(targetClientIP, "9"), 300*time.Millisecond); err == nil {
		if local, ok := dialConn.LocalAddr().(*net.UDPAddr); ok && local.IP != nil && !local.IP.IsUnspecified() {
			_ = dialConn.Close()
			return fmt.Sprintf("%s://%s:%d", scheme, local.IP.String(), httpPort)
		}
		_ = dialConn.Close()
	}
	if strings.TrimSpace(requestHost) != "" {
		return fmt.Sprintf("%s://%s", scheme, strings.TrimSpace(requestHost))
	}
	return fmt.Sprintf("%s://127.0.0.1:%d", scheme, httpPort)
}
