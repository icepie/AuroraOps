package ops

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestBuildWallpaperCommandWindowsUnderCmdLimit(t *testing.T) {
	url := "https://mt.niceaigc.cn:18443/admin/opsDevice/wallpaper/0123456789abcdef01234567.png?exp=1798019999&sig=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	cmd := buildWallpaperCommand(true, url, ".png", "fill")
	// Windows cmd.exe /C has a hard 8,191 character limit; keep a generous safety margin.
	if len(cmd) >= 7000 {
		t.Fatalf("Windows wallpaper command too long for cmd.exe: len=%d (limit 8191)", len(cmd))
	}
	const marker = "-EncodedCommand "
	idx := strings.Index(cmd, marker)
	if idx < 0 {
		t.Fatalf("expected -EncodedCommand in command")
	}
	raw, err := base64.StdEncoding.DecodeString(cmd[idx+len(marker):])
	if err != nil {
		t.Fatalf("decode base64: %v", err)
	}
	u16 := make([]uint16, len(raw)/2)
	for i := range u16 {
		u16[i] = binary.LittleEndian.Uint16(raw[i*2 : i*2+2])
	}
	decoded := string(utf16.Decode(u16))
	if strings.Contains(decoded, `\"user32.dll\"`) {
		t.Fatalf("PowerShell double-quoted string must not use backslash-escaped quotes")
	}
	if !strings.Contains(decoded, `""user32.dll""`) {
		t.Fatalf("expected doubled PowerShell quotes around user32.dll")
	}
	t.Logf("Windows wallpaper command length: %d chars", len(cmd))
}

func TestExtractCLIXMLError(t *testing.T) {
	raw := "#< CLIXML\r\n<Objs><S S=\"Error\">Download failed_x000D__x000A_</S><S S=\"Error\">At line:1</S></Objs>"
	got := extractCLIXMLError(raw)
	if got != "Download failed At line:1" {
		t.Fatalf("unexpected extracted CLIXML error: %q", got)
	}
}

func TestResolveWatermarkTextAndRender(t *testing.T) {
	dev := OpsDevice{
		ID:       7,
		Name:     "脉点电脑",
		Hostname: "md-pc",
		IP:       "192.168.200.178",
		OsName:   "Kylin V10 SP1",
	}
	got := ResolveWatermarkText("{deviceName} · 内部专用 ({ip})", dev, "研发部", "机房A")
	if got != "脉点电脑 · 内部专用 (192.168.200.178)" {
		t.Fatalf("unexpected resolved watermark text: %q", got)
	}

	// Render a tiny solid PNG with dynamic CJK text watermark
	base := image.NewRGBA(image.Rect(0, 0, 640, 360))
	for y := 0; y < 360; y++ {
		for x := 0; x < 640; x++ {
			base.SetRGBA(x, y, color.RGBA{R: 20, G: 40, B: 80, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, base); err != nil {
		t.Fatal(err)
	}

	rule := WallpaperWatermarkRule{
		Mode:        "text",
		Layout:      "single",
		XPct:        80,
		YPct:        85,
		Text:        got,
		FontSizePct: 4.0,
		Color:       "#ffffff",
		Opacity:     0.8,
		Angle:       -12,
	}
	outBytes, err := RenderWallpaperWithWatermark(buf.Bytes(), rule, got, nil)
	if err != nil {
		t.Fatalf("RenderWallpaperWithWatermark failed: %v", err)
	}
	if len(outBytes) == 0 {
		t.Fatalf("expected non-empty rendered PNG")
	}
	if _, _, err := image.Decode(bytes.NewReader(outBytes)); err != nil {
		t.Fatalf("rendered bytes are not a valid image: %v", err)
	}
}
