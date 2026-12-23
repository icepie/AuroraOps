//go:build windows

package agent

import (
	"bytes"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/image/bmp"
	_ "golang.org/x/image/webp"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	modUser32Wallpaper   = windows.NewLazySystemDLL("user32.dll")
	procSystemParamsInfo = modUser32Wallpaper.NewProc("SystemParametersInfoW")
	modWtsapi32Wallpaper = windows.NewLazySystemDLL("wtsapi32.dll")
	procWTSQueryUserTok  = modWtsapi32Wallpaper.NewProc("WTSQueryUserToken")
	modKernel32Wallpaper = windows.NewLazySystemDLL("kernel32.dll")
	procWTSActiveSession = modKernel32Wallpaper.NewProc("WTSGetActiveConsoleSessionId")
	modAdvapi32Wallpaper = windows.NewLazySystemDLL("advapi32.dll")
	procImpersonateUser  = modAdvapi32Wallpaper.NewProc("ImpersonateLoggedOnUser")
	procRevertToSelf     = modAdvapi32Wallpaper.NewProc("RevertToSelf")
)

const (
	spiSetDeskWallpaper = 0x0014
	spiGetDeskWallpaper = 0x0073
	spifUpdateIniFile   = 0x01
	spifSendChange      = 0x02
)

func getNativeWallpaper() (wallpaperInfo, error) {
	// Prefer active logged-in interactive user hive under HKEY_USERS\S-1-5-21-* (works from Session 0 SYSTEM service).
	if hku, err := registry.OpenKey(registry.USERS, "", registry.ENUMERATE_SUB_KEYS); err == nil {
		if names, err := hku.ReadSubKeyNames(-1); err == nil {
			for _, sid := range names {
				if strings.HasPrefix(sid, "S-1-5-21-") && !strings.HasSuffix(sid, "_Classes") {
					if k, err := registry.OpenKey(registry.USERS, sid+`\Control Panel\Desktop`, registry.QUERY_VALUE); err == nil {
						if val, _, err := k.GetStringValue("Wallpaper"); err == nil && strings.TrimSpace(val) != "" {
							_ = k.Close()
							_ = hku.Close()
							return wallpaperInfo{Path: strings.TrimSpace(val)}, nil
						}
						_ = k.Close()
					}
				}
			}
		}
		_ = hku.Close()
	}
	// Fallback to HKCU
	if k, err := registry.OpenKey(registry.CURRENT_USER, `Control Panel\Desktop`, registry.QUERY_VALUE); err == nil {
		val, _, err := k.GetStringValue("Wallpaper")
		_ = k.Close()
		if err == nil && strings.TrimSpace(val) != "" {
			return wallpaperInfo{Path: strings.TrimSpace(val)}, nil
		}
	}
	// Fallback to Win32 SystemParametersInfoW(SPI_GETDESKWALLPAPER)
	buf := make([]uint16, 1024)
	r1, _, _ := procSystemParamsInfo.Call(
		uintptr(spiGetDeskWallpaper),
		uintptr(len(buf)),
		uintptr(unsafe.Pointer(&buf[0])),
		0,
	)
	if r1 != 0 {
		return wallpaperInfo{Path: strings.TrimSpace(windows.UTF16ToString(buf))}, nil
	}
	return wallpaperInfo{}, nil
}

func winWallpaperStyle(fit string) (style, tile string) {
	switch fit {
	case "fit":
		return "6", "0"
	case "stretch":
		return "2", "0"
	case "center":
		return "0", "0"
	case "tile":
		return "0", "1"
	default: // fill
		return "10", "0"
	}
}

func setDesktopRegValues(root registry.Key, subkey, dstPath, style, tile string) {
	k, err := registry.OpenKey(root, subkey, registry.SET_VALUE)
	if err != nil {
		return
	}
	defer k.Close()
	_ = k.SetStringValue("Wallpaper", dstPath)
	_ = k.SetStringValue("WallpaperStyle", style)
	_ = k.SetStringValue("TileWallpaper", tile)
	_ = k.DeleteValue("TranscodedImageCache")
}

func callSystemParametersInfoWallpaper(dstPath string) error {
	p, err := windows.UTF16PtrFromString(dstPath)
	if err != nil {
		return err
	}
	r1, _, lastErr := procSystemParamsInfo.Call(
		uintptr(spiSetDeskWallpaper),
		0,
		uintptr(unsafe.Pointer(p)),
		uintptr(spifUpdateIniFile|spifSendChange),
	)
	if r1 == 0 {
		if lastErr != nil && lastErr != windows.ERROR_SUCCESS {
			return lastErr
		}
		return fmt.Errorf("SystemParametersInfoW failed")
	}
	return nil
}

// applyNativeWallpaper sets the desktop wallpaper using pure Win32 APIs (ZERO PowerShell / ZERO cmd.exe).
// Converts images to 24-bit BMP for 100% Windows 7/8/10/11 compatibility.
func applyNativeWallpaper(data []byte, ext, fit string) (string, error) {
	dir := filepath.Join(`C:\ProgramData\AuroraOps`, "wp")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("创建壁纸目录失败: %w", err)
	}
	if entries, err := os.ReadDir(dir); err == nil {
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), "w-") {
				_ = os.Remove(filepath.Join(dir, e.Name()))
			}
		}
	}

	ts := time.Now().UnixNano()
	var dstPath string
	if img, _, decErr := image.Decode(bytes.NewReader(data)); decErr == nil {
		dstPath = filepath.Join(dir, fmt.Sprintf("w-%d.bmp", ts))
		f, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return "", fmt.Errorf("写入 BMP 壁纸失败: %w", err)
		}
		encErr := bmp.Encode(f, img)
		closeErr := f.Close()
		if encErr != nil || closeErr != nil {
			_ = os.Remove(dstPath)
			dstPath = ""
		}
	}
	if dstPath == "" {
		if ext == "" || !strings.HasPrefix(ext, ".") {
			ext = ".jpg"
		}
		dstPath = filepath.Join(dir, fmt.Sprintf("w-%d%s", ts, ext))
		if err := os.WriteFile(dstPath, data, 0o644); err != nil {
			return "", fmt.Errorf("写入壁纸文件失败: %w", err)
		}
	}

	style, tile := winWallpaperStyle(fit)

	// 1. Update HKCU + all logged-in user hives under HKEY_USERS\S-1-5-21-*
	setDesktopRegValues(registry.CURRENT_USER, `Control Panel\Desktop`, dstPath, style, tile)
	if hku, err := registry.OpenKey(registry.USERS, "", registry.ENUMERATE_SUB_KEYS); err == nil {
		if names, err := hku.ReadSubKeyNames(-1); err == nil {
			for _, sid := range names {
				if strings.HasPrefix(sid, "S-1-5-21-") && !strings.HasSuffix(sid, "_Classes") {
					setDesktopRegValues(registry.USERS, sid+`\Control Panel\Desktop`, dstPath, style, tile)
				}
			}
		}
		_ = hku.Close()
	}

	// 2. Call Win32 SystemParametersInfoW in current session, and if running in Session 0 (SYSTEM),
	// impersonate the active console user token via WTSQueryUserToken so their desktop repaints immediately.
	applied := false
	if sid, _, _ := procWTSActiveSession.Call(); sid != 0xFFFFFFFF {
		var tok windows.Token
		if r1, _, _ := procWTSQueryUserTok.Call(sid, uintptr(unsafe.Pointer(&tok))); r1 != 0 && tok != 0 {
			if r2, _, _ := procImpersonateUser.Call(uintptr(tok)); r2 != 0 {
				if err := callSystemParametersInfoWallpaper(dstPath); err == nil {
					applied = true
				}
				_, _, _ = procRevertToSelf.Call()
			}
			_ = tok.Close()
		}
	}
	if err := callSystemParametersInfoWallpaper(dstPath); err == nil {
		applied = true
	}

	if !applied {
		return "壁纸已写入注册表（Win32 API，下次交互刷新生效）", nil
	}
	return "壁纸已通过 Win32 API 下发并即时生效", nil
}
