package gui

import (
	"bytes"
	"image"
	_ "image/png"
	"testing"
)

func TestEmbeddedOfficialBrandAndTrayIcons(t *testing.T) {
	for _, size := range []int{64, 128} {
		data := BrandMarkPNG(size)
		if len(data) == 0 {
			t.Fatalf("missing brand PNG for size %d", size)
		}
		img, format, err := image.Decode(bytes.NewReader(data))
		if err != nil || format != "png" {
			t.Fatalf("decode brand %d failed: format=%q err=%v", size, format, err)
		}
		b := img.Bounds()
		if b.Dx() != size || b.Dy() != size {
			t.Fatalf("brand %d expected %dx%d, got %dx%d", size, size, size, b.Dx(), b.Dy())
		}
		// Corner pixel must be transparent.
		_, _, _, a := img.At(0, 0).RGBA()
		if a != 0 {
			t.Fatalf("brand %d corner pixel expected transparent, got alpha=%d", size, a)
		}
	}

	for _, size := range []int{16, 24, 32, 48, 64} {
		for _, tc := range []struct {
			style    TrayIconStyle
			dark     bool
			wantTmpl bool
		}{
			{TrayStyleColor, false, false},
			{TrayStyleMono, false, true},
			{TrayStyleMono, true, true},
			{TrayStyleSystem, false, true},
			{TrayStyleSystem, true, true},
		} {
			data, tmpl := ResolveTrayIcon(tc.style, size, tc.dark)
			if len(data) == 0 || tmpl != tc.wantTmpl {
				t.Fatalf("tray style=%s size=%d dark=%v: len=%d tmpl=%v wantTmpl=%v",
					tc.style, size, tc.dark, len(data), tmpl, tc.wantTmpl)
			}
			img, format, err := image.Decode(bytes.NewReader(data))
			if err != nil || format != "png" {
				t.Fatalf("decode tray style=%s size=%d failed: %v", tc.style, size, err)
			}
			if img.Bounds().Dx() != size || img.Bounds().Dy() != size {
				t.Fatalf("tray size mismatch: got %dx%d want %dx%d", img.Bounds().Dx(), img.Bounds().Dy(), size, size)
			}
		}
	}
}
