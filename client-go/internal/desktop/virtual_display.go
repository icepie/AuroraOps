package desktop

import (
	"fmt"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
)

const (
	defaultVirtualDisplayWidth  = 1920
	defaultVirtualDisplayHeight = 1080
	minVirtualDisplayWidth      = 640
	minVirtualDisplayHeight     = 480
	maxVirtualDisplayWidth      = 3840
	maxVirtualDisplayHeight     = 2160
)

// VirtualDisplaySpec describes desired virtual monitor geometry for headless hosts.
type VirtualDisplaySpec struct {
	DisplayNumber int    `json:"displayNumber"`
	Width         int    `json:"width"`
	Height        int    `json:"height"`
	Depth         int    `json:"depth"`
	Backend       string `json:"backend,omitempty"`
}

// VirtualDisplayStatus reports host virtual display provisioning capability.
type VirtualDisplayStatus struct {
	Available bool   `json:"available"`
	Backend   string `json:"backend"`
	Reason    string `json:"reason,omitempty"`
}

// NormalizeVirtualDisplaySpec clamps geometry and defaults to safe headless bounds.
func NormalizeVirtualDisplaySpec(spec VirtualDisplaySpec) VirtualDisplaySpec {
	if spec.DisplayNumber <= 0 || spec.DisplayNumber > 255 {
		spec.DisplayNumber = 99
	}
	if spec.Width <= 0 {
		spec.Width = defaultVirtualDisplayWidth
	}
	if spec.Height <= 0 {
		spec.Height = defaultVirtualDisplayHeight
	}
	if spec.Width < minVirtualDisplayWidth {
		spec.Width = minVirtualDisplayWidth
	}
	if spec.Width > maxVirtualDisplayWidth {
		spec.Width = maxVirtualDisplayWidth
	}
	if spec.Height < minVirtualDisplayHeight {
		spec.Height = minVirtualDisplayHeight
	}
	if spec.Height > maxVirtualDisplayHeight {
		spec.Height = maxVirtualDisplayHeight
	}
	if spec.Depth != 16 && spec.Depth != 24 && spec.Depth != 32 {
		spec.Depth = 24
	}
	return spec
}

// BuildLinuxXvfbArgs constructs parameterized Xvfb arguments for a headless
// Linux virtual display (with RANDR enabled for dynamic resizing).
func BuildLinuxXvfbArgs(spec VirtualDisplaySpec) []string {
	n := NormalizeVirtualDisplaySpec(spec)
	return []string{
		fmt.Sprintf(":%d", n.DisplayNumber),
		"-screen", "0",
		fmt.Sprintf("%dx%dx%d", n.Width, n.Height, n.Depth),
		"-nolisten", "tcp",
		"+extension", "RANDR",
	}
}

// ProbeVirtualDisplay reports which virtual display backend is available on
// the current host without modifying system state.
func ProbeVirtualDisplay() VirtualDisplayStatus {
	switch runtime.GOOS {
	case "linux":
		if _, err := exec.LookPath("Xvfb"); err == nil {
			return VirtualDisplayStatus{Available: true, Backend: "xvfb"}
		}
		if _, err := exec.LookPath("Xwayland"); err == nil {
			return VirtualDisplayStatus{Available: true, Backend: "xwayland"}
		}
		return VirtualDisplayStatus{
			Available: false,
			Backend:   "none",
			Reason:    "未检测到 Xvfb 或 Xwayland，无外接显示器时无法自动创建虚拟桌面",
		}
	case "windows":
		return VirtualDisplayStatus{
			Available: false,
			Backend:   "idd-driver",
			Reason:    "Windows 无头虚拟显示器需预装间接显示驱动（如 Indirect Display Driver / usbmmidd）",
		}
	default:
		return VirtualDisplayStatus{
			Available: false,
			Backend:   "unsupported",
			Reason:    "当前平台暂不支持自动虚拟显示器",
		}
	}
}

// FormatDisplayEnv returns the X11 DISPLAY string (e.g. ":99") for a virtual display.
func FormatDisplayEnv(displayNumber int) string {
	n := NormalizeVirtualDisplaySpec(VirtualDisplaySpec{DisplayNumber: displayNumber})
	return ":" + strings.TrimSpace(strconv.Itoa(n.DisplayNumber))
}
