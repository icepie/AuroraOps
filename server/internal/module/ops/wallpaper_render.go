package ops

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	_ "image/jpeg"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "golang.org/x/image/bmp"
	"golang.org/x/image/draw"
	"golang.org/x/image/font"
	"golang.org/x/image/font/basicfont"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/math/fixed"
	_ "golang.org/x/image/webp"
)

// WallpaperWatermarkRule mirrors the frontend WallpaperWatermarkConfig JSON.
type WallpaperWatermarkRule struct {
	Mode               string  `json:"mode"`               // off | text | logo | both
	Layout             string  `json:"layout"`             // single | tile
	XPct               float64 `json:"xPct"`               // 0..100
	YPct               float64 `json:"yPct"`               // 0..100
	Text               string  `json:"text"`               // supports {deviceName} {hostname} {ip} {mac} {department} {location} {os} {date}
	FontSizePct        float64 `json:"fontSizePct"`        // 1.5..10 (% of image height)
	Color              string  `json:"color"`              // #RRGGBB
	Opacity            float64 `json:"opacity"`            // 0.05..1
	Angle              float64 `json:"angle"`              // -60..60 degrees
	LogoServerFilePath string  `json:"logoServerFilePath"` // optional server file path under 壁纸/logos/...
	LogoScalePct       float64 `json:"logoScalePct"`       // 4..35 (% of image width)
	TileGap            float64 `json:"tileGap"`            // 1.0..2.5
}

func parseWatermarkRule(raw string) *WallpaperWatermarkRule {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var r WallpaperWatermarkRule
	if err := json.Unmarshal([]byte(raw), &r); err != nil {
		return nil
	}
	r.Mode = strings.ToLower(strings.TrimSpace(r.Mode))
	if r.Mode == "" || r.Mode == "off" {
		return nil
	}
	if r.Layout == "" {
		r.Layout = "single"
	}
	if r.FontSizePct <= 0 {
		r.FontSizePct = 3.2
	}
	if r.Opacity <= 0 {
		r.Opacity = 0.72
	}
	if r.Opacity > 1 {
		r.Opacity = 1
	}
	if r.Color == "" {
		r.Color = "#ffffff"
	}
	if r.LogoScalePct <= 0 {
		r.LogoScalePct = 12
	}
	if r.TileGap <= 0 {
		r.TileGap = 1.5
	}
	return &r
}

func (r *WallpaperWatermarkRule) hasDynamicVariables() bool {
	if r == nil {
		return false
	}
	for _, tok := range []string{"{deviceName}", "{hostname}", "{ip}", "{mac}", "{department}", "{location}", "{os}", "{date}"} {
		if strings.Contains(r.Text, tok) {
			return true
		}
	}
	return false
}

// ResolveWatermarkText expands per-device template placeholders.
func ResolveWatermarkText(tpl string, dev OpsDevice, deptName, locName string) string {
	devName := strings.TrimSpace(dev.Name)
	if devName == "" {
		devName = strings.TrimSpace(dev.Hostname)
	}
	if devName == "" {
		devName = fmt.Sprintf("设备#%d", dev.ID)
	}
	host := strings.TrimSpace(dev.Hostname)
	if host == "" {
		host = devName
	}
	repl := strings.NewReplacer(
		"{deviceName}", devName,
		"{hostname}", host,
		"{ip}", strings.TrimSpace(dev.IP),
		"{mac}", strings.TrimSpace(dev.MacAddress),
		"{department}", strings.TrimSpace(deptName),
		"{location}", strings.TrimSpace(locName),
		"{os}", strings.TrimSpace(dev.OsName),
		"{date}", time.Now().Format("2006-01-02"),
	)
	return repl.Replace(tpl)
}

var (
	cjkFontOnce sync.Once
	cjkFontObj  *sfnt.Font
)

func loadSystemCJKFont() *sfnt.Font {
	cjkFontOnce.Do(func() {
		candidates := []string{
			"/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
			"/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
			"/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc",
			"/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
			"/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
			"/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
			"/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
			"/usr/share/fonts/TTF/LXGWWenKai-Regular.ttf",
			"/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
			"/usr/share/fonts/wps-office/FZSSK.TTF",
		}
		for _, p := range candidates {
			data, err := os.ReadFile(p)
			if err != nil || len(data) == 0 {
				continue
			}
			ext := strings.ToLower(filepath.Ext(p))
			if ext == ".ttc" {
				if col, err := sfnt.ParseCollection(data); err == nil && col.NumFonts() > 0 {
					if f, err := col.Font(0); err == nil {
						cjkFontObj = f
						return
					}
				}
			} else {
				if f, err := sfnt.Parse(data); err == nil {
					cjkFontObj = f
					return
				}
			}
		}
	})
	return cjkFontObj
}

func parseHexColor(hexStr string) color.RGBA {
	s := strings.TrimPrefix(strings.TrimSpace(hexStr), "#")
	if len(s) == 3 {
		s = string([]byte{s[0], s[0], s[1], s[1], s[2], s[2]})
	}
	if len(s) != 6 {
		return color.RGBA{R: 255, G: 255, B: 255, A: 255}
	}
	r, err1 := strconv.ParseUint(s[0:2], 16, 8)
	g, err2 := strconv.ParseUint(s[2:4], 16, 8)
	b, err3 := strconv.ParseUint(s[4:6], 16, 8)
	if err1 != nil || err2 != nil || err3 != nil {
		return color.RGBA{R: 255, G: 255, B: 255, A: 255}
	}
	return color.RGBA{R: uint8(r), G: uint8(g), B: uint8(b), A: 255}
}

func rotateRGBA(src *image.RGBA, angleDeg float64) *image.RGBA {
	if math.Abs(angleDeg) < 0.5 {
		return src
	}
	rad := angleDeg * math.Pi / 180.0
	cosA := math.Cos(rad)
	sinA := math.Sin(rad)
	sw := src.Bounds().Dx()
	sh := src.Bounds().Dy()
	dw := int(math.Ceil(math.Abs(float64(sw)*cosA) + math.Abs(float64(sh)*sinA)))
	dh := int(math.Ceil(math.Abs(float64(sw)*sinA) + math.Abs(float64(sh)*cosA)))
	if dw <= 0 || dh <= 0 {
		return src
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	scx, scy := float64(sw)/2.0, float64(sh)/2.0
	dcx, dcy := float64(dw)/2.0, float64(dh)/2.0
	for y := 0; y < dh; y++ {
		dy := float64(y) - dcy
		for x := 0; x < dw; x++ {
			dx := float64(x) - dcx
			sx := int(math.Round(dx*cosA + dy*sinA + scx))
			sy := int(math.Round(-dx*sinA + dy*cosA + scy))
			if sx >= 0 && sx < sw && sy >= 0 && sy < sh {
				dst.SetRGBA(x, y, src.RGBAAt(sx, sy))
			}
		}
	}
	return dst
}

func buildWatermarkStamp(rule WallpaperWatermarkRule, text string, canvasW, canvasH int, logoImg image.Image) *image.RGBA {
	showLogo := (rule.Mode == "logo" || rule.Mode == "both") && logoImg != nil
	showText := (rule.Mode == "text" || rule.Mode == "both") && strings.TrimSpace(text) != ""
	if !showLogo && !showText {
		return nil
	}

	fontSize := math.Max(14, float64(canvasH)*rule.FontSizePct/100.0)
	var face font.Face
	if sf := loadSystemCJKFont(); sf != nil {
		if f, err := opentype.NewFace(sf, &opentype.FaceOptions{
			Size:    fontSize,
			DPI:     72,
			Hinting: font.HintingFull,
		}); err == nil {
			face = f
			defer f.Close()
		}
	}
	if face == nil {
		face = basicfont.Face7x13
	}

	var lines []string
	var maxLineW int
	lineH := int(math.Round(fontSize * 1.32))
	if showText {
		for _, raw := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
			trimmed := strings.TrimSpace(raw)
			if trimmed == "" {
				continue
			}
			lines = append(lines, trimmed)
			adv := font.MeasureString(face, trimmed).Ceil()
			if adv > maxLineW {
				maxLineW = adv
			}
		}
	}

	var logoW, logoH int
	var scaledLogo *image.RGBA
	if showLogo {
		lb := logoImg.Bounds()
		if lb.Dx() > 0 && lb.Dy() > 0 {
			logoW = int(math.Max(24, math.Round(float64(canvasW)*rule.LogoScalePct/100.0)))
			logoH = int(math.Max(16, math.Round(float64(logoW)*float64(lb.Dy())/float64(lb.Dx()))))
			scaledLogo = image.NewRGBA(image.Rect(0, 0, logoW, logoH))
			draw.CatmullRom.Scale(scaledLogo, scaledLogo.Bounds(), logoImg, lb, draw.Over, nil)
		}
	}

	pad := 16
	gap := 0
	if scaledLogo != nil && len(lines) > 0 {
		gap = int(math.Round(fontSize * 0.4))
	}
	unitW := maxLineW
	if logoW > unitW {
		unitW = logoW
	}
	unitH := logoH + gap + len(lines)*lineH
	if unitW <= 0 || unitH <= 0 {
		return nil
	}

	stamp := image.NewRGBA(image.Rect(0, 0, unitW+pad*2, unitH+pad*2))
	curY := pad
	if scaledLogo != nil {
		lx := (stamp.Bounds().Dx() - logoW) / 2
		draw.Draw(stamp, image.Rect(lx, curY, lx+logoW, curY+logoH), scaledLogo, image.Point{}, draw.Over)
		curY += logoH + gap
	}

	if len(lines) > 0 {
		fg := parseHexColor(rule.Color)
		shadow := color.RGBA{R: 0, G: 0, B: 0, A: 140}
		metrics := face.Metrics()
		ascent := metrics.Ascent.Ceil()
		shadowOff := int(math.Max(1, math.Round(fontSize*0.05)))
		for i, line := range lines {
			w := font.MeasureString(face, line).Ceil()
			x := (stamp.Bounds().Dx() - w) / 2
			baselineY := curY + i*lineH + ascent
			// Soft drop shadow
			ds := &font.Drawer{
				Dst:  stamp,
				Src:  image.NewUniform(shadow),
				Face: face,
				Dot:  fixed.P(x+shadowOff, baselineY+shadowOff),
			}
			ds.DrawString(line)
			// Foreground text
			d := &font.Drawer{
				Dst:  stamp,
				Src:  image.NewUniform(fg),
				Face: face,
				Dot:  fixed.P(x, baselineY),
			}
			d.DrawString(line)
		}
	}

	if math.Abs(rule.Angle) >= 0.5 {
		stamp = rotateRGBA(stamp, rule.Angle)
	}

	// Apply overall opacity to stamp alpha channel
	if rule.Opacity < 0.99 {
		alphaScale := math.Max(0.05, math.Min(1.0, rule.Opacity))
		pix := stamp.Pix
		for i := 0; i < len(pix); i += 4 {
			pix[i] = uint8(math.Round(float64(pix[i]) * alphaScale))
			pix[i+1] = uint8(math.Round(float64(pix[i+1]) * alphaScale))
			pix[i+2] = uint8(math.Round(float64(pix[i+2]) * alphaScale))
			pix[i+3] = uint8(math.Round(float64(pix[i+3]) * alphaScale))
		}
	}
	return stamp
}

// RenderWallpaperWithWatermark composites a resolved watermark rule onto baseBytes and returns PNG bytes.
func wallpaperDimensionsSupported(config image.Config) bool {
	return config.Width > 0 && config.Height > 0 &&
		config.Width <= 40_000_000/config.Height
}

func decodeWallpaperImage(data []byte) (image.Image, error) {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	if !wallpaperDimensionsSupported(config) {
		return nil, fmt.Errorf("图片分辨率超过 4000 万像素")
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	return decoded, err
}

func RenderWallpaperWithWatermark(baseBytes []byte, rule WallpaperWatermarkRule, resolvedText string, logoBytes []byte) ([]byte, error) {
	srcImg, err := decodeWallpaperImage(baseBytes)
	if err != nil {
		return nil, fmt.Errorf("解码基础壁纸失败: %w", err)
	}
	b := srcImg.Bounds()
	canvasW, canvasH := b.Dx(), b.Dy()
	dst := image.NewRGBA(image.Rect(0, 0, canvasW, canvasH))
	draw.Draw(dst, dst.Bounds(), srcImg, b.Min, draw.Src)

	var logoImg image.Image
	if rule.Mode == "logo" || rule.Mode == "both" {
		logoImg, err = decodeWallpaperImage(logoBytes)
		if err != nil {
			return nil, fmt.Errorf("解码水印标志失败: %w", err)
		}
	}

	stamp := buildWatermarkStamp(rule, resolvedText, canvasW, canvasH, logoImg)
	if stamp != nil {
		sw, sh := stamp.Bounds().Dx(), stamp.Bounds().Dy()
		if rule.Layout == "tile" {
			stepX := int(math.Max(float64(sw)+80, float64(canvasW)/(3.2/math.Max(0.8, rule.TileGap))))
			stepY := int(math.Max(float64(sh)+60, float64(canvasH)/(3.2/math.Max(0.8, rule.TileGap))))
			row := 0
			for y := stepY / 3; y < canvasH+sh; y += stepY {
				xOff := 0
				if row%2 == 1 {
					xOff = stepX / 2
				}
				for x := -sw/2 + xOff; x < canvasW+sw; x += stepX {
					r := image.Rect(x-sw/2, y-sh/2, x-sw/2+sw, y-sh/2+sh)
					draw.Draw(dst, r, stamp, image.Point{}, draw.Over)
				}
				row++
			}
		} else {
			cx := int(math.Round(float64(canvasW) * math.Max(0, math.Min(100, rule.XPct)) / 100.0))
			cy := int(math.Round(float64(canvasH) * math.Max(0, math.Min(100, rule.YPct)) / 100.0))
			r := image.Rect(cx-sw/2, cy-sh/2, cx-sw/2+sw, cy-sh/2+sh)
			draw.Draw(dst, r, stamp, image.Point{}, draw.Over)
		}
	}

	var out bytes.Buffer
	if err := png.Encode(&out, dst); err != nil {
		return nil, fmt.Errorf("编码水印壁纸失败: %w", err)
	}
	return out.Bytes(), nil
}
