package ops

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const maxWallpaperBytes = 32 << 20 // 32 MiB

// FileSourceFunc opens a file from Server File Manager by relative path.
type FileSourceFunc func(ctx context.Context, path string) (io.ReadCloser, int64, string, error)

// OpsWallpaperPolicy stores the global wallpaper settings & auto-apply policy (singleton id=1).
type OpsWallpaperPolicy struct {
	ID                 uint64     `gorm:"column:id;primaryKey" json:"id"`
	ServerFilePath     string     `gorm:"column:server_file_path;size:512" json:"serverFilePath"`
	Fit                string     `gorm:"column:fit;size:32;default:fill" json:"fit"`
	WatermarkJSON      string     `gorm:"column:watermark_json;type:text" json:"watermarkJson"`
	AutoOnEnroll       bool       `gorm:"column:auto_on_enroll;not null;default:false" json:"autoOnEnroll"`
	AutoOnOnline       bool       `gorm:"column:auto_on_online;not null;default:false" json:"autoOnOnline"`
	EnforceEnabled     bool       `gorm:"column:enforce_enabled;not null;default:false" json:"enforceEnabled"`
	EnforceIntervalMin int        `gorm:"column:enforce_interval_min;not null;default:30" json:"enforceIntervalMin"`
	LastEnforceAt      *time.Time `gorm:"column:last_enforce_at" json:"lastEnforceAt,omitempty"`
	LastEnforceSummary string     `gorm:"column:last_enforce_summary;size:255" json:"lastEnforceSummary"`
	PublicBaseURL      string     `gorm:"column:public_base_url;size:255" json:"publicBaseURL"`
	Version            int64      `gorm:"column:version;not null;default:0" json:"version"`
	UpdatedBy          string     `gorm:"column:updated_by;size:64" json:"updatedBy"`
	UpdatedAt          time.Time  `gorm:"column:updated_at;autoUpdateTime" json:"updatedAt"`
}

func (OpsWallpaperPolicy) TableName() string { return "hg_ops_wallpaper_policy" }

// OpsWallpaperApplied tracks per-device auto-wallpaper delivery, current wallpaper observation, and drift status.
type OpsWallpaperApplied struct {
	ID            uint64     `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	DeviceID      uint64     `gorm:"column:device_id;uniqueIndex;not null" json:"deviceId"`
	PolicyVersion int64      `gorm:"column:policy_version;not null;default:0" json:"policyVersion"`
	Status        string     `gorm:"column:status;size:24;not null" json:"status"` // queued | succeeded | failed
	Message       string     `gorm:"column:message;size:255" json:"message"`
	AppliedSHA256 string     `gorm:"column:applied_sha256;size:64" json:"appliedSha256"`
	CurrentPath   string     `gorm:"column:current_path;size:512" json:"currentPath"`
	CurrentSHA256 string     `gorm:"column:current_sha256;size:64" json:"currentSha256"`
	DriftStatus   string     `gorm:"column:drift_status;size:24" json:"driftStatus"` // matched | drifted | unknown | pending
	CheckedAt     *time.Time `gorm:"column:checked_at" json:"checkedAt,omitempty"`
	UpdatedAt     time.Time  `gorm:"column:updated_at;autoUpdateTime" json:"updatedAt"`
}

func (OpsWallpaperApplied) TableName() string { return "hg_ops_wallpaper_applied" }

// OpsWallpaperPreset stores reusable named wallpaper + watermark presets.
type OpsWallpaperPreset struct {
	ID             uint64    `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	Name           string    `gorm:"column:name;size:128;not null" json:"name"`
	Description    string    `gorm:"column:description;size:255" json:"description"`
	ServerFilePath string    `gorm:"column:server_file_path;size:512" json:"serverFilePath"`
	Fit            string    `gorm:"column:fit;size:32;default:fill" json:"fit"`
	WatermarkJSON  string    `gorm:"column:watermark_json;type:text" json:"watermarkJson"`
	AutoOnEnroll   bool      `gorm:"column:auto_on_enroll;not null;default:false" json:"autoOnEnroll"`
	AutoOnOnline   bool      `gorm:"column:auto_on_online;not null;default:false" json:"autoOnOnline"`
	UpdatedBy      string    `gorm:"column:updated_by;size:64" json:"updatedBy"`
	CreatedAt      time.Time `gorm:"column:created_at;autoCreateTime" json:"createdAt"`
	UpdatedAt      time.Time `gorm:"column:updated_at;autoUpdateTime" json:"updatedAt"`
}

func (OpsWallpaperPreset) TableName() string { return "hg_ops_wallpaper_preset" }

func (h *Handler) WithWallpaperConfig(dir string, signSecret []byte, fileSource FileSourceFunc) *Handler {
	h.wallpaperDir = strings.TrimSpace(dir)
	if len(signSecret) > 0 {
		h.wallpaperSecret = append([]byte(nil), signSecret...)
	} else {
		h.wallpaperSecret = []byte("auroraops-wallpaper-default-secret")
	}
	h.fileSource = fileSource
	if h.db != nil {
		_ = h.db.AutoMigrate(&OpsWallpaperPolicy{}, &OpsWallpaperApplied{}, &OpsWallpaperPreset{})
	}
	return h
}

func (h *Handler) signWallpaper(name string, exp int64) string {
	mac := hmac.New(sha256.New, h.wallpaperSecret)
	mac.Write([]byte(fmt.Sprintf("%s:%d", name, exp)))
	return hex.EncodeToString(mac.Sum(nil))
}

func encodePSUTF16LE(script string) string {
	runes := utf16.Encode([]rune(script))
	out := make([]byte, len(runes)*2)
	for i, r := range runes {
		binary.LittleEndian.PutUint16(out[i*2:i*2+2], r)
	}
	return "powershell -NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass -EncodedCommand " + base64.StdEncoding.EncodeToString(out)
}

// extractCLIXMLError pulls readable <S S="Error"> lines out of a PowerShell CLIXML stderr payload.
func extractCLIXMLError(raw string) string {
	const openTag = `<S S="Error">`
	const closeTag = `</S>`
	var parts []string
	rest := raw
	for {
		idx := strings.Index(rest, openTag)
		if idx < 0 {
			break
		}
		rest = rest[idx+len(openTag):]
		end := strings.Index(rest, closeTag)
		if end < 0 {
			break
		}
		chunk := rest[:end]
		rest = rest[end+len(closeTag):]
		chunk = strings.ReplaceAll(chunk, "_x000D__x000A_", " ")
		chunk = strings.ReplaceAll(chunk, "_x000A_", " ")
		chunk = strings.ReplaceAll(chunk, "&lt;", "<")
		chunk = strings.ReplaceAll(chunk, "&gt;", ">")
		chunk = strings.ReplaceAll(chunk, "&amp;", "&")
		chunk = strings.ReplaceAll(chunk, "&quot;", `"`)
		chunk = strings.ReplaceAll(chunk, "&apos;", `'`)
		chunk = strings.TrimSpace(chunk)
		if chunk != "" {
			parts = append(parts, chunk)
		}
	}
	return strings.TrimSpace(strings.Join(parts, " "))
}

// buildWallpaperCommand generates a cross-platform wallpaper script with broad
// compatibility across Windows (including Session 0 SYSTEM service -> interactive user
// refresh via schtasks /IT) and Linux (Kylin UKUI, UOS/Deepin DDE, GNOME, MATE, XFCE, KDE).
func buildWallpaperCommand(isWin bool, downloadURL, ext, fit string) string {
	ts := time.Now().Unix()
	if isWin {
		style := "10" // fill
		tile := "0"
		switch fit {
		case "fit":
			style = "6"
		case "stretch":
			style = "2"
		case "center":
			style = "0"
		case "tile":
			style = "0"
			tile = "1"
		}
		// Keep script compact so UTF-16LE Base64 stays well under Windows cmd.exe's 8191-char limit.
		// Compatible with Windows 7 (PowerShell 2.0 / .NET 3.5+) through Windows 11, including Session 0 SYSTEM service.
		ps := fmt.Sprintf(`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;
foreach($p in 3072,768,192){try{[Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor $p}catch{}};
try{[Net.ServicePointManager]::ServerCertificateValidationCallback={$true}}catch{};
$d='C:\ProgramData\AuroraOps\wp';md $d -Force|Out-Null;del "$d\w-*" -Force -EA 0;
$r="$d\w-%d%s";$u='%s';$ok=0;
try{(New-Object Net.WebClient).DownloadFile($u,$r);$ok=1}catch{};
if(!$ok){& certutil -urlcache -split -f $u $r 2>$null|Out-Null;if(Test-Path $r){$ok=1}};
if(!$ok){throw 'Download failed'};
$f=$r;try{Add-Type -AN System.Drawing -EA Stop;$b="$d\w-%d.bmp";$i=[Drawing.Image]::FromFile($r);$i.Save($b,[Drawing.Imaging.ImageFormat]::Bmp);$i.Dispose();if(Test-Path $b){$f=$b}}catch{};
$s='HKCU:\Control Panel\Desktop';$sc="$d\a.ps1";
$sb="sp '$s' Wallpaper '$f' -EA 0;sp '$s' WallpaperStyle '%s' -EA 0;sp '$s' TileWallpaper '%s' -EA 0;rp '$s' TranscodedImageCache -EA 0;Add-Type 'using System.Runtime.InteropServices;public class W{[DllImport(""user32.dll"",CharSet=CharSet.Auto)]public static extern int SystemParametersInfo(int a,int b,string c,int d);}';[W]::SystemParametersInfo(20,0,'$f',3)|Out-Null";
sc $sc $sb -Encoding ASCII;
gci Registry::HKEY_USERS -EA 0|?{$_.PSChildName -match '^S-1-5-21-' -and $_.PSChildName -notmatch '_Classes$'}|%%{$k="Registry::$($_.Name)\Control Panel\Desktop";if(Test-Path $k){sp $k Wallpaper $f -EA 0;sp $k WallpaperStyle '%s' -EA 0;sp $k TileWallpaper '%s' -EA 0;rp $k TranscodedImageCache -EA 0}};
try{& $sc}catch{};
$au='';try{$e=gwmi Win32_Process -Filter "Name='explorer.exe'" -EA 0|select -First 1;if($e){$o=$e.GetOwner();if($o.User){$au=if($o.Domain){"$($o.Domain)\$($o.User)"}else{$o.User}}}}catch{};
if(!$au){try{$au=(gwmi Win32_ComputerSystem -EA 0).UserName}catch{}};
if($au -and [Security.Principal.WindowsIdentity]::GetCurrent().IsSystem){
  $ErrorActionPreference='Continue';$t='AoWpRef';
  & schtasks /Create /TN $t /TR ('powershell -W Hidden -NoP -EP Bypass -File "'+$sc+'"') /SC ONCE /ST 23:59 /RU $au /IT /RL LIMITED /F 2>&1|Out-Null;
  & schtasks /Run /TN $t 2>&1|Out-Null;sleep 2;& schtasks /Delete /TN $t /F 2>&1|Out-Null
};
"WALLPAPER_APPLIED:$f"`,
			ts, ext,
			strings.ReplaceAll(downloadURL, "'", "''"),
			ts,
			style, tile, style, tile)
		return encodePSUTF16LE(ps)
	}

	opt := "zoom"
	kdeFill := "2" // scaled & cropped
	switch fit {
	case "fit":
		opt = "scaled"
		kdeFill = "1"
	case "stretch":
		opt = "stretched"
		kdeFill = "0"
	case "center":
		opt = "centered"
		kdeFill = "6"
	case "tile":
		opt = "wallpaper"
		kdeFill = "3"
	}
	return fmt.Sprintf(`set -e
mkdir -p /usr/share/backgrounds
rm -f /usr/share/backgrounds/auroraops-wallpaper-* 2>/dev/null || true
dst="/usr/share/backgrounds/auroraops-wallpaper-%d%s"
(curl -fsSLk '%s' -o "$dst" || wget -qO "$dst" --no-check-certificate '%s')
chmod 644 "$dst"
apply_user() {
  u="$1"; uid="$2"
  bus=""
  disp=""
  xauth=""
  if [ -S "/run/user/${uid}/bus" ]; then
    bus="unix:path=/run/user/${uid}/bus"
  fi
  for p in $(pgrep -u "$uid" -f 'ukui-session|mate-session|dde-session|gnome-session|xfce4-session|plasmashell|ukui-panel|marco' 2>/dev/null || true); do
    [ -r "/proc/$p/environ" ] || continue
    e_bus="$(tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep '^DBUS_SESSION_BUS_ADDRESS=' | head -n1 | cut -d= -f2-)"
    e_disp="$(tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep '^DISPLAY=' | head -n1 | cut -d= -f2-)"
    e_xauth="$(tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep '^XAUTHORITY=' | head -n1 | cut -d= -f2-)"
    [ -n "$e_bus" ] && bus="$e_bus"
    [ -n "$e_disp" ] && disp="$e_disp"
    [ -n "$e_xauth" ] && xauth="$e_xauth"
    [ -n "$bus" ] && break
  done
  [ -n "$bus" ] || return 0
  [ -n "$disp" ] || disp=":0"
  run_as() {
    if [ "$(id -u)" -eq 0 ] && [ "$u" != "root" ]; then
      if command -v runuser >/dev/null 2>&1; then
        runuser -u "$u" -- env DBUS_SESSION_BUS_ADDRESS="$bus" XDG_RUNTIME_DIR="/run/user/${uid}" DISPLAY="$disp" ${xauth:+XAUTHORITY="$xauth"} sh -c "$1" 2>/dev/null || true
      else
        su -s /bin/sh "$u" -c "DBUS_SESSION_BUS_ADDRESS='${bus}' XDG_RUNTIME_DIR='/run/user/${uid}' DISPLAY='${disp}' ${xauth:+XAUTHORITY='${xauth}'} $1" 2>/dev/null || true
      fi
    else
      DBUS_SESSION_BUS_ADDRESS="$bus" XDG_RUNTIME_DIR="/run/user/${uid}" DISPLAY="$disp" ${xauth:+XAUTHORITY="$xauth"} sh -c "$1" 2>/dev/null || true
    fi
  }
  run_as "gsettings set org.mate.background picture-filename '$dst'; gsettings set org.mate.background picture-options '%s'"
  run_as "gsettings set org.ukui.desktop.background picture-filename '$dst'; gsettings set org.ukui.desktop.background picture-options '%s'"
  run_as "gsettings set org.gnome.desktop.background picture-uri 'file://$dst'; gsettings set org.gnome.desktop.background picture-uri-dark 'file://$dst'; gsettings set org.gnome.desktop.background picture-options '%s'"
  run_as "xfconf-query -c xfce4-desktop -l 2>/dev/null | grep last-image | xargs -r -I{} xfconf-query -c xfce4-desktop -p {} -s '$dst'"
  run_as "for mon in \$(xrandr --query 2>/dev/null | awk '/ connected/{print \$1}'); do dbus-send --session --dest=com.deepin.daemon.Appearance --type=method_call /com/deepin/daemon/Appearance com.deepin.daemon.Appearance.SetMonitorBackground string:\"\$mon\" string:'file://$dst' 2>/dev/null || true; dbus-send --session --dest=org.deepin.dde.Appearance1 --type=method_call /org/deepin/dde/Appearance1 org.deepin.dde.Appearance1.SetMonitorBackground string:\"\$mon\" string:'file://$dst' 2>/dev/null || true; done"
  run_as "qdbus_bin=\$(command -v qdbus-qt5 || command -v qdbus || true); [ -n \"\$qdbus_bin\" ] && \$qdbus_bin org.kde.plasmashell /PlasmaShell org.kde.PlasmaShell.evaluateScript \"var allDesktops = desktops(); for (i=0;i<allDesktops.length;i++) { d = allDesktops[i]; d.wallpaperPlugin = 'org.kde.image'; d.currentConfigGroup = Array('Wallpaper', 'org.kde.image', 'General'); d.writeConfig('Image', 'file://$dst'); d.writeConfig('FillMode', '%s'); }\""
}
if [ "$(id -u)" -eq 0 ]; then
  for d in /run/user/*; do
    uid="$(basename "$d")"
    [ "$uid" -ge 1000 ] 2>/dev/null || continue
    u="$(getent passwd "$uid" | cut -d: -f1)"
    [ -n "$u" ] && apply_user "$u" "$uid"
  done
else
  apply_user "$(id -un)" "$(id -u)"
fi
echo "WALLPAPER_APPLIED:$dst"`, ts, ext, downloadURL, downloadURL, opt, opt, opt, kdeFill)
}

func resolveWallpaperBaseURL(c *gin.Context) string {
	scheme := "http"
	if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	return scheme + "://" + c.Request.Host
}

func (h *Handler) stageWallpaperFromReader(src io.Reader, origName string) (storedName, ext string, err error) {
	if h.wallpaperDir == "" {
		return "", "", fmt.Errorf("壁纸存储目录未初始化")
	}
	if err := os.MkdirAll(h.wallpaperDir, 0750); err != nil {
		return "", "", err
	}
	ext = strings.ToLower(filepath.Ext(origName))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".bmp", ".webp":
	default:
		ext = ".jpg"
	}
	var rnd [12]byte
	_, _ = rand.Read(rnd[:])
	storedName = hex.EncodeToString(rnd[:]) + ext
	dstPath := filepath.Join(h.wallpaperDir, storedName)
	out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0640)
	if err != nil {
		return "", "", err
	}
	n, copyErr := io.Copy(out, io.LimitReader(src, maxWallpaperBytes+1))
	closeErr := out.Close()
	if copyErr != nil || closeErr != nil || n <= 0 || n > maxWallpaperBytes {
		_ = os.Remove(dstPath)
		return "", "", fmt.Errorf("壁纸文件保存失败或超过 32 MiB 限制")
	}
	return storedName, ext, nil
}

func (h *Handler) resolveDeviceWallpaperURL(deviceID uint64, fallbackBaseURL, storedName string, exp int64, sig string) string {
	base := ""
	if h.tunnel != nil {
		base = strings.TrimSpace(h.tunnel.AgentBaseURL(deviceID))
	}
	if base == "" {
		base = strings.TrimSpace(fallbackBaseURL)
	}
	return fmt.Sprintf("%s/admin/opsDevice/wallpaper/%s?exp=%d&sig=%s", strings.TrimRight(base, "/"), storedName, exp, sig)
}

func (h *Handler) applyWallpaperToDevice(ctx context.Context, dev OpsDevice, downloadURL, ext, fit string) scheduledItemResult {
	if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: "设备离线"}
	}

	// 1. Prefer native de-shell RPC (Win32 API / Linux D-Bus/gsettings directly in the client agent).
	nativePayload, _ := json.Marshal(map[string]any{
		"url": downloadURL,
		"fit": fit,
		"ext": ext,
	})
	nativeCtx, nativeCancel := context.WithTimeout(ctx, 18*time.Second)
	nativeResp, nativeErr := h.tunnel.SendRPC(nativeCtx, dev.ID, agentproto.Frame{
		Type:    agentproto.FrameSetWallpaper,
		Payload: nativePayload,
	})
	nativeCancel()
	if nativeErr == nil {
		if strings.TrimSpace(nativeResp.Error) != "" {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: strings.TrimSpace(nativeResp.Error)}
		}
		var out struct {
			OK      bool   `json:"ok"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal(nativeResp.Payload, &out)
		msg := strings.TrimSpace(out.Message)
		if msg == "" {
			msg = "壁纸已通过系统 API 下发并生效"
		}
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: true, Message: msg}
	}
	// If the client doesn't support native FrameSetWallpaper yet (timed out waiting for response),
	// fall back transparently to the legacy command path for older agents.
	if ctx.Err() != nil {
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: nativeErr.Error()}
	}

	isWin := strings.Contains(strings.ToLower(dev.OsName), "win")
	cmd := buildWallpaperCommand(isWin, downloadURL, ext, fit)
	payloadRaw, _ := json.Marshal(map[string]any{"command": cmd, "timeoutSec": 45})
	rpcCtx, cancel := context.WithTimeout(ctx, 50*time.Second)
	resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{Type: agentproto.FrameExecCommand, Payload: payloadRaw})
	cancel()
	if err != nil {
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: err.Error()}
	}
	var execOut struct {
		ExitCode int    `json:"exitCode"`
		Stdout   string `json:"stdout"`
		Stderr   string `json:"stderr"`
		Error    string `json:"error"`
	}
	_ = json.Unmarshal(resp.Payload, &execOut)
	if resp.Error != "" || execOut.Error != "" || execOut.ExitCode != 0 {
		msg := strings.TrimSpace(execOut.Stderr)
		if strings.HasPrefix(msg, "#< CLIXML") {
			if extracted := extractCLIXMLError(msg); extracted != "" {
				msg = extracted
			} else if strings.TrimSpace(execOut.Error) != "" {
				msg = strings.TrimSpace(execOut.Error)
			} else {
				msg = fmt.Sprintf("壁纸脚本执行失败（退出码 %d）", execOut.ExitCode)
			}
		}
		if msg == "" {
			msg = strings.TrimSpace(execOut.Error)
		}
		if msg == "" {
			msg = fmt.Sprintf("退出码 %d", execOut.ExitCode)
		}
		if len(msg) > 220 {
			msg = msg[:220] + "…"
		}
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: msg}
	}
	return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: true, Message: "壁纸已下发并生效"}
}

// GetWallpaperPolicy returns the global auto-wallpaper policy.
func (h *Handler) GetWallpaperPolicy(c *gin.Context) {
	var pol OpsWallpaperPolicy
	if err := h.db.WithContext(c.Request.Context()).Where("id = ?", 1).First(&pol).Error; err != nil {
		pol = OpsWallpaperPolicy{ID: 1, Fit: "fill"}
	}
	response.OK(c, pol)
}

// SaveWallpaperPolicy updates the global wallpaper settings & auto-apply policy.
func (h *Handler) SaveWallpaperPolicy(c *gin.Context) {
	var req struct {
		ServerFilePath     string `json:"serverFilePath"`
		Fit                string `json:"fit"`
		WatermarkJSON      string `json:"watermarkJson"`
		AutoOnEnroll       bool   `json:"autoOnEnroll"`
		AutoOnOnline       bool   `json:"autoOnOnline"`
		EnforceEnabled     bool   `json:"enforceEnabled"`
		EnforceIntervalMin int    `json:"enforceIntervalMin"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数格式错误")
		return
	}
	sfPath := strings.TrimSpace(req.ServerFilePath)
	if (req.AutoOnEnroll || req.AutoOnOnline || req.EnforceEnabled) && sfPath == "" {
		response.Fail(c, response.CodeBadRequest, "开启自动/定时壁纸策略前，请先选择或上传一张壁纸")
		return
	}
	fit := strings.TrimSpace(req.Fit)
	if fit == "" {
		fit = "fill"
	}
	intervalMin := req.EnforceIntervalMin
	if intervalMin < 5 {
		intervalMin = 30
	}
	if intervalMin > 1440 {
		intervalMin = 1440
	}
	var existing OpsWallpaperPolicy
	_ = h.db.WithContext(c.Request.Context()).Where("id = ?", 1).First(&existing).Error
	ver := existing.Version
	if ver == 0 || existing.ServerFilePath != sfPath || existing.Fit != fit || existing.WatermarkJSON != req.WatermarkJSON {
		ver = time.Now().UnixMilli()
	}
	updatedBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		updatedBy = claims.Username
	}
	pol := OpsWallpaperPolicy{
		ID:                 1,
		ServerFilePath:     sfPath,
		Fit:                fit,
		WatermarkJSON:      req.WatermarkJSON,
		AutoOnEnroll:       req.AutoOnEnroll,
		AutoOnOnline:       req.AutoOnOnline,
		EnforceEnabled:     req.EnforceEnabled,
		EnforceIntervalMin: intervalMin,
		LastEnforceAt:      existing.LastEnforceAt,
		LastEnforceSummary: existing.LastEnforceSummary,
		PublicBaseURL:      resolveWallpaperBaseURL(c),
		Version:            ver,
		UpdatedBy:          updatedBy,
	}
	if err := h.db.WithContext(c.Request.Context()).Save(&pol).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, pol)
}

// OnDeviceEnrolled queues (and attempts immediate push of) the auto-wallpaper policy for a newly enrolled device.
func (h *Handler) OnDeviceEnrolled(ctx context.Context, deviceID uint64) {
	if h == nil || h.db == nil || deviceID == 0 {
		return
	}
	var pol OpsWallpaperPolicy
	if err := h.db.WithContext(ctx).Where("id = ?", 1).First(&pol).Error; err != nil {
		return
	}
	if !pol.AutoOnEnroll || strings.TrimSpace(pol.ServerFilePath) == "" {
		return
	}
	if pol.PublicBaseURL == "" && (h.tunnel == nil || h.tunnel.AgentBaseURL(deviceID) == "") {
		return
	}
	rec := OpsWallpaperApplied{
		DeviceID:      deviceID,
		PolicyVersion: pol.Version,
		Status:        "queued",
		Message:       "等待设备上线后自动设置壁纸",
	}
	_ = h.db.WithContext(ctx).Where("device_id = ?", deviceID).Assign(rec).FirstOrCreate(&rec).Error
	if h.tunnel != nil && h.tunnel.HasAgentChannel(deviceID) {
		go h.applyPolicyForDevice(ctx, deviceID, pol)
	}
}

// OnDeviceOnline applies the auto-wallpaper policy when a device connects if AutoOnOnline is enabled
// or if an AutoOnEnroll wallpaper was queued for it.
func (h *Handler) OnDeviceOnline(ctx context.Context, deviceID uint64) {
	if h == nil || h.db == nil || deviceID == 0 {
		return
	}
	var pol OpsWallpaperPolicy
	if err := h.db.WithContext(ctx).Where("id = ?", 1).First(&pol).Error; err != nil {
		return
	}
	if strings.TrimSpace(pol.ServerFilePath) == "" {
		return
	}
	if pol.PublicBaseURL == "" && (h.tunnel == nil || h.tunnel.AgentBaseURL(deviceID) == "") {
		return
	}
	var applied OpsWallpaperApplied
	err := h.db.WithContext(ctx).Where("device_id = ?", deviceID).First(&applied).Error
	queuedForEnroll := err == nil && applied.Status == "queued"
	alreadyApplied := err == nil && applied.Status == "succeeded" && applied.PolicyVersion == pol.Version

	if alreadyApplied {
		return
	}
	if !pol.AutoOnOnline && !queuedForEnroll {
		return
	}
	// Brief grace delay so the agent's desktop session and RPC channel finish initializing.
	select {
	case <-ctx.Done():
		return
	case <-time.After(3 * time.Second):
	}
	h.applyPolicyForDevice(ctx, deviceID, pol)
}

// ListWallpaperPresets lists all saved wallpaper presets.
func (h *Handler) ListWallpaperPresets(c *gin.Context) {
	var list []OpsWallpaperPreset
	if err := h.db.WithContext(c.Request.Context()).Order("updated_at DESC, id DESC").Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list})
}

// SaveWallpaperPreset creates or updates a named wallpaper preset.
func (h *Handler) SaveWallpaperPreset(c *gin.Context) {
	var req struct {
		ID             uint64 `json:"id"`
		Name           string `json:"name"`
		Description    string `json:"description"`
		ServerFilePath string `json:"serverFilePath"`
		Fit            string `json:"fit"`
		WatermarkJSON  string `json:"watermarkJson"`
		AutoOnEnroll   bool   `json:"autoOnEnroll"`
		AutoOnOnline   bool   `json:"autoOnOnline"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数格式错误")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		response.Fail(c, response.CodeBadRequest, "请填写预设名称")
		return
	}
	sfPath := strings.TrimSpace(req.ServerFilePath)
	if sfPath == "" {
		response.Fail(c, response.CodeBadRequest, "请先上传或选择壁纸图片")
		return
	}
	fit := strings.TrimSpace(req.Fit)
	if fit == "" {
		fit = "fill"
	}
	updatedBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		updatedBy = claims.Username
	}
	preset := OpsWallpaperPreset{
		ID:             req.ID,
		Name:           name,
		Description:    strings.TrimSpace(req.Description),
		ServerFilePath: sfPath,
		Fit:            fit,
		WatermarkJSON:  req.WatermarkJSON,
		AutoOnEnroll:   req.AutoOnEnroll,
		AutoOnOnline:   req.AutoOnOnline,
		UpdatedBy:      updatedBy,
	}
	if req.ID > 0 {
		var existing OpsWallpaperPreset
		if err := h.db.WithContext(c.Request.Context()).First(&existing, req.ID).Error; err != nil {
			response.Fail(c, response.CodeNotFound, "预设不存在")
			return
		}
		preset.CreatedAt = existing.CreatedAt
		if err := h.db.WithContext(c.Request.Context()).Save(&preset).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	} else {
		if err := h.db.WithContext(c.Request.Context()).Create(&preset).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	// If this preset enables auto-apply, also sync it into the active global policy while preserving enforce settings.
	if preset.AutoOnEnroll || preset.AutoOnOnline {
		var existingPol OpsWallpaperPolicy
		_ = h.db.WithContext(c.Request.Context()).Where("id = ?", 1).First(&existingPol).Error
		intervalMin := existingPol.EnforceIntervalMin
		if intervalMin < 5 {
			intervalMin = 30
		}
		pol := OpsWallpaperPolicy{
			ID:                 1,
			ServerFilePath:     preset.ServerFilePath,
			Fit:                preset.Fit,
			WatermarkJSON:      preset.WatermarkJSON,
			AutoOnEnroll:       preset.AutoOnEnroll,
			AutoOnOnline:       preset.AutoOnOnline,
			EnforceEnabled:     existingPol.EnforceEnabled,
			EnforceIntervalMin: intervalMin,
			LastEnforceAt:      existingPol.LastEnforceAt,
			LastEnforceSummary: existingPol.LastEnforceSummary,
			PublicBaseURL:      resolveWallpaperBaseURL(c),
			Version:            time.Now().UnixMilli(),
			UpdatedBy:          updatedBy,
		}
		_ = h.db.WithContext(c.Request.Context()).Save(&pol).Error
	}
	response.OK(c, preset)
}

// DeleteWallpaperPreset removes a saved wallpaper preset by ID.
func (h *Handler) DeleteWallpaperPreset(c *gin.Context) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "预设 ID 无效")
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Delete(&OpsWallpaperPreset{}, id).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"deleted": id})
}

func (h *Handler) lookupDeviceMetaNames(ctx context.Context, dev OpsDevice) (deptName, locName string) {
	locName = strings.TrimSpace(dev.Location)
	if dev.DepartmentID > 0 && h.db != nil {
		var row struct{ Name string }
		if err := h.db.WithContext(ctx).Table("hg_admin_dept").Select("name").Where("id = ?", dev.DepartmentID).First(&row).Error; err == nil {
			deptName = strings.TrimSpace(row.Name)
		}
	}
	if locName == "" && dev.LocationID > 0 && h.db != nil {
		var row struct{ Name string }
		if err := h.db.WithContext(ctx).Table("hg_ops_location").Select("name").Where("id = ?", dev.LocationID).First(&row).Error; err == nil {
			locName = strings.TrimSpace(row.Name)
		}
	}
	return deptName, locName
}

func (h *Handler) readServerFileBytes(ctx context.Context, relPath string) ([]byte, error) {
	if h.fileSource == nil || strings.TrimSpace(relPath) == "" {
		return nil, nil
	}
	rc, _, _, err := h.fileSource(ctx, strings.TrimSpace(relPath))
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(io.LimitReader(rc, maxWallpaperBytes+1))
}

func (h *Handler) applyPolicyForDevice(ctx context.Context, deviceID uint64, pol OpsWallpaperPolicy) {
	if h.fileSource == nil || h.tunnel == nil || !h.tunnel.HasAgentChannel(deviceID) {
		return
	}
	var dev OpsDevice
	if err := h.db.WithContext(ctx).First(&dev, deviceID).Error; err != nil {
		return
	}
	rc, _, origName, err := h.fileSource(ctx, pol.ServerFilePath)
	if err != nil {
		slog.Warn("auto wallpaper open server file failed", "deviceId", deviceID, "path", pol.ServerFilePath, "err", err)
		return
	}
	baseBytes, readErr := io.ReadAll(io.LimitReader(rc, maxWallpaperBytes+1))
	_ = rc.Close()
	if readErr != nil || len(baseBytes) == 0 {
		slog.Warn("auto wallpaper read server file failed", "deviceId", deviceID, "err", readErr)
		return
	}

	finalBytes := baseBytes
	finalName := origName
	if rule := parseWatermarkRule(pol.WatermarkJSON); rule != nil {
		deptName, locName := h.lookupDeviceMetaNames(ctx, dev)
		resolvedText := ResolveWatermarkText(rule.Text, dev, deptName, locName)
		logoBytes, _ := h.readServerFileBytes(ctx, rule.LogoServerFilePath)
		if rendered, renderErr := RenderWallpaperWithWatermark(baseBytes, *rule, resolvedText, logoBytes); renderErr == nil {
			finalBytes = rendered
			finalName = "wallpaper.png"
		} else {
			slog.Warn("auto wallpaper watermark render failed, falling back to base image", "deviceId", deviceID, "err", renderErr)
		}
	}

	storedName, ext, err := h.stageWallpaperFromReader(bytes.NewReader(finalBytes), finalName)
	if err != nil {
		slog.Warn("auto wallpaper stage failed", "deviceId", deviceID, "err", err)
		return
	}
	exp := time.Now().Add(15 * time.Minute).Unix()
	sig := h.signWallpaper(storedName, exp)
	downloadURL := h.resolveDeviceWallpaperURL(deviceID, pol.PublicBaseURL, storedName, exp, sig)

	res := h.applyWallpaperToDevice(ctx, dev, downloadURL, ext, pol.Fit)
	status := "failed"
	appliedHash := ""
	if res.OK {
		status = "succeeded"
		sum := sha256.Sum256(finalBytes)
		appliedHash = hex.EncodeToString(sum[:])
	}
	rec := OpsWallpaperApplied{
		DeviceID:      deviceID,
		PolicyVersion: pol.Version,
		Status:        status,
		Message:       res.Message,
		AppliedSHA256: appliedHash,
	}
	_ = h.db.WithContext(ctx).Where("device_id = ?", deviceID).Assign(rec).FirstOrCreate(&rec).Error
}

// BatchWallpaper pushes a wallpaper image to selected online devices.
// When watermarkJson is provided, renders per-device dynamic watermarks (e.g. {deviceName} · 内部专用) on the server.
func (h *Handler) BatchWallpaper(c *gin.Context) {
	var deviceIDs []uint64
	var fit, serverFilePath, watermarkJSON string
	var src io.ReadCloser
	var origName string

	ct := strings.ToLower(c.ContentType())
	if strings.Contains(ct, "multipart/form-data") {
		idsRaw := strings.TrimSpace(c.PostForm("deviceIds"))
		_ = json.Unmarshal([]byte(idsRaw), &deviceIDs)
		fit = strings.TrimSpace(c.DefaultPostForm("fit", "fill"))
		serverFilePath = strings.TrimSpace(c.PostForm("serverFilePath"))
		watermarkJSON = strings.TrimSpace(c.PostForm("watermarkJson"))
		if fh, err := c.FormFile("file"); err == nil && fh != nil {
			f, err := fh.Open()
			if err != nil {
				response.Fail(c, response.CodeBadRequest, "读取壁纸文件失败")
				return
			}
			src = f
			origName = fh.Filename
		}
	} else {
		var req struct {
			DeviceIDs      []uint64 `json:"deviceIds"`
			Fit            string   `json:"fit"`
			ServerFilePath string   `json:"serverFilePath"`
			WatermarkJSON  string   `json:"watermarkJson"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			response.Fail(c, response.CodeBadRequest, "请求参数无效")
			return
		}
		deviceIDs = req.DeviceIDs
		fit = strings.TrimSpace(req.Fit)
		serverFilePath = strings.TrimSpace(req.ServerFilePath)
		watermarkJSON = strings.TrimSpace(req.WatermarkJSON)
	}

	if len(deviceIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请至少选择一台目标设备")
		return
	}
	if src == nil && serverFilePath != "" {
		if h.fileSource == nil {
			response.Fail(c, response.CodeInternal, "服务端文件库未就绪")
			return
		}
		rc, _, name, err := h.fileSource(c.Request.Context(), serverFilePath)
		if err != nil {
			response.Fail(c, response.CodeNotFound, err.Error())
			return
		}
		src = rc
		origName = name
	}
	if src == nil {
		response.Fail(c, response.CodeBadRequest, "请上传壁纸图片或从服务端文件库选择")
		return
	}
	baseBytes, readErr := io.ReadAll(io.LimitReader(src, maxWallpaperBytes+1))
	_ = src.Close()
	if readErr != nil || len(baseBytes) == 0 || len(baseBytes) > maxWallpaperBytes {
		response.Fail(c, response.CodeBadRequest, "壁纸文件读取失败或超过 32 MiB 限制")
		return
	}

	var devices []OpsDevice
	dq := h.db.WithContext(c.Request.Context()).Where("id IN ?", deviceIDs)
	allowedDepts, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	if scoped {
		if len(allowedDepts) == 0 {
			response.Fail(c, response.CodeForbidden, "无权操作所选设备")
			return
		}
		dq = dq.Where("department_id IN ?", allowedDepts)
	}
	_ = dq.Find(&devices).Error
	byID := make(map[uint64]OpsDevice, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
	}

	rule := parseWatermarkRule(watermarkJSON)
	var logoBytes []byte
	if rule != nil && rule.LogoServerFilePath != "" {
		logoBytes, _ = h.readServerFileBytes(c.Request.Context(), rule.LogoServerFilePath)
	}

	baseURL := resolveWallpaperBaseURL(c)
	// Fast path: if no dynamic per-device variables, stage once and reuse storedName across all devices,
	// while still building each device's download URL using its own connected AgentBaseURL (fixes cross-subnet/NAT!).
	var sharedStoredName, sharedExt, sharedSig string
	var sharedExp int64
	if rule == nil || !rule.hasDynamicVariables() {
		finalBytes := baseBytes
		finalName := origName
		if rule != nil {
			if rendered, err := RenderWallpaperWithWatermark(baseBytes, *rule, rule.Text, logoBytes); err == nil {
				finalBytes = rendered
				finalName = "wallpaper.png"
			}
		}
		storedName, ext, err := h.stageWallpaperFromReader(bytes.NewReader(finalBytes), finalName)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return
		}
		sharedStoredName = storedName
		sharedExt = ext
		sharedExp = time.Now().Add(15 * time.Minute).Unix()
		sharedSig = h.signWallpaper(storedName, sharedExp)
	}

	results := make([]scheduledItemResult, len(deviceIDs))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 16)
	for i, id := range deviceIDs {
		wg.Add(1)
		go func(idx int, devID uint64) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			dev, ok := byID[devID]
			if !ok {
				results[idx] = scheduledItemResult{DeviceID: devID, OK: false, Message: "设备不存在"}
				return
			}
			var devURL, devExt string
			if sharedStoredName != "" {
				devURL = h.resolveDeviceWallpaperURL(dev.ID, baseURL, sharedStoredName, sharedExp, sharedSig)
				devExt = sharedExt
			} else if rule != nil {
				deptName, locName := h.lookupDeviceMetaNames(c.Request.Context(), dev)
				resolvedText := ResolveWatermarkText(rule.Text, dev, deptName, locName)
				rendered, err := RenderWallpaperWithWatermark(baseBytes, *rule, resolvedText, logoBytes)
				if err != nil {
					results[idx] = scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: err.Error()}
					return
				}
				storedName, ext, err := h.stageWallpaperFromReader(bytes.NewReader(rendered), "wallpaper.png")
				if err != nil {
					results[idx] = scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: err.Error()}
					return
				}
				exp := time.Now().Add(15 * time.Minute).Unix()
				sig := h.signWallpaper(storedName, exp)
				devURL = h.resolveDeviceWallpaperURL(dev.ID, baseURL, storedName, exp, sig)
				devExt = ext
			}
			results[idx] = h.applyWallpaperToDevice(c.Request.Context(), dev, devURL, devExt, fit)
		}(i, id)
	}
	wg.Wait()

	var succ, fail int
	for _, r := range results {
		if r.OK {
			succ++
		} else {
			fail++
		}
	}
	response.OK(c, gin.H{
		"total":     len(results),
		"succeeded": succ,
		"failed":    fail,
		"results":   results,
	})
}

// StartWallpaperEnforcer runs a 1-minute background loop that periodically checks online
// devices' current wallpaper (via native get_wallpaper RPC) and restores drifted devices.
func (h *Handler) StartWallpaperEnforcer(ctx context.Context) {
	if h == nil || h.db == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(1 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				h.tickWallpaperEnforcer(ctx, now)
			}
		}
	}()
}

func (h *Handler) cleanupExpiredWallpapers(maxAge time.Duration) {
	if h == nil || strings.TrimSpace(h.wallpaperDir) == "" {
		return
	}
	entries, err := os.ReadDir(h.wallpaperDir)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-maxAge)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(h.wallpaperDir, entry.Name()))
		}
	}
}

func (h *Handler) tickWallpaperEnforcer(ctx context.Context, now time.Time) {
	// Always sweep expired staged wallpapers (>30m old; signed URLs expire after 15m).
	h.cleanupExpiredWallpapers(30 * time.Minute)

	var pol OpsWallpaperPolicy
	if err := h.db.WithContext(ctx).Where("id = ?", 1).First(&pol).Error; err != nil {
		return
	}
	if !pol.EnforceEnabled || strings.TrimSpace(pol.ServerFilePath) == "" {
		return
	}
	interval := pol.EnforceIntervalMin
	if interval < 5 {
		interval = 30
	}
	if pol.LastEnforceAt != nil && now.Sub(*pol.LastEnforceAt) < time.Duration(interval)*time.Minute {
		return
	}
	h.runWallpaperComplianceCheck(ctx, pol, nil, true)
}

type observedWallpaper struct {
	Path    string `json:"path"`
	SHA256  string `json:"sha256"`
	Managed bool   `json:"managed"`
}

func (h *Handler) inspectDeviceWallpaper(ctx context.Context, dev OpsDevice) (observedWallpaper, bool) {
	if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
		return observedWallpaper{}, false
	}
	rpcCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{Type: agentproto.FrameGetWallpaper})
	cancel()
	if err != nil || resp.Error != "" {
		return observedWallpaper{}, false
	}
	var obs observedWallpaper
	if err := json.Unmarshal(resp.Payload, &obs); err != nil {
		return observedWallpaper{}, false
	}
	return obs, true
}

func (h *Handler) runWallpaperComplianceCheck(ctx context.Context, pol OpsWallpaperPolicy, deviceIDs []uint64, autoRestore bool) (checked, matched, restored, failed int) {
	if !h.wallpaperEnforceRunning.CompareAndSwap(false, true) {
		return 0, 0, 0, 0
	}
	defer h.wallpaperEnforceRunning.Store(false)

	var devices []OpsDevice
	q := h.db.WithContext(ctx)
	if len(deviceIDs) > 0 {
		q = q.Where("id IN ?", deviceIDs)
	}
	_ = q.Find(&devices).Error

	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	now := time.Now()

	for _, dev := range devices {
		if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
			continue
		}
		wg.Add(1)
		go func(d OpsDevice) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			var applied OpsWallpaperApplied
			hasApplied := h.db.WithContext(ctx).Where("device_id = ?", d.ID).First(&applied).Error == nil

			obs, ok := h.inspectDeviceWallpaper(ctx, d)
			drift := "unknown"
			needsRestore := false
			if ok {
				if obs.Managed && hasApplied && applied.Status == "succeeded" && applied.PolicyVersion == pol.Version {
					if applied.AppliedSHA256 == "" || obs.SHA256 == "" || strings.EqualFold(obs.SHA256, applied.AppliedSHA256) {
						drift = "matched"
					} else {
						drift = "drifted"
						needsRestore = true
					}
				} else if obs.Managed && pol.Version == 0 {
					drift = "matched"
				} else {
					drift = "drifted"
					needsRestore = true
				}
			} else if !hasApplied || applied.Status != "succeeded" || applied.PolicyVersion != pol.Version {
				drift = "pending"
				needsRestore = true
			}

			canResolveURL := pol.PublicBaseURL != "" || (h.tunnel != nil && h.tunnel.AgentBaseURL(d.ID) != "")
			if needsRestore && autoRestore && strings.TrimSpace(pol.ServerFilePath) != "" && canResolveURL {
				h.applyPolicyForDevice(ctx, d.ID, pol)
				var after OpsWallpaperApplied
				if h.db.WithContext(ctx).Where("device_id = ?", d.ID).First(&after).Error == nil && after.Status == "succeeded" {
					drift = "matched"
					mu.Lock()
					checked++
					restored++
					mu.Unlock()
					_ = h.db.WithContext(ctx).Model(&OpsWallpaperApplied{}).Where("device_id = ?", d.ID).Updates(map[string]any{
						"drift_status": "matched",
						"checked_at":   &now,
					}).Error
					return
				}
				mu.Lock()
				checked++
				failed++
				mu.Unlock()
				return
			}

			rec := OpsWallpaperApplied{
				DeviceID:      d.ID,
				PolicyVersion: applied.PolicyVersion,
				Status:        applied.Status,
				Message:       applied.Message,
				AppliedSHA256: applied.AppliedSHA256,
				CurrentPath:   obs.Path,
				CurrentSHA256: obs.SHA256,
				DriftStatus:   drift,
				CheckedAt:     &now,
			}
			if rec.Status == "" {
				rec.Status = "checked"
			}
			_ = h.db.WithContext(ctx).Where("device_id = ?", d.ID).Assign(rec).FirstOrCreate(&rec).Error

			mu.Lock()
			checked++
			if drift == "matched" {
				matched++
			}
			mu.Unlock()
		}(dev)
	}
	wg.Wait()

	summary := fmt.Sprintf("巡检 %d 台在线终端：合规 %d，已恢复 %d，失败 %d", checked, matched, restored, failed)
	_ = h.db.WithContext(ctx).Model(&OpsWallpaperPolicy{}).Where("id = ?", 1).Updates(map[string]any{
		"last_enforce_at":      &now,
		"last_enforce_summary": summary,
	}).Error
	return checked, matched, restored, failed
}

// WallpaperStatusList returns per-device observed wallpaper and compliance records.
func (h *Handler) WallpaperStatusList(c *gin.Context) {
	var list []OpsWallpaperApplied
	_ = h.db.WithContext(c.Request.Context()).Order("device_id ASC").Find(&list).Error
	response.OK(c, gin.H{"list": list})
}

// WallpaperCheckNow immediately inspects online devices' current wallpaper and optionally restores drifted ones.
func (h *Handler) WallpaperCheckNow(c *gin.Context) {
	var req struct {
		DeviceIDs   []uint64 `json:"deviceIds"`
		AutoRestore bool     `json:"autoRestore"`
	}
	_ = c.ShouldBindJSON(&req)
	var pol OpsWallpaperPolicy
	if err := h.db.WithContext(c.Request.Context()).Where("id = ?", 1).First(&pol).Error; err != nil {
		pol = OpsWallpaperPolicy{ID: 1, Fit: "fill"}
	}
	if pol.PublicBaseURL == "" {
		pol.PublicBaseURL = resolveWallpaperBaseURL(c)
	}
	targetIDs := req.DeviceIDs
	allowedDepts, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	if scoped {
		if len(allowedDepts) == 0 {
			response.OK(c, gin.H{"checked": 0, "matched": 0, "restored": 0, "failed": 0})
			return
		}
		var scopedDevs []OpsDevice
		sq := h.db.WithContext(c.Request.Context()).Select("id").Where("department_id IN ?", allowedDepts)
		if len(targetIDs) > 0 {
			sq = sq.Where("id IN ?", targetIDs)
		}
		_ = sq.Find(&scopedDevs).Error
		targetIDs = make([]uint64, 0, len(scopedDevs))
		for _, d := range scopedDevs {
			targetIDs = append(targetIDs, d.ID)
		}
		if len(targetIDs) == 0 {
			response.OK(c, gin.H{"checked": 0, "matched": 0, "restored": 0, "failed": 0})
			return
		}
	}
	checked, matched, restored, failed := h.runWallpaperComplianceCheck(c.Request.Context(), pol, targetIDs, req.AutoRestore)
	response.OK(c, gin.H{
		"checked":  checked,
		"matched":  matched,
		"restored": restored,
		"failed":   failed,
	})
}

// AgentWallpaperDownload serves a signed wallpaper file to managed devices.
func (h *Handler) AgentWallpaperDownload(c *gin.Context) {
	name := filepath.Base(strings.TrimSpace(c.Param("name")))
	exp, err := strconv.ParseInt(c.Query("exp"), 10, 64)
	sig := strings.TrimSpace(c.Query("sig"))
	if name == "" || err != nil || time.Now().Unix() > exp || !hmac.Equal([]byte(sig), []byte(h.signWallpaper(name, exp))) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	full := filepath.Join(h.wallpaperDir, name)
	if _, err := os.Stat(full); err != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	c.File(full)
}
