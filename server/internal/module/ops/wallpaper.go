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
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const maxWallpaperBytes = 32 << 20 // 32 MiB

// FileSourceFunc opens a file from Server File Manager by relative path.
type FileSourceFunc func(ctx context.Context, path string) (io.ReadCloser, int64, string, error)

func (h *Handler) WithWallpaperConfig(dir string, signSecret []byte, fileSource FileSourceFunc) *Handler {
	h.wallpaperDir = strings.TrimSpace(dir)
	if len(signSecret) > 0 {
		h.wallpaperSecret = append([]byte(nil), signSecret...)
	} else {
		h.wallpaperSecret = []byte("auroraops-wallpaper-default-secret")
	}
	h.fileSource = fileSource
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
	return "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + base64.StdEncoding.EncodeToString(out)
}

func buildWallpaperCommand(isWin bool, downloadURL, ext, fit string) string {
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
		ps := fmt.Sprintf(`$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [System.Net.ServicePointManager]::ServerCertificateValidationCallback={$true};
$dir='C:\ProgramData\AuroraOps'; New-Item -ItemType Directory -Force -Path $dir | Out-Null;
$dst=Join-Path $dir ('wallpaper%s');
Invoke-WebRequest -UseBasicParsing -Uri '%s' -OutFile $dst;
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name Wallpaper -Value $dst -ErrorAction SilentlyContinue;
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name WallpaperStyle -Value '%s' -ErrorAction SilentlyContinue;
Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name TileWallpaper -Value '%s' -ErrorAction SilentlyContinue;
Get-ChildItem Registry::HKEY_USERS -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^S-1-5-21-' -and $_.PSChildName -notmatch '_Classes$' } | ForEach-Object {
  $p = "Registry::$($_.Name)\Control Panel\Desktop";
  if (Test-Path $p) {
    Set-ItemProperty -Path $p -Name Wallpaper -Value $dst -ErrorAction SilentlyContinue;
    Set-ItemProperty -Path $p -Name WallpaperStyle -Value '%s' -ErrorAction SilentlyContinue;
    Set-ItemProperty -Path $p -Name TileWallpaper -Value '%s' -ErrorAction SilentlyContinue;
  }
};
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class AoWp { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni); }';
[AoWp]::SystemParametersInfo(20, 0, $dst, 3) | Out-Null;
Write-Output ("WALLPAPER_APPLIED:" + $dst)`,
			ext, strings.ReplaceAll(downloadURL, "'", "''"), style, tile, style, tile)
		return encodePSUTF16LE(ps)
	}

	opt := "zoom"
	switch fit {
	case "fit":
		opt = "scaled"
	case "stretch":
		opt = "stretched"
	case "center":
		opt = "centered"
	case "tile":
		opt = "wallpaper"
	}
	return fmt.Sprintf(`set -e
dst="/usr/share/backgrounds/auroraops-wallpaper%s"
mkdir -p /usr/share/backgrounds
(curl -fsSLk '%s' -o "$dst" || wget -qO "$dst" --no-check-certificate '%s')
chmod 644 "$dst"
apply_user() {
  u="$1"; uid="$2"; bus="unix:path=/run/user/${uid}/bus"
  [ -S "/run/user/${uid}/bus" ] || return 0
  run_as() {
    if [ "$(id -u)" -eq 0 ] && [ "$u" != "root" ]; then
      su - "$u" -c "DBUS_SESSION_BUS_ADDRESS=${bus} XDG_RUNTIME_DIR=/run/user/${uid} $1" 2>/dev/null || true
    else
      DBUS_SESSION_BUS_ADDRESS="${bus}" XDG_RUNTIME_DIR="/run/user/${uid}" sh -c "$1" 2>/dev/null || true
    fi
  }
  run_as "gsettings set org.mate.background picture-filename '$dst'; gsettings set org.mate.background picture-options '%s'"
  run_as "gsettings set org.gnome.desktop.background picture-uri 'file://$dst'; gsettings set org.gnome.desktop.background picture-uri-dark 'file://$dst'; gsettings set org.gnome.desktop.background picture-options '%s'"
  run_as "gsettings set org.ukui.desktop.background picture-filename '$dst'"
  run_as "xfconf-query -c xfce4-desktop -l | grep last-image | xargs -r -I{} xfconf-query -c xfce4-desktop -p {} -s '$dst'"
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
echo "WALLPAPER_APPLIED:$dst"`, ext, downloadURL, downloadURL, opt, opt)
}

func resolveWallpaperBaseURL(c *gin.Context) string {
	scheme := "http"
	if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	return scheme + "://" + c.Request.Host
}

// BatchWallpaper pushes a wallpaper image to selected online devices.
func (h *Handler) BatchWallpaper(c *gin.Context) {
	if h.wallpaperDir == "" {
		response.Fail(c, response.CodeInternal, "壁纸存储目录未初始化")
		return
	}
	if err := os.MkdirAll(h.wallpaperDir, 0750); err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}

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

	ext := strings.ToLower(filepath.Ext(origName))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".bmp", ".webp":
	default:
		ext = ".jpg"
	}
	var rnd [12]byte
	_, _ = rand.Read(rnd[:])
	storedName := hex.EncodeToString(rnd[:]) + ext
	dstPath := filepath.Join(h.wallpaperDir, storedName)
	out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0640)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	n, copyErr := io.Copy(out, io.LimitReader(src, maxWallpaperBytes+1))
	closeErr := out.Close()
	if copyErr != nil || closeErr != nil || n <= 0 || n > maxWallpaperBytes {
		_ = os.Remove(dstPath)
		response.Fail(c, response.CodeBadRequest, "壁纸文件保存失败或超过 32 MiB 限制")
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
			if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
				results[idx] = scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: "设备离线"}
				return
			}
			isWin := strings.Contains(strings.ToLower(dev.OsName), "win")
			cmd := buildWallpaperCommand(isWin, downloadURL, ext, fit)
			payloadRaw, _ := json.Marshal(map[string]any{"command": cmd, "timeoutSec": 45})
			rpcCtx, cancel := context.WithTimeout(c.Request.Context(), 50*time.Second)
			resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{Type: agentproto.FrameExecCommand, Payload: payloadRaw})
			cancel()
			if err != nil {
				results[idx] = scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: err.Error()}
				return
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
				if msg == "" {
					msg = strings.TrimSpace(execOut.Error)
				}
				if msg == "" {
					msg = fmt.Sprintf("退出码 %d", execOut.ExitCode)
				}
				results[idx] = scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: msg}
				return
			}
			results[idx] = scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: true, Message: "壁纸已下发并生效"}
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
