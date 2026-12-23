package ops

import (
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

// OpsWallpaperPolicy stores the global auto-apply wallpaper policy (singleton id=1).
type OpsWallpaperPolicy struct {
	ID             uint64    `gorm:"column:id;primaryKey" json:"id"`
	ServerFilePath string    `gorm:"column:server_file_path;size:512" json:"serverFilePath"`
	Fit            string    `gorm:"column:fit;size:32;default:fill" json:"fit"`
	AutoOnEnroll   bool      `gorm:"column:auto_on_enroll;not null;default:false" json:"autoOnEnroll"`
	AutoOnOnline   bool      `gorm:"column:auto_on_online;not null;default:false" json:"autoOnOnline"`
	PublicBaseURL  string    `gorm:"column:public_base_url;size:255" json:"publicBaseURL"`
	Version        int64     `gorm:"column:version;not null;default:0" json:"version"`
	UpdatedBy      string    `gorm:"column:updated_by;size:64" json:"updatedBy"`
	UpdatedAt      time.Time `gorm:"column:updated_at;autoUpdateTime" json:"updatedAt"`
}

func (OpsWallpaperPolicy) TableName() string { return "hg_ops_wallpaper_policy" }

// OpsWallpaperApplied tracks per-device auto-wallpaper delivery & deduplication.
type OpsWallpaperApplied struct {
	ID            uint64    `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	DeviceID      uint64    `gorm:"column:device_id;uniqueIndex;not null" json:"deviceId"`
	PolicyVersion int64     `gorm:"column:policy_version;not null;default:0" json:"policyVersion"`
	Status        string    `gorm:"column:status;size:24;not null" json:"status"` // queued | succeeded | failed
	Message       string    `gorm:"column:message;size:255" json:"message"`
	UpdatedAt     time.Time `gorm:"column:updated_at;autoUpdateTime" json:"updatedAt"`
}

func (OpsWallpaperApplied) TableName() string { return "hg_ops_wallpaper_applied" }

func (h *Handler) WithWallpaperConfig(dir string, signSecret []byte, fileSource FileSourceFunc) *Handler {
	h.wallpaperDir = strings.TrimSpace(dir)
	if len(signSecret) > 0 {
		h.wallpaperSecret = append([]byte(nil), signSecret...)
	} else {
		h.wallpaperSecret = []byte("auroraops-wallpaper-default-secret")
	}
	h.fileSource = fileSource
	if h.db != nil {
		_ = h.db.AutoMigrate(&OpsWallpaperPolicy{}, &OpsWallpaperApplied{})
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
		ps := fmt.Sprintf(`$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';
foreach ($proto in @(3072, 768, 192)) { try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor $proto } catch {} };
try { [System.Net.ServicePointManager]::ServerCertificateValidationCallback = {$true} } catch {};
$dir='C:\ProgramData\AuroraOps\wallpapers';
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null };
Get-ChildItem -Path $dir -Filter 'wallpaper-*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue;
$rawDst=Join-Path $dir ('wallpaper-%d%s');
$downloaded=$false;
try {
  $wc = New-Object System.Net.WebClient;
  $wc.DownloadFile('%s', $rawDst);
  $downloaded=$true;
} catch {};
if (-not $downloaded) {
  try { Invoke-WebRequest -UseBasicParsing -Uri '%s' -OutFile $rawDst; $downloaded=$true } catch {};
};
if (-not $downloaded) {
  & certutil.exe -urlcache -split -f '%s' "$rawDst" 2>$null | Out-Null;
  if (Test-Path $rawDst) { $downloaded=$true };
};
if (-not $downloaded -or -not (Test-Path $rawDst)) { throw 'Download wallpaper failed' };
$dst=$rawDst;
try {
  Add-Type -AssemblyName System.Drawing -ErrorAction Stop;
  $bmpDst=Join-Path $dir ('wallpaper-%d.bmp');
  $img=[System.Drawing.Image]::FromFile($rawDst);
  $img.Save($bmpDst, [System.Drawing.Imaging.ImageFormat]::Bmp);
  $img.Dispose();
  if (Test-Path $bmpDst) { $dst=$bmpDst };
} catch {};
$refreshScript = Join-Path $dir 'apply-wallpaper.ps1';
$scriptBody = @"
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name Wallpaper -Value '$dst' -ErrorAction SilentlyContinue
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name WallpaperStyle -Value '%s' -ErrorAction SilentlyContinue
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name TileWallpaper -Value '%s' -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name TranscodedImageCache -ErrorAction SilentlyContinue
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class AoWp { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni); }'
[AoWp]::SystemParametersInfo(20, 0, '$dst', 3) | Out-Null
"@;
Set-Content -Path $refreshScript -Value $scriptBody -Encoding ASCII;
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name Wallpaper -Value $dst -ErrorAction SilentlyContinue;
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name WallpaperStyle -Value '%s' -ErrorAction SilentlyContinue;
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name TileWallpaper -Value '%s' -ErrorAction SilentlyContinue;
Get-ChildItem Registry::HKEY_USERS -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^S-1-5-21-' -and $_.PSChildName -notmatch '_Classes$' } | ForEach-Object {
  $p = "Registry::$($_.Name)\Control Panel\Desktop";
  if (Test-Path $p) {
    Set-ItemProperty -Path $p -Name Wallpaper -Value $dst -ErrorAction SilentlyContinue;
    Set-ItemProperty -Path $p -Name WallpaperStyle -Value '%s' -ErrorAction SilentlyContinue;
    Set-ItemProperty -Path $p -Name TileWallpaper -Value '%s' -ErrorAction SilentlyContinue;
    Remove-ItemProperty -Path $p -Name TranscodedImageCache -ErrorAction SilentlyContinue;
  }
};
try {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class AoWpLocal { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni); }';
  [AoWpLocal]::SystemParametersInfo(20, 0, $dst, 3) | Out-Null;
} catch {};
$activeUser = $null;
try {
  $exp = Get-WmiObject Win32_Process -Filter "Name='explorer.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1;
  if ($exp) {
    $owner = $exp.GetOwner();
    if ($owner -and $owner.User) {
      if ($owner.Domain) { $activeUser = "$($owner.Domain)\$($owner.User)" } else { $activeUser = $owner.User };
    }
  }
} catch {};
if (-not $activeUser) {
  try { $activeUser = (Get-WmiObject Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName } catch {};
};
if ($activeUser -and ($env:USERNAME -eq 'SYSTEM' -or [System.Security.Principal.WindowsIdentity]::GetCurrent().IsSystem)) {
  $tn = 'AuroraOpsWallpaperRefresh';
  $tr = 'powershell.exe -WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File "' + $refreshScript + '"';
  & schtasks.exe /Create /TN $tn /TR $tr /SC ONCE /ST 00:00 /RU "$activeUser" /IT /RL LIMITED /F 2>$null | Out-Null;
  & schtasks.exe /Run /TN $tn 2>$null | Out-Null;
  Start-Sleep -Seconds 2;
  & schtasks.exe /Delete /TN $tn /F 2>$null | Out-Null;
};
Write-Output ("WALLPAPER_APPLIED:" + $dst)`,
			ts, ext,
			strings.ReplaceAll(downloadURL, "'", "''"),
			strings.ReplaceAll(downloadURL, "'", "''"),
			strings.ReplaceAll(downloadURL, "'", "''"),
			ts,
			style, tile, style, tile, style, tile)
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

func (h *Handler) applyWallpaperToDevice(ctx context.Context, dev OpsDevice, downloadURL, ext, fit string) scheduledItemResult {
	if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: "设备离线"}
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
			// Strip PowerShell CLIXML envelope if any remains
			msg = strings.TrimSpace(execOut.Error)
			if msg == "" {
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

// SaveWallpaperPolicy updates the global auto-wallpaper policy (autoOnEnroll / autoOnOnline).
func (h *Handler) SaveWallpaperPolicy(c *gin.Context) {
	var req struct {
		ServerFilePath string `json:"serverFilePath"`
		Fit            string `json:"fit"`
		AutoOnEnroll   bool   `json:"autoOnEnroll"`
		AutoOnOnline   bool   `json:"autoOnOnline"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数格式错误")
		return
	}
	sfPath := strings.TrimSpace(req.ServerFilePath)
	if (req.AutoOnEnroll || req.AutoOnOnline) && sfPath == "" {
		response.Fail(c, response.CodeBadRequest, "开启自动设置壁纸前，请先选择或上传一张壁纸")
		return
	}
	fit := strings.TrimSpace(req.Fit)
	if fit == "" {
		fit = "fill"
	}
	var existing OpsWallpaperPolicy
	_ = h.db.WithContext(c.Request.Context()).Where("id = ?", 1).First(&existing).Error
	ver := existing.Version
	if ver == 0 || existing.ServerFilePath != sfPath || existing.Fit != fit {
		ver = time.Now().UnixMilli()
	}
	updatedBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		updatedBy = claims.Username
	}
	pol := OpsWallpaperPolicy{
		ID:             1,
		ServerFilePath: sfPath,
		Fit:            fit,
		AutoOnEnroll:   req.AutoOnEnroll,
		AutoOnOnline:   req.AutoOnOnline,
		PublicBaseURL:  resolveWallpaperBaseURL(c),
		Version:        ver,
		UpdatedBy:      updatedBy,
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
	if !pol.AutoOnEnroll || strings.TrimSpace(pol.ServerFilePath) == "" || pol.PublicBaseURL == "" {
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
		go h.applyPolicyForDevice(context.Background(), deviceID, pol)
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
	if strings.TrimSpace(pol.ServerFilePath) == "" || pol.PublicBaseURL == "" {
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
	time.Sleep(3 * time.Second)
	h.applyPolicyForDevice(ctx, deviceID, pol)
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
	defer rc.Close()

	storedName, ext, err := h.stageWallpaperFromReader(rc, origName)
	if err != nil {
		slog.Warn("auto wallpaper stage failed", "deviceId", deviceID, "err", err)
		return
	}
	exp := time.Now().Add(15 * time.Minute).Unix()
	sig := h.signWallpaper(storedName, exp)
	downloadURL := fmt.Sprintf("%s/admin/opsDevice/wallpaper/%s?exp=%d&sig=%s", strings.TrimRight(pol.PublicBaseURL, "/"), storedName, exp, sig)

	res := h.applyWallpaperToDevice(ctx, dev, downloadURL, ext, pol.Fit)
	status := "failed"
	if res.OK {
		status = "succeeded"
	}
	rec := OpsWallpaperApplied{
		DeviceID:      deviceID,
		PolicyVersion: pol.Version,
		Status:        status,
		Message:       res.Message,
	}
	_ = h.db.WithContext(ctx).Where("device_id = ?", deviceID).Assign(rec).FirstOrCreate(&rec).Error
}

// BatchWallpaper pushes a wallpaper image to selected online devices.
func (h *Handler) BatchWallpaper(c *gin.Context) {
	var deviceIDs []uint64
	var fit, serverFilePath string
	var src io.ReadCloser
	var origName string

	ct := strings.ToLower(c.ContentType())
	if strings.Contains(ct, "multipart/form-data") {
		idsRaw := strings.TrimSpace(c.PostForm("deviceIds"))
		_ = json.Unmarshal([]byte(idsRaw), &deviceIDs)
		fit = strings.TrimSpace(c.DefaultPostForm("fit", "fill"))
		serverFilePath = strings.TrimSpace(c.PostForm("serverFilePath"))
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
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			response.Fail(c, response.CodeBadRequest, "请求参数无效")
			return
		}
		deviceIDs = req.DeviceIDs
		fit = strings.TrimSpace(req.Fit)
		serverFilePath = strings.TrimSpace(req.ServerFilePath)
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
	defer src.Close()

	storedName, ext, err := h.stageWallpaperFromReader(src, origName)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}

	var devices []OpsDevice
	_ = h.db.WithContext(c.Request.Context()).Where("id IN ?", deviceIDs).Find(&devices).Error
	byID := make(map[uint64]OpsDevice, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
	}

	exp := time.Now().Add(15 * time.Minute).Unix()
	sig := h.signWallpaper(storedName, exp)
	downloadURL := fmt.Sprintf("%s/admin/opsDevice/wallpaper/%s?exp=%d&sig=%s", resolveWallpaperBaseURL(c), storedName, exp, sig)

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
			results[idx] = h.applyWallpaperToDevice(c.Request.Context(), dev, downloadURL, ext, fit)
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
