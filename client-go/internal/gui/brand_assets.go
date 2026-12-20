package gui

import (
	"embed"
	"fmt"
)

// Official AuroraOps brand and tray PNGs rasterized directly from
// web/public/assets/auroraops-mark.svg via scripts/generate-client-icons.sh.
//
//go:embed assets/*.png
var embeddedBrandAssets embed.FS

type TrayIconStyle string

const (
	TrayStyleColor  TrayIconStyle = "color"
	TrayStyleMono   TrayIconStyle = "mono"
	TrayStyleSystem TrayIconStyle = "system"
)

func BrandMarkPNG(size int) []byte {
	name := "assets/brand-color-128.png"
	if size <= 64 {
		name = "assets/brand-color-64.png"
	}
	b, _ := embeddedBrandAssets.ReadFile(name)
	return b
}

// ResolveTrayIcon returns the transparent PNG bytes and template flag for the
// requested tray style, panel size (16/24/32/48/64), and dark-mode state.
func ResolveTrayIcon(style TrayIconStyle, size int, isDark bool) ([]byte, bool) {
	bucket := normalizeTraySize(size)
	variant := "color"
	isTemplate := false
	switch style {
	case TrayStyleMono:
		isTemplate = true
		if isDark {
			variant = "white"
		} else {
			variant = "black"
		}
	case TrayStyleSystem:
		isTemplate = true
		if isDark {
			variant = "white"
		} else {
			variant = "black"
		}
	default:
		variant = "color"
		isTemplate = false
	}
	path := fmt.Sprintf("assets/tray-%s-%d.png", variant, bucket)
	b, _ := embeddedBrandAssets.ReadFile(path)
	return b, isTemplate
}

func normalizeTraySize(size int) int {
	switch {
	case size <= 16:
		return 16
	case size <= 24:
		return 24
	case size <= 32:
		return 32
	case size <= 48:
		return 48
	default:
		return 64
	}
}
