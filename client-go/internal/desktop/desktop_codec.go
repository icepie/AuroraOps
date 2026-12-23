package desktop

import (
	"bytes"
	"image"
	"image/jpeg"

	h264 "github.com/oops1/go.264"
)

const (
	desktopFormatMJPEG = "mjpeg"
	desktopFormatH264  = "h264"
)

type desktopCodecInfo struct {
	Codec       string
	Description []byte
}

type desktopEncoder interface {
	Format() string
	Backend() string
	CodecInfo() desktopCodecInfo
	Encode(frame *image.RGBA, out *bytes.Buffer) error
	Close()
}

type mjpegEncoder struct{ quality int }

func (e *mjpegEncoder) Format() string              { return desktopFormatMJPEG }
func (e *mjpegEncoder) Backend() string             { return "jpeg" }
func (e *mjpegEncoder) CodecInfo() desktopCodecInfo { return desktopCodecInfo{} }
func (e *mjpegEncoder) Close()                      {}
func (e *mjpegEncoder) Encode(frame *image.RGBA, out *bytes.Buffer) error {
	q := e.quality
	if q < 1 {
		q = 75
	}
	return jpeg.Encode(out, frame, &jpeg.Options{Quality: q})
}

func desktopVideoCodecs() ([]string, []string) {
	return []string{desktopFormatH264, desktopFormatMJPEG}, h264.Backends()
}
