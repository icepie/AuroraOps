//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

// AuroraOps desktop theme for MyGo native UI with official violet accent
// (#5146ED / dark #6366F1) and high-contrast light/dark surfaces.

import "github.com/egoist/mygo/ui"

func auroraLightTheme() *ui.Theme {
	t := *ui.LightTheme()
	t.Accent = ui.Hex("#5146ed")
	t.AccentHover = ui.Hex("#635bff")
	t.AccentPressed = ui.Hex("#4338ca")
	t.AccentText = ui.Hex("#ffffff")
	t.InactiveAccent = t.Accent
	t.Selection = t.Accent.Alpha(0.20)
	t.Focus = t.Accent
	t.Radius = 9
	t.Background = ui.Hex("#f5f6fa")
	t.Surface = ui.Hex("#ffffff")
	t.SurfaceHover = ui.Hex("#eef0f6")
	t.SurfacePressed = ui.Hex("#e4e7f0")
	t.Border = ui.Hex("#d5dae6")
	t.Text = ui.Hex("#0f172a")
	t.TextMuted = ui.Hex("#475569")
	t.Inverse = ui.Hex("#111827")
	t.InverseText = ui.Hex("#ffffff")
	return &t
}

func auroraDarkTheme() *ui.Theme {
	t := *ui.DarkTheme()
	t.Accent = ui.Hex("#6366f1")
	t.AccentHover = ui.Hex("#818cf8")
	t.AccentPressed = ui.Hex("#4f46e5")
	t.AccentText = ui.Hex("#ffffff")
	t.InactiveAccent = t.Accent
	t.Selection = t.Accent.Alpha(0.24)
	t.Focus = t.Accent
	t.Radius = 9
	t.Background = ui.Hex("#111216")
	t.Surface = ui.Hex("#1a1b20")
	t.SurfaceHover = ui.Hex("#25262e")
	t.SurfacePressed = ui.Hex("#2f313b")
	t.Border = ui.Hex("#343642")
	t.Text = ui.Hex("#f9fafb")
	t.TextMuted = ui.Hex("#c6cad4")
	t.Inverse = ui.Hex("#0f0f12")
	t.InverseText = ui.Hex("#f4f4f5")
	return &t
}

func applyModernTheme(c *ui.Context, mode string) {
	switch mode {
	case "light":
		c.SetTheme(auroraLightTheme())
	case "dark":
		c.SetTheme(auroraDarkTheme())
	default:
		if c.Theme().Dark {
			c.SetTheme(auroraDarkTheme())
		} else {
			c.SetTheme(auroraLightTheme())
		}
	}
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
