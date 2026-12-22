//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

// AuroraOps desktop theme for MyGo 1.0 retained UI with official violet accent
// (#5146ED / dark #6366F1) and high-contrast light/dark surfaces.

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func auroraLightTheme() *ui.Theme {
	t := *ui.LightTheme()
	t.Accent = s.Hex("#5146ed")
	t.AccentHover = s.Hex("#635bff")
	t.AccentPressed = s.Hex("#4338ca")
	t.AccentText = s.Hex("#ffffff")
	t.InactiveAccent = t.Accent
	t.Selection = t.Accent.Alpha(0.20)
	t.Focus = t.Accent
	t.Radius = 9
	t.Background = s.Hex("#f5f6fa")
	t.Surface = s.Hex("#ffffff")
	t.SurfaceHover = s.Hex("#eef0f6")
	t.SurfacePressed = s.Hex("#e4e7f0")
	t.Border = s.Hex("#d5dae6")
	t.Text = s.Hex("#0f172a")
	t.TextMuted = s.Hex("#475569")
	t.Inverse = s.Hex("#111827")
	t.InverseText = s.Hex("#ffffff")
	return &t
}

func auroraDarkTheme() *ui.Theme {
	t := *ui.DarkTheme()
	t.Accent = s.Hex("#6366f1")
	t.AccentHover = s.Hex("#818cf8")
	t.AccentPressed = s.Hex("#4f46e5")
	t.AccentText = s.Hex("#ffffff")
	t.InactiveAccent = t.Accent
	t.Selection = t.Accent.Alpha(0.24)
	t.Focus = t.Accent
	t.Radius = 9
	t.Background = s.Hex("#111216")
	t.Surface = s.Hex("#1a1b20")
	t.SurfaceHover = s.Hex("#25262e")
	t.SurfacePressed = s.Hex("#2f313b")
	t.Border = s.Hex("#343642")
	t.Text = s.Hex("#f9fafb")
	t.TextMuted = s.Hex("#c6cad4")
	t.Inverse = s.Hex("#0f0f12")
	t.InverseText = s.Hex("#f4f4f5")
	return &t
}

func applyModernTheme(c *ui.Context, mode string) {
	switch mode {
	case "light":
		c.SetTheme(auroraLightTheme())
	case "dark":
		c.SetTheme(auroraDarkTheme())
	default:
		c.SetThemes(auroraLightTheme(), auroraDarkTheme())
	}
}

func bindingStatusColor(bindingState string, online bool) s.Color {
	if online {
		return s.LightDark(s.Hex("#16a34a"), s.Hex("#22c55e"))
	}
	switch bindingState {
	case "enrolled":
		return s.LightDark(s.Hex("#5146ed"), s.Hex("#6366f1"))
	case "conflict", "revoked":
		return s.LightDark(s.Hex("#dc2626"), s.Hex("#ef4444"))
	default:
		return s.LightDark(s.Hex("#9ca3af"), s.Hex("#71717a"))
	}
}
