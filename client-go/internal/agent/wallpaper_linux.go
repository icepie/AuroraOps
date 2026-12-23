//go:build linux

package agent

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type linuxDesktopSession struct {
	uid   uint32
	gid   uint32
	bus   string
	disp  string
	xauth string
}

func discoverLinuxDesktopSessions() []linuxDesktopSession {
	byUID := map[uint32]*linuxDesktopSession{}

	// 1. Scan /run/user/<uid>/bus
	if entries, err := os.ReadDir("/run/user"); err == nil {
		for _, e := range entries {
			uid64, err := strconv.ParseUint(e.Name(), 10, 32)
			if err != nil || uid64 < 1000 {
				continue
			}
			busPath := filepath.Join("/run/user", e.Name(), "bus")
			if fi, err := os.Stat(busPath); err == nil && fi.Mode()&os.ModeSocket != 0 {
				byUID[uint32(uid64)] = &linuxDesktopSession{
					uid:  uint32(uid64),
					bus:  "unix:path=" + busPath,
					disp: ":0",
				}
			}
		}
	}

	// 2. Enrich / discover DBUS_SESSION_BUS_ADDRESS, DISPLAY, XAUTHORITY directly from /proc/<pid>/environ (no shell!)
	desktopProcs := []string{"ukui-session", "mate-session", "dde-session", "gnome-session", "xfce4-session", "plasmashell", "ukui-panel", "marco"}
	if procs, err := os.ReadDir("/proc"); err == nil {
		for _, pe := range procs {
			if !pe.IsDir() {
				continue
			}
			if _, err := strconv.Atoi(pe.Name()); err != nil {
				continue
			}
			commBytes, err := os.ReadFile(filepath.Join("/proc", pe.Name(), "comm"))
			if err != nil {
				continue
			}
			comm := strings.TrimSpace(string(commBytes))
			matched := false
			for _, dp := range desktopProcs {
				if strings.Contains(comm, dp) {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
			fi, err := os.Stat(filepath.Join("/proc", pe.Name()))
			if err != nil {
				continue
			}
			st, ok := fi.Sys().(*syscall.Stat_t)
			if !ok || st.Uid < 1000 {
				continue
			}
			envRaw, err := os.ReadFile(filepath.Join("/proc", pe.Name(), "environ"))
			if err != nil {
				continue
			}
			sess := byUID[st.Uid]
			if sess == nil {
				sess = &linuxDesktopSession{uid: st.Uid, gid: st.Gid, disp: ":0"}
				byUID[st.Uid] = sess
			}
			sess.gid = st.Gid
			for _, kv := range bytes.Split(envRaw, []byte{0}) {
				s := string(kv)
				if strings.HasPrefix(s, "DBUS_SESSION_BUS_ADDRESS=") {
					sess.bus = strings.TrimPrefix(s, "DBUS_SESSION_BUS_ADDRESS=")
				} else if strings.HasPrefix(s, "DISPLAY=") {
					sess.disp = strings.TrimPrefix(s, "DISPLAY=")
				} else if strings.HasPrefix(s, "XAUTHORITY=") {
					sess.xauth = strings.TrimPrefix(s, "XAUTHORITY=")
				}
			}
		}
	}

	out := make([]linuxDesktopSession, 0, len(byUID))
	for _, s := range byUID {
		if s.bus == "" {
			continue
		}
		if s.gid == 0 {
			if u, err := user.LookupId(strconv.FormatUint(uint64(s.uid), 10)); err == nil {
				if g, err := strconv.ParseUint(u.Gid, 10, 32); err == nil {
					s.gid = uint32(g)
				}
			}
		}
		out = append(out, *s)
	}
	return out
}

func runAsDesktopUser(sess linuxDesktopSession, name string, args ...string) error {
	bin, err := exec.LookPath(name)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	env := []string{
		"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"DBUS_SESSION_BUS_ADDRESS=" + sess.bus,
		fmt.Sprintf("XDG_RUNTIME_DIR=/run/user/%d", sess.uid),
		"DISPLAY=" + sess.disp,
	}
	if sess.xauth != "" {
		env = append(env, "XAUTHORITY="+sess.xauth)
	}
	cmd.Env = env
	if os.Geteuid() == 0 && sess.uid != 0 {
		cmd.SysProcAttr = &syscall.SysProcAttr{
			Credential: &syscall.Credential{Uid: sess.uid, Gid: sess.gid},
		}
	}
	return cmd.Run()
}

func runAsDesktopUserOutput(sess linuxDesktopSession, name string, args ...string) (string, error) {
	bin, err := exec.LookPath(name)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	env := []string{
		"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"DBUS_SESSION_BUS_ADDRESS=" + sess.bus,
		fmt.Sprintf("XDG_RUNTIME_DIR=/run/user/%d", sess.uid),
		"DISPLAY=" + sess.disp,
	}
	if sess.xauth != "" {
		env = append(env, "XAUTHORITY="+sess.xauth)
	}
	cmd.Env = env
	if os.Geteuid() == 0 && sess.uid != 0 {
		cmd.SysProcAttr = &syscall.SysProcAttr{
			Credential: &syscall.Credential{Uid: sess.uid, Gid: sess.gid},
		}
	}
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

func getNativeWallpaper() (wallpaperInfo, error) {
	sessions := discoverLinuxDesktopSessions()
	queries := [][]string{
		{"get", "org.mate.background", "picture-filename"},
		{"get", "org.ukui.desktop.background", "picture-filename"},
		{"get", "org.gnome.desktop.background", "picture-uri"},
	}
	for _, sess := range sessions {
		for _, q := range queries {
			out, err := runAsDesktopUserOutput(sess, "gsettings", q...)
			if err != nil {
				continue
			}
			clean := strings.Trim(strings.TrimSpace(out), "'\"")
			clean = strings.TrimPrefix(clean, "file://")
			if clean != "" {
				return wallpaperInfo{Path: clean}, nil
			}
		}
	}
	return wallpaperInfo{}, nil
}

func applyNativeWallpaper(data []byte, ext, fit string) (string, error) {
	dir := "/usr/share/backgrounds"
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("创建壁纸目录失败: %w", err)
	}
	if entries, err := os.ReadDir(dir); err == nil {
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), "auroraops-wallpaper-") {
				_ = os.Remove(filepath.Join(dir, e.Name()))
			}
		}
	}
	if ext == "" || !strings.HasPrefix(ext, ".") {
		ext = ".png"
	}
	dst := filepath.Join(dir, fmt.Sprintf("auroraops-wallpaper-%d%s", time.Now().UnixNano(), ext))
	if err := os.WriteFile(dst, data, 0o644); err != nil {
		return "", fmt.Errorf("写入壁纸文件失败: %w", err)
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

	sessions := discoverLinuxDesktopSessions()
	applied := 0
	for _, sess := range sessions {
		ok := false
		if runAsDesktopUser(sess, "gsettings", "set", "org.mate.background", "picture-filename", dst) == nil {
			_ = runAsDesktopUser(sess, "gsettings", "set", "org.mate.background", "picture-options", opt)
			ok = true
		}
		if runAsDesktopUser(sess, "gsettings", "set", "org.ukui.desktop.background", "picture-filename", dst) == nil {
			_ = runAsDesktopUser(sess, "gsettings", "set", "org.ukui.desktop.background", "picture-options", opt)
			ok = true
		}
		if runAsDesktopUser(sess, "gsettings", "set", "org.gnome.desktop.background", "picture-uri", "file://"+dst) == nil {
			_ = runAsDesktopUser(sess, "gsettings", "set", "org.gnome.desktop.background", "picture-uri-dark", "file://"+dst)
			_ = runAsDesktopUser(sess, "gsettings", "set", "org.gnome.desktop.background", "picture-options", opt)
			ok = true
		}
		if runAsDesktopUser(sess, "dbus-send", "--session", "--dest=com.deepin.daemon.Appearance", "--type=method_call", "/com/deepin/daemon/Appearance", "com.deepin.daemon.Appearance.Set", "string:background", "string:file://"+dst) == nil {
			ok = true
		}
		if ok {
			applied++
		}
	}

	if applied == 0 {
		return "壁纸已写入系统目录（未检测到活跃图形会话）", nil
	}
	return fmt.Sprintf("壁纸已通过系统接口原生生效（%d 个桌面会话）", applied), nil
}
