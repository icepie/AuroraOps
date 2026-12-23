package desktop

import (
	"bytes"
	"image"
	"image/color"
	"testing"
)

func TestWeylusTunnelFrameRoundTrip(t *testing.T) {
	payload := []byte(`"GetCapturableList"`)
	pkt := encodeTunnelFrame(weylusFrameText, 42, payload)
	ft, sid, body, err := decodeTunnelFrame(pkt)
	if err != nil {
		t.Fatalf("decodeTunnelFrame failed: %v", err)
	}
	if ft != weylusFrameText || sid != 42 || string(body) != string(payload) {
		t.Fatalf("unexpected frame: type=%d sid=%d body=%q", ft, sid, body)
	}
}

func TestComputeEvenTargetSize(t *testing.T) {
	w, h := computeEvenTargetSize(1920, 1080, 1280, 720)
	if w != 1280 || h != 720 {
		t.Fatalf("expected 1280x720, got %dx%d", w, h)
	}
	w2, h2 := computeEvenTargetSize(1919, 1079, 0, 0)
	if w2%2 != 0 || h2%2 != 0 {
		t.Fatalf("expected even dimensions, got %dx%d", w2, h2)
	}
}

func TestGo264EncoderAndFMP4Muxer(t *testing.T) {
	enc := newDesktopEncoder(desktopFormatH264, "cpu", 160, 120, 75, 24)
	defer enc.Close()
	if enc.Format() != desktopFormatH264 {
		t.Fatalf("expected h264 format, got %s", enc.Format())
	}

	img := image.NewRGBA(image.Rect(0, 0, 160, 120))
	for y := 0; y < 120; y++ {
		for x := 0; x < 160; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x), G: uint8(y), B: 180, A: 255})
		}
	}

	var buf bytes.Buffer
	if err := enc.Encode(img, &buf); err != nil {
		t.Fatalf("Encode failed: %v", err)
	}
	if buf.Len() <= 1 {
		t.Fatalf("expected encoded H264 payload, got %d bytes", buf.Len())
	}
	info := enc.CodecInfo()
	if info.Codec == "" || len(info.Description) == 0 {
		t.Fatalf("expected avcC CodecInfo, got %+v", info)
	}
	initSeg := buildFMP4InitSegment(160, 120, info.Description)
	if !bytes.Contains(initSeg, []byte("ftyp")) || !bytes.Contains(initSeg, []byte("moov")) || !bytes.Contains(initSeg, []byte("avcC")) {
		t.Fatalf("invalid fMP4 init segment")
	}
	frag := buildFMP4Fragment(1, 0, 3750, buf.Bytes()[1:], buf.Bytes()[0] == 1)
	if !bytes.Contains(frag, []byte("moof")) || !bytes.Contains(frag, []byte("mdat")) {
		t.Fatalf("invalid fMP4 fragment")
	}
}
