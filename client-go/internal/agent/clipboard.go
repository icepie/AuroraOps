package agent

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

func readHostClipboard(ctx context.Context) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	switch runtime.GOOS {
	case "darwin":
		out, err := exec.CommandContext(cctx, "pbpaste").Output()
		return string(out), err
	case "windows":
		out, err := exec.CommandContext(cctx, "powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw").Output()
		return strings.TrimSuffix(string(out), "\r\n"), err
	case "linux":
		if os.Getenv("WAYLAND_DISPLAY") != "" {
			if path, err := exec.LookPath("wl-paste"); err == nil {
				out, err := exec.CommandContext(cctx, path, "--no-newline").Output()
				if err == nil {
					return string(out), nil
				}
			}
		}
		if path, err := exec.LookPath("xclip"); err == nil {
			cmd := exec.CommandContext(cctx, path, "-o", "-selection", "clipboard")
			if os.Getenv("DISPLAY") == "" {
				cmd.Env = append(os.Environ(), "DISPLAY=:0")
			}
			out, err := cmd.Output()
			if err == nil {
				return string(out), nil
			}
		}
		if path, err := exec.LookPath("xsel"); err == nil {
			cmd := exec.CommandContext(cctx, path, "--clipboard", "--output")
			if os.Getenv("DISPLAY") == "" {
				cmd.Env = append(os.Environ(), "DISPLAY=:0")
			}
			out, err := cmd.Output()
			if err == nil {
				return string(out), nil
			}
		}
		return "", errors.New("未找到可用的剪贴板工具（xclip/xsel/wl-paste）")
	default:
		return "", errors.New("当前系统暂不支持剪贴板同步")
	}
}

func writeHostClipboard(ctx context.Context, text string) error {
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	switch runtime.GOOS {
	case "darwin":
		cmd := exec.CommandContext(cctx, "pbcopy")
		cmd.Stdin = bytes.NewBufferString(text)
		return cmd.Run()
	case "windows":
		cmd := exec.CommandContext(cctx, "powershell", "-NoProfile", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())")
		cmd.Stdin = bytes.NewBufferString(text)
		return cmd.Run()
	case "linux":
		if os.Getenv("WAYLAND_DISPLAY") != "" {
			if path, err := exec.LookPath("wl-copy"); err == nil {
				cmd := exec.CommandContext(cctx, path)
				cmd.Stdin = bytes.NewBufferString(text)
				if err := cmd.Run(); err == nil {
					return nil
				}
			}
		}
		if path, err := exec.LookPath("xclip"); err == nil {
			cmd := exec.CommandContext(cctx, path, "-i", "-selection", "clipboard")
			if os.Getenv("DISPLAY") == "" {
				cmd.Env = append(os.Environ(), "DISPLAY=:0")
			}
			cmd.Stdin = bytes.NewBufferString(text)
			if err := cmd.Run(); err == nil {
				return nil
			}
		}
		if path, err := exec.LookPath("xsel"); err == nil {
			cmd := exec.CommandContext(cctx, path, "--clipboard", "--input")
			if os.Getenv("DISPLAY") == "" {
				cmd.Env = append(os.Environ(), "DISPLAY=:0")
			}
			cmd.Stdin = bytes.NewBufferString(text)
			if err := cmd.Run(); err == nil {
				return nil
			}
		}
		return errors.New("未找到可用的剪贴板工具（xclip/xsel/wl-paste）")
	default:
		return errors.New("当前系统暂不支持剪贴板同步")
	}
}
