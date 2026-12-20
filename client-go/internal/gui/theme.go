//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

// Adapted from icepie/rdev@02b1eda (internal/clientui/theme.go) with official
// AuroraOps violet accent (#5146ED from web/public/assets/auroraops-mark.svg).

import "github.com/egoist/mygo/ui"

func applyModernTheme(c *ui.Context, mode string) {
	switch mode {
	case "light":
		c.SetTheme(ui.LightTheme())
	case "dark":
		c.SetTheme(ui.DarkTheme())
	}
	t := *c.Theme()
	t.Accent = ui.Hex("#5146ed")
	t.AccentHover = ui.Hex("#635bff")
	t.AccentPressed = ui.Hex("#4338ca")
	t.AccentText = ui.Hex("#ffffff")
	t.InactiveAccent = t.Accent
	t.Selection = t.Accent.Alpha(0.20)
	t.Focus = t.Accent
	t.Radius = 9
	if t.Dark {
		t.Background = ui.Hex("#131316")
		t.Surface = ui.Hex("#1c1c21")
		t.SurfaceHover = ui.Hex("#26262c")
		t.SurfacePressed = ui.Hex("#2f2f37")
		t.Border = ui.Hex("#2e2e36")
		t.Text = ui.Hex("#f8fafc")
		t.TextMuted = ui.Hex("#9ca3af")
		t.Accent = ui.Hex("#6366f1")
		t.InactiveAccent = t.Accent
		t.Inverse = ui.Hex("#0f0f12")
		t.InverseText = ui.Hex("#e4e4e7")
	} else {
		t.Background = ui.Hex("#f5f6fa")
		t.Surface = ui.Hex("#ffffff")
		t.SurfaceHover = ui.Hex("#eef0f6")
		t.SurfacePressed = ui.Hex("#e4e7f0")
		t.Border = ui.Hex("#e2e5ee")
		t.Text = ui.Hex("#111827")
		t.TextMuted = ui.Hex("#6b7280")
		t.Inverse = ui.Hex("#18181b")
		t.InverseText = ui.Hex("#f4f4f5")
	}
	c.SetTheme(&t)
}

func bindingStatusColor(bindingState string, online bool, dark bool) ui.Color {
	if online {
		if dark {
			return ui.Hex("#22c55e")
		}
		return ui.Hex("#16a34a")
	}
	switch bindingState {
	case "enrolled":
		if dark {
			return ui.Hex("#6366f1")
		}
		return ui.Hex("#5146ed")
	case "conflict", "revoked":
		if dark {
			return ui.Hex("#ef4444")
		}
		return ui.Hex("#dc2626")
	default:
		if dark {
			return ui.Hex("#71717a")
		}
		return ui.Hex("#9ca3af")
	}
}
