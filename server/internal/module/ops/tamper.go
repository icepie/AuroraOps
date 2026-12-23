package ops

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/url"
	"strconv"
	"strings"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// OpsTamperPolicy stores the global anti-uninstall / tamper protection policy (singleton id=1).
type OpsTamperPolicy struct {
	ID                uint64    `gorm:"column:id;primaryKey" json:"id"`
	Enabled           bool      `gorm:"column:enabled;not null;default:false" json:"enabled"`
	TOTPMode          string    `gorm:"column:totp_mode;size:32;not null;default:org" json:"totpMode"` // "org" | "per_device"
	OrgSecretB32      string    `gorm:"column:org_secret_b32;size:128;not null" json:"-"`
	EmergencyCodeHash string    `gorm:"column:emergency_code_hash;size:255" json:"-"`
	ImmutableFiles    bool      `gorm:"column:immutable_files;not null;default:true" json:"immutableFiles"`
	WindowSteps       int       `gorm:"column:window_steps;not null;default:1" json:"windowSteps"`
	UpdatedBy         string    `gorm:"column:updated_by;size:64" json:"updatedBy"`
	UpdatedAt         time.Time `gorm:"column:updated_at;autoUpdateTime" json:"updatedAt"`
}

func (OpsTamperPolicy) TableName() string { return "hg_ops_tamper_policy" }

type uninstallPrepareEntry struct {
	Token      string
	DeviceID   uint64
	DeviceName string
	Hostname   string
	UserID     int64
	ExpiresAt  time.Time
}

// ---------- RFC 6238 TOTP Engine (Zero External Dependencies) ----------

var totpBase32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// GenerateTOTPSecretBase32 generates a 160-bit cryptographically random Base32 TOTP secret.
func GenerateTOTPSecretBase32() string {
	var raw [20]byte
	_, _ = rand.Read(raw[:])
	return totpBase32.EncodeToString(raw[:])
}

// DeriveDeviceTOTPSecret deterministically derives a per-device 160-bit Base32 TOTP secret.
func DeriveDeviceTOTPSecret(orgSecretB32, deviceUUID string) string {
	key, err := totpBase32.DecodeString(strings.ToUpper(strings.TrimSpace(orgSecretB32)))
	if err != nil || len(key) == 0 {
		key = []byte(orgSecretB32)
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("auroraops-totp:" + strings.TrimSpace(deviceUUID)))
	sum := mac.Sum(nil)
	return totpBase32.EncodeToString(sum[:20])
}

// ComputeTOTP computes a 6-digit RFC 6238 TOTP code (SHA1, 30s period) and seconds remaining.
func ComputeTOTP(secretB32 string, at time.Time) (string, int, error) {
	cleaned := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secretB32), " ", ""))
	key, err := totpBase32.DecodeString(cleaned)
	if err != nil || len(key) == 0 {
		return "", 0, fmt.Errorf("invalid base32 TOTP secret")
	}
	const step = int64(30)
	unix := at.Unix()
	counter := uint64(unix / step)
	rem := int(step - (unix % step))
	return hotpSHA1(key, counter), rem, nil
}

func hotpSHA1(key []byte, counter uint64) string {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], counter)
	mac := hmac.New(sha1.New, key)
	mac.Write(buf[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	bin := (uint32(sum[offset]&0x7f) << 24) |
		(uint32(sum[offset+1]) << 16) |
		(uint32(sum[offset+2]) << 8) |
		uint32(sum[offset+3])
	return fmt.Sprintf("%06d", bin%1_000_000)
}

// VerifyTOTP checks a 6-digit code against ±windowSteps 30-second intervals in constant time.
func VerifyTOTP(secretB32, code string, at time.Time, windowSteps int) bool {
	code = strings.TrimSpace(code)
	if len(code) != 6 {
		return false
	}
	cleaned := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secretB32), " ", ""))
	key, err := totpBase32.DecodeString(cleaned)
	if err != nil || len(key) == 0 {
		return false
	}
	if windowSteps < 0 {
		windowSteps = 0
	}
	if windowSteps > 3 {
		windowSteps = 3
	}
	baseCounter := at.Unix() / 30
	for delta := -windowSteps; delta <= windowSteps; delta++ {
		c := baseCounter + int64(delta)
		if c < 0 {
			continue
		}
		expected := hotpSHA1(key, uint64(c))
		if hmac.Equal([]byte(expected), []byte(code)) {
			return true
		}
	}
	return false
}

// BuildOTPAuthURI formats a standard otpauth://totp URI compatible with Google/Microsoft Authenticator.
func BuildOTPAuthURI(account, secretB32 string) string {
	acct := strings.TrimSpace(account)
	if acct == "" {
		acct = "Organization"
	}
	label := url.PathEscape("AuroraOps:" + acct)
	return fmt.Sprintf("otpauth://totp/%s?secret=%s&issuer=AuroraOps&algorithm=SHA1&digits=6&period=30",
		label, url.QueryEscape(strings.ToUpper(strings.TrimSpace(secretB32))))
}

func generateEmergencyRecoveryCode() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	h := strings.ToUpper(hex.EncodeToString(b[:]))
	return fmt.Sprintf("AOPS-%s-%s-%s-%s", h[0:4], h[4:8], h[8:12], h[12:16])
}

// ---------- Policy Loading & Sync ----------

func (h *Handler) ensureTamperPolicy(ctx context.Context) (OpsTamperPolicy, error) {
	if h.db == nil {
		return OpsTamperPolicy{ID: 1, TOTPMode: "org", OrgSecretB32: GenerateTOTPSecretBase32(), ImmutableFiles: true, WindowSteps: 1}, nil
	}
	_ = h.db.AutoMigrate(&OpsTamperPolicy{})
	var pol OpsTamperPolicy
	if err := h.db.WithContext(ctx).Where("id = ?", 1).First(&pol).Error; err == nil {
		if strings.TrimSpace(pol.OrgSecretB32) == "" {
			pol.OrgSecretB32 = GenerateTOTPSecretBase32()
			_ = h.db.WithContext(ctx).Save(&pol).Error
		}
		if pol.TOTPMode != "per_device" {
			pol.TOTPMode = "org"
		}
		if pol.WindowSteps <= 0 {
			pol.WindowSteps = 1
		}
		return pol, nil
	}
	pol = OpsTamperPolicy{
		ID:             1,
		Enabled:        false,
		TOTPMode:       "org",
		OrgSecretB32:   GenerateTOTPSecretBase32(),
		ImmutableFiles: true,
		WindowSteps:    1,
	}
	if err := h.db.WithContext(ctx).Create(&pol).Error; err != nil {
		return pol, err
	}
	return pol, nil
}

func (h *Handler) effectiveSecretForDevice(pol OpsTamperPolicy, deviceID uint64) string {
	if pol.TOTPMode == "per_device" && deviceID > 0 {
		return DeriveDeviceTOTPSecret(pol.OrgSecretB32, fmt.Sprintf("device-%d", deviceID))
	}
	return pol.OrgSecretB32
}

func (h *Handler) pushTamperPolicyToDevice(ctx context.Context, dev OpsDevice, pol OpsTamperPolicy) {
	if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
		return
	}
	secret := h.effectiveSecretForDevice(pol, dev.ID)
	payload, _ := json.Marshal(map[string]any{
		"enabled":           pol.Enabled,
		"totpMode":          pol.TOTPMode,
		"totpSecretB32":     secret,
		"emergencyCodeHash": pol.EmergencyCodeHash,
		"immutableFiles":    pol.ImmutableFiles,
		"windowSteps":       pol.WindowSteps,
		"updatedAt":         pol.UpdatedAt.Unix(),
	})
	if err := h.tunnel.SendFrame(dev.ID, agentproto.Frame{
		Type:    agentproto.FrameTamperPolicy,
		Payload: payload,
	}); err != nil {
		slog.Debug("push tamper policy skipped", "deviceId", dev.ID, "err", err)
	}
}

// OnDeviceOnlineTamper syncs the current tamper protection policy to an online device.
func (h *Handler) OnDeviceOnlineTamper(ctx context.Context, deviceID uint64) {
	if h == nil || h.db == nil || h.tunnel == nil || deviceID == 0 {
		return
	}
	pol, err := h.ensureTamperPolicy(ctx)
	if err != nil {
		return
	}
	var dev OpsDevice
	if err := h.db.WithContext(ctx).First(&dev, deviceID).Error; err != nil {
		return
	}
	h.pushTamperPolicyToDevice(ctx, dev, pol)
}

func (h *Handler) pushTamperPolicyToAllOnline(ctx context.Context, pol OpsTamperPolicy) int {
	if h.db == nil || h.tunnel == nil {
		return 0
	}
	var devices []OpsDevice
	if err := h.db.WithContext(ctx).Find(&devices).Error; err != nil {
		return 0
	}
	pushed := 0
	for _, dev := range devices {
		if h.tunnel.HasAgentChannel(dev.ID) {
			h.pushTamperPolicyToDevice(ctx, dev, pol)
			pushed++
		}
	}
	return pushed
}

// ---------- HTTP Handlers ----------

// GetTamperPolicy returns the global tamper protection policy, live org TOTP code, and otpauth URI.
func (h *Handler) GetTamperPolicy(c *gin.Context) {
	pol, err := h.ensureTamperPolicy(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	code, rem, _ := ComputeTOTP(pol.OrgSecretB32, time.Now())
	response.OK(c, gin.H{
		"enabled":          pol.Enabled,
		"totpMode":         pol.TOTPMode,
		"immutableFiles":   pol.ImmutableFiles,
		"windowSteps":      pol.WindowSteps,
		"hasEmergencyCode": strings.TrimSpace(pol.EmergencyCodeHash) != "",
		"orgTotpCode":      code,
		"remainingSec":     rem,
		"otpauthUri":       BuildOTPAuthURI("Organization", pol.OrgSecretB32),
		"secretB32":        pol.OrgSecretB32,
		"updatedBy":        pol.UpdatedBy,
		"updatedAt":        pol.UpdatedAt,
	})
}

// SaveTamperPolicy updates the global anti-uninstall policy and syncs to online agents.
func (h *Handler) SaveTamperPolicy(c *gin.Context) {
	var req struct {
		Enabled               *bool  `json:"enabled"`
		TOTPMode              string `json:"totpMode"`
		ImmutableFiles        *bool  `json:"immutableFiles"`
		WindowSteps           *int   `json:"windowSteps"`
		RotateSecret          bool   `json:"rotateSecret"`
		GenerateEmergencyCode bool   `json:"generateEmergencyCode"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数格式错误")
		return
	}
	pol, err := h.ensureTamperPolicy(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if req.Enabled != nil {
		pol.Enabled = *req.Enabled
	}
	if mode := strings.TrimSpace(req.TOTPMode); mode == "org" || mode == "per_device" {
		pol.TOTPMode = mode
	}
	if req.ImmutableFiles != nil {
		pol.ImmutableFiles = *req.ImmutableFiles
	}
	if req.WindowSteps != nil && *req.WindowSteps >= 0 && *req.WindowSteps <= 3 {
		pol.WindowSteps = *req.WindowSteps
	}
	if req.RotateSecret {
		pol.OrgSecretB32 = GenerateTOTPSecretBase32()
	}
	newEmergencyPlain := ""
	if req.GenerateEmergencyCode {
		newEmergencyPlain = generateEmergencyRecoveryCode()
		hashed, hashErr := password.Hash(newEmergencyPlain)
		if hashErr != nil {
			response.Fail(c, response.CodeInternal, "生成应急恢复码失败")
			return
		}
		pol.EmergencyCodeHash = hashed
	}
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		pol.UpdatedBy = claims.Username
	}
	if err := h.db.WithContext(c.Request.Context()).Save(&pol).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	synced := h.pushTamperPolicyToAllOnline(c.Request.Context(), pol)
	code, rem, _ := ComputeTOTP(pol.OrgSecretB32, time.Now())
	response.OK(c, gin.H{
		"enabled":               pol.Enabled,
		"totpMode":              pol.TOTPMode,
		"immutableFiles":        pol.ImmutableFiles,
		"windowSteps":           pol.WindowSteps,
		"hasEmergencyCode":      strings.TrimSpace(pol.EmergencyCodeHash) != "",
		"emergencyCodePlain":    newEmergencyPlain,
		"orgTotpCode":           code,
		"remainingSec":          rem,
		"otpauthUri":            BuildOTPAuthURI("Organization", pol.OrgSecretB32),
		"secretB32":             pol.OrgSecretB32,
		"syncedOnlineDevices":   synced,
		"updatedBy":             pol.UpdatedBy,
		"updatedAt":             pol.UpdatedAt,
	})
}

func (h *Handler) loadAccessibleDeviceForTamper(c *gin.Context) (OpsDevice, bool) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备 ID")
		return OpsDevice{}, false
	}
	var dev OpsDevice
	if err := h.db.WithContext(c.Request.Context()).First(&dev, id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "设备不存在")
		return OpsDevice{}, false
	}
	allowedDepts, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return OpsDevice{}, false
	}
	if scoped {
		allowed := false
		for _, d := range allowedDepts {
			if d == dev.DepartmentID {
				allowed = true
				break
			}
		}
		if !allowed {
			response.Fail(c, response.CodeForbidden, "无权操作该设备")
			return OpsDevice{}, false
		}
	}
	return dev, true
}

// GetDeviceTamperTOTP returns the current 6-digit 2FA code, remaining seconds, and otpauth URI for a device.
func (h *Handler) GetDeviceTamperTOTP(c *gin.Context) {
	dev, ok := h.loadAccessibleDeviceForTamper(c)
	if !ok {
		return
	}
	pol, err := h.ensureTamperPolicy(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	secret := h.effectiveSecretForDevice(pol, dev.ID)
	code, rem, err := ComputeTOTP(secret, time.Now())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	acct := dev.Name
	if pol.TOTPMode == "org" {
		acct = "Organization"
	}
	response.OK(c, gin.H{
		"deviceId":     dev.ID,
		"deviceName":   dev.Name,
		"enabled":      pol.Enabled,
		"totpMode":     pol.TOTPMode,
		"code":         code,
		"remainingSec": rem,
		"otpauthUri":   BuildOTPAuthURI(acct, secret),
	})
}

// UnlockDeviceTamper issues a 10-minute temporary tamper unlock lease to an online device.
func (h *Handler) UnlockDeviceTamper(c *gin.Context) {
	dev, ok := h.loadAccessibleDeviceForTamper(c)
	if !ok {
		return
	}
	if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
		response.Fail(c, response.CodeBadRequest, "设备当前离线，请直接使用手机 2FA 动态码在终端本机解锁")
		return
	}
	var req struct {
		DurationMin int    `json:"durationMin"`
		Reason      string `json:"reason"`
	}
	_ = c.ShouldBindJSON(&req)
	durMin := req.DurationMin
	if durMin <= 0 || durMin > 60 {
		durMin = 10
	}
	var nonceBuf [12]byte
	_, _ = rand.Read(nonceBuf[:])
	expiresAt := time.Now().Add(time.Duration(durMin) * time.Minute)
	payload, _ := json.Marshal(map[string]any{
		"action":    "unlock",
		"nonce":     hex.EncodeToString(nonceBuf[:]),
		"expiresAt": expiresAt.Unix(),
		"reason":    strings.TrimSpace(req.Reason),
	})
	if err := h.tunnel.SendFrame(dev.ID, agentproto.Frame{
		Type:    agentproto.FrameTamperLease,
		Payload: payload,
	}); err != nil {
		response.Fail(c, response.CodeInternal, "下发临时解锁租约失败: "+err.Error())
		return
	}
	response.OK(c, gin.H{
		"deviceId":   dev.ID,
		"deviceName": dev.Name,
		"expiresAt":  expiresAt,
		"durationMin": durMin,
	})
}

// UninstallPrepare (Step 1 of 2) issues a 60-second single-use confirmToken for remote client uninstall.
func (h *Handler) UninstallPrepare(c *gin.Context) {
	dev, ok := h.loadAccessibleDeviceForTamper(c)
	if !ok {
		return
	}
	online := h.tunnel != nil && h.tunnel.HasAgentChannel(dev.ID)
	if !online {
		response.Fail(c, response.CodeBadRequest, "目标设备当前离线，无法远端卸载；请使用 2FA 动态码在终端本机卸载")
		return
	}
	var tokBuf [16]byte
	_, _ = rand.Read(tokBuf[:])
	tok := "uninst_" + hex.EncodeToString(tokBuf[:])
	var userID int64
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		userID = claims.UserID
	}
	now := time.Now()
	exp := now.Add(60 * time.Second)

	h.tamperMu.Lock()
	if h.uninstallTokens == nil {
		h.uninstallTokens = make(map[string]uninstallPrepareEntry)
	}
	// Prune expired entries
	for k, v := range h.uninstallTokens {
		if now.After(v.ExpiresAt) {
			delete(h.uninstallTokens, k)
		}
	}
	h.uninstallTokens[tok] = uninstallPrepareEntry{
		Token:      tok,
		DeviceID:   dev.ID,
		DeviceName: dev.Name,
		Hostname:   dev.Hostname,
		UserID:     userID,
		ExpiresAt:  exp,
	}
	h.tamperMu.Unlock()

	response.OK(c, gin.H{
		"confirmToken": tok,
		"expiresAt":    exp,
		"deviceId":     dev.ID,
		"deviceName":   dev.Name,
		"hostname":     dev.Hostname,
		"ip":           dev.IP,
		"osName":       dev.OsName,
		"online":       true,
	})
}

// UninstallConfirm (Step 2 of 2) consumes confirmToken, verifies device target & 2FA code, and sends FrameClientUninstall.
func (h *Handler) UninstallConfirm(c *gin.Context) {
	dev, ok := h.loadAccessibleDeviceForTamper(c)
	if !ok {
		return
	}
	var req struct {
		ConfirmToken     string `json:"confirmToken"`
		ConfirmTarget    string `json:"confirmTarget"`
		TOTPCode         string `json:"totpCode"`
		PurgeData        bool   `json:"purgeData"`
		UnregisterDevice bool   `json:"unregisterDevice"`
		Reason           string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数格式错误")
		return
	}
	tok := strings.TrimSpace(req.ConfirmToken)
	var userID int64
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		userID = claims.UserID
	}

	h.tamperMu.Lock()
	entry, exists := h.uninstallTokens[tok]
	if exists {
		delete(h.uninstallTokens, tok)
	}
	h.tamperMu.Unlock()

	if !exists || time.Now().After(entry.ExpiresAt) || entry.DeviceID != dev.ID || entry.UserID != userID {
		response.Fail(c, response.CodeBadRequest, "二次确认令牌无效或已过期，请重新发起卸载确认")
		return
	}

	target := strings.TrimSpace(req.ConfirmTarget)
	if target == "" || (target != strings.TrimSpace(dev.Name) && target != strings.TrimSpace(dev.Hostname)) {
		response.Fail(c, response.CodeBadRequest, "输入的确认设备名称不匹配")
		return
	}

	pol, err := h.ensureTamperPolicy(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	secret := h.effectiveSecretForDevice(pol, dev.ID)
	codeInput := strings.TrimSpace(req.TOTPCode)
	validCode := VerifyTOTP(secret, codeInput, time.Now(), pol.WindowSteps)
	if !validCode && pol.TOTPMode == "per_device" {
		// Also accept org-level TOTP code for operator convenience
		validCode = VerifyTOTP(pol.OrgSecretB32, codeInput, time.Now(), pol.WindowSteps)
	}
	if !validCode && strings.TrimSpace(pol.EmergencyCodeHash) != "" {
		validCode = password.Verify(codeInput, "", pol.EmergencyCodeHash) == nil
	}
	if !validCode {
		response.Fail(c, response.CodeForbidden, "6 位 2FA 动态码或应急恢复码校验失败")
		return
	}

	if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
		response.Fail(c, response.CodeBadRequest, "目标设备已离线，无法下发远端卸载指令")
		return
	}

	var nonceBuf [12]byte
	_, _ = rand.Read(nonceBuf[:])
	leaseExp := time.Now().Add(5 * time.Minute).Unix()
	payload, _ := json.Marshal(map[string]any{
		"uninstallLease": map[string]any{
			"action":    "uninstall",
			"nonce":     hex.EncodeToString(nonceBuf[:]),
			"expiresAt": leaseExp,
		},
		"purgeData": req.PurgeData,
		"reason":    strings.TrimSpace(req.Reason),
	})
	rpcCtx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	resp, rpcErr := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{
		Type:    agentproto.FrameClientUninstall,
		Payload: payload,
	})
	cancel()
	if rpcErr != nil {
		response.Fail(c, response.CodeInternal, "远端卸载指令下发失败: "+rpcErr.Error())
		return
	}
	if strings.TrimSpace(resp.Error) != "" {
		response.Fail(c, response.CodeBadRequest, "客户端拒绝卸载: "+strings.TrimSpace(resp.Error))
		return
	}
	var out struct {
		Accepted bool   `json:"accepted"`
		Status   string `json:"status"`
		Error    string `json:"error"`
	}
	_ = json.Unmarshal(resp.Payload, &out)
	if out.Error != "" {
		response.Fail(c, response.CodeBadRequest, out.Error)
		return
	}

	if req.UnregisterDevice {
		_ = h.db.WithContext(c.Request.Context()).Delete(&OpsDevice{}, dev.ID).Error
	}

	response.OK(c, gin.H{
		"deviceId":         dev.ID,
		"deviceName":       dev.Name,
		"accepted":         true,
		"status":           "scheduled",
		"purgeData":        req.PurgeData,
		"unregistered":     req.UnregisterDevice,
		"message":          "已下发远端自卸载指令，客户端将在 2 秒后自动解除保护并卸载",
	})
}
