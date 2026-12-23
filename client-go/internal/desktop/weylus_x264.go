package desktop

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"auroraops-client/internal/agentproto"
	"auroraops-client/internal/state"
	"github.com/gorilla/websocket"
	h264 "github.com/oops1/go.264"
)

const (
	weylusFrameOpen   byte = 1
	weylusFrameText   byte = 2
	weylusFrameBinary byte = 3
	weylusFrameClose  byte = 4
)

func encodeTunnelFrame(frameType byte, streamID uint64, payload []byte) []byte {
	buf := make([]byte, 9+len(payload))
	buf[0] = frameType
	binary.BigEndian.PutUint64(buf[1:9], streamID)
	copy(buf[9:], payload)
	return buf
}

func decodeTunnelFrame(data []byte) (byte, uint64, []byte, error) {
	if len(data) < 9 {
		return 0, 0, nil, fmt.Errorf("short weylus tunnel frame: %d bytes", len(data))
	}
	return data[0], binary.BigEndian.Uint64(data[1:9]), data[9:], nil
}

func buildWeylusWSURL(serverURL string) (string, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(serverURL), "/"))
	if err != nil {
		return "", err
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		u.Scheme = "wss"
	case "http":
		u.Scheme = "ws"
	case "ws", "wss":
	default:
		return "", fmt.Errorf("unsupported server scheme %q", u.Scheme)
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/api/v1/client/gpu-desktop-tunnel"
	u.RawQuery = ""
	return u.String(), nil
}

func buildWeylusTLSConfig(caCertPath string) (*tls.Config, error) {
	tlsCfg := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: false,
	}
	if strings.TrimSpace(caCertPath) != "" {
		pemData, err := os.ReadFile(strings.TrimSpace(caCertPath))
		if err != nil {
			return nil, err
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pemData) {
			return nil, errors.New("invalid PEM certificate in CA bundle")
		}
		tlsCfg.RootCAs = pool
	}
	return tlsCfg, nil
}

// RunWeylusX264Tunnel maintains a persistent WebSocket tunnel to /api/v1/client/gpu-desktop-tunnel
// using RDev's CGO go.264 (x264 / hardware) encoder and an in-process fMP4 MSE muxer.
func RunWeylusX264Tunnel(ctx context.Context, store *state.Store) {
	if store == nil {
		return
	}

	backoff := 2 * time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		st := store.Snapshot()
		if !st.Enrolled || strings.TrimSpace(st.ServerURL) == "" || strings.TrimSpace(st.DeviceCredential) == "" {
			select {
			case <-ctx.Done():
				return
			case <-time.After(2 * time.Second):
				continue
			}
		}

		err := serveWeylusTunnelOnce(ctx, st)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			slog.Debug("go264 desktop tunnel disconnected", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
			if backoff > 30*time.Second {
				backoff = 30 * time.Second
			}
		}
	}
}

type tunnelSender struct {
	mu   sync.Mutex
	conn *websocket.Conn
}

func (s *tunnelSender) sendFrame(frameType byte, streamID uint64, payload []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return s.conn.WriteMessage(websocket.BinaryMessage, encodeTunnelFrame(frameType, streamID, payload))
}

func (s *tunnelSender) sendJSON(streamID uint64, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return s.sendFrame(weylusFrameText, streamID, raw)
}

func serveWeylusTunnelOnce(ctx context.Context, st state.MachineState) error {
	wsURL, err := buildWeylusWSURL(st.ServerURL)
	if err != nil {
		return err
	}
	tlsCfg, err := buildWeylusTLSConfig(st.CACertPath)
	if err != nil {
		return err
	}
	dialer := websocket.Dialer{
		HandshakeTimeout: 8 * time.Second,
		TLSClientConfig:  tlsCfg,
	}
	headers := http.Header{}
	headers.Set("X-Device-UUID", st.DeviceUUID)
	headers.Set("Authorization", "Bearer "+st.DeviceCredential)

	conn, resp, err := dialer.DialContext(ctx, wsURL, headers)
	if err != nil {
		if resp != nil {
			return fmt.Errorf("dial %s: %w (HTTP %d)", wsURL, err, resp.StatusCode)
		}
		return err
	}
	defer conn.Close()
	conn.SetReadLimit(16 << 20)

	slog.Info("go264 x264 desktop tunnel connected", "endpoint", wsURL, "deviceId", st.DeviceID, "backends", h264.Backends())
	sender := &tunnelSender{conn: conn}

	streamsMu := sync.Mutex{}
	streams := make(map[uint64]*weylusStream)
	closeAll := func() {
		streamsMu.Lock()
		defer streamsMu.Unlock()
		for id, stream := range streams {
			stream.close()
			delete(streams, id)
		}
	}
	defer closeAll()

	connCtx, cancelConn := context.WithCancel(ctx)
	defer cancelConn()

	go func() {
		<-connCtx.Done()
		_ = conn.Close()
	}()

	for {
		msgType, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		if msgType != websocket.BinaryMessage {
			continue
		}
		frameType, streamID, payload, err := decodeTunnelFrame(data)
		if err != nil {
			continue
		}
		switch frameType {
		case weylusFrameOpen:
			streamsMu.Lock()
			if old, ok := streams[streamID]; ok {
				old.close()
			}
			streams[streamID] = newWeylusStream(connCtx, streamID, sender)
			streamsMu.Unlock()
		case weylusFrameText:
			streamsMu.Lock()
			stream := streams[streamID]
			streamsMu.Unlock()
			if stream != nil {
				stream.handleText(payload)
			}
		case weylusFrameClose:
			streamsMu.Lock()
			if stream, ok := streams[streamID]; ok {
				stream.close()
				delete(streams, streamID)
			}
			streamsMu.Unlock()
		}
	}
}

type weylusConfigReq struct {
	CapturableID    int    `json:"capturable_id"`
	MaxWidth        int    `json:"max_width"`
	MaxHeight       int    `json:"max_height"`
	FrameRate       int    `json:"frame_rate"`
	Encoder         string `json:"encoder"`
	PointerBackend  string `json:"pointer_backend"`
	KeyboardBackend string `json:"keyboard_backend"`
}

type weylusPointerPayload struct {
	EventType   string  `json:"event_type"`
	PointerID   int     `json:"pointer_id"`
	PointerType string  `json:"pointer_type"`
	Button      int     `json:"button"`
	Buttons     int     `json:"buttons"`
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
}

type weylusWheelPayload struct {
	DX int `json:"dx"`
	DY int `json:"dy"`
}

type weylusKeyboardPayload struct {
	EventType string `json:"event_type"`
	Code      string `json:"code"`
	Key       string `json:"key"`
	Alt       bool   `json:"alt"`
	Ctrl      bool   `json:"ctrl"`
	Shift     bool   `json:"shift"`
	Meta      bool   `json:"meta"`
}

type weylusStream struct {
	ctx      context.Context
	streamID uint64
	sender   *tunnelSender

	mu         sync.Mutex
	sources    []agentproto.DesktopSource
	capturer   Capturer
	input      Input
	bounds     image.Rectangle
	loopCancel context.CancelFunc
	paused     atomic.Bool
	closed     atomic.Bool
}

func newWeylusStream(ctx context.Context, streamID uint64, sender *tunnelSender) *weylusStream {
	return &weylusStream{
		ctx:      ctx,
		streamID: streamID,
		sender:   sender,
		sources:  Sources(),
	}
}

func (s *weylusStream) close() {
	if s.closed.Swap(true) {
		return
	}
	s.mu.Lock()
	if s.loopCancel != nil {
		s.loopCancel()
		s.loopCancel = nil
	}
	if s.capturer != nil {
		_ = s.capturer.Close()
		s.capturer = nil
	}
	if s.input != nil {
		_ = s.input.Close()
		s.input = nil
	}
	s.mu.Unlock()
}

func (s *weylusStream) handleText(payload []byte) {
	if s.closed.Load() {
		return
	}
	var strCmd string
	if err := json.Unmarshal(payload, &strCmd); err == nil {
		switch strCmd {
		case "GetCapturableList":
			s.sendCapabilities()
		case "PauseVideo":
			s.paused.Store(true)
		case "ResumeVideo":
			s.paused.Store(false)
		case "ReleaseKeyboard":
		}
		return
	}

	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(payload, &envelope); err != nil {
		return
	}
	if raw, ok := envelope["Config"]; ok {
		var cfg weylusConfigReq
		if err := json.Unmarshal(raw, &cfg); err == nil {
			s.applyConfig(cfg)
		}
		return
	}
	if raw, ok := envelope["PointerEvent"]; ok {
		var ev weylusPointerPayload
		if err := json.Unmarshal(raw, &ev); err == nil {
			s.applyPointer(ev)
		}
		return
	}
	if raw, ok := envelope["WheelEvent"]; ok {
		var ev weylusWheelPayload
		if err := json.Unmarshal(raw, &ev); err == nil {
			s.applyWheel(ev)
		}
		return
	}
	if raw, ok := envelope["KeyboardEvent"]; ok {
		var ev weylusKeyboardPayload
		if err := json.Unmarshal(raw, &ev); err == nil {
			s.applyKeyboard(ev)
		}
		return
	}
}

func (s *weylusStream) sendCapabilities() {
	s.mu.Lock()
	s.sources = Sources()
	names := make([]string, 0, len(s.sources))
	for _, src := range s.sources {
		label := strings.TrimSpace(src.Label)
		if label == "" {
			label = src.ID
		}
		if src.Width > 0 && src.Height > 0 {
			label = fmt.Sprintf("%s (%dx%d)", label, src.Width, src.Height)
		}
		names = append(names, label)
	}
	s.mu.Unlock()

	options := append([]string{"auto", "hardware", "cpu"}, h264.Backends()...)
	_ = s.sender.sendJSON(s.streamID, map[string]any{"CapturableList": names})
	_ = s.sender.sendJSON(s.streamID, map[string]any{
		"EncoderCapabilities": map[string]any{
			"options": options,
		},
	})
	_ = s.sender.sendJSON(s.streamID, map[string]any{
		"InputCapabilities": map[string]any{
			"pointerOptions":  []string{"auto"},
			"keyboardOptions": []string{"auto"},
		},
	})
}

func (s *weylusStream) applyConfig(cfg weylusConfigReq) {
	s.mu.Lock()
	if s.loopCancel != nil {
		s.loopCancel()
		s.loopCancel = nil
	}
	if s.capturer != nil {
		_ = s.capturer.Close()
		s.capturer = nil
	}
	if s.input != nil {
		_ = s.input.Close()
		s.input = nil
	}

	if len(s.sources) == 0 {
		s.sources = Sources()
	}
	sourceID := ""
	if cfg.CapturableID >= 0 && cfg.CapturableID < len(s.sources) {
		sourceID = s.sources[cfg.CapturableID].ID
	} else if len(s.sources) > 0 {
		sourceID = s.sources[0].ID
	}

	capImpl, err := OpenCapturer(sourceID)
	if err != nil {
		s.mu.Unlock()
		_ = s.sender.sendJSON(s.streamID, map[string]string{"Error": err.Error()})
		return
	}
	bounds := capImpl.Bounds()
	inImpl, inErr := OpenInput(cfg.PointerBackend)
	if inErr == nil && inImpl != nil {
		inImpl.SetBounds(bounds)
	}

	s.capturer = capImpl
	s.input = inImpl
	s.bounds = bounds
	loopCtx, loopCancel := context.WithCancel(s.ctx)
	s.loopCancel = loopCancel
	s.paused.Store(false)
	s.mu.Unlock()

	inputBackend := "none"
	if inImpl != nil {
		inputBackend = inImpl.Backend()
	}
	go s.runEncodeLoop(loopCtx, capImpl, cfg, inputBackend)
}

func (s *weylusStream) runEncodeLoop(ctx context.Context, capImpl Capturer, cfg weylusConfigReq, inputBackend string) {
	fps := cfg.FrameRate
	if fps <= 0 {
		fps = 24
	}
	if fps < 5 {
		fps = 5
	} else if fps > 60 {
		fps = 60
	}

	firstImg, err := capImpl.Capture()
	if err != nil {
		_ = s.sender.sendJSON(s.streamID, map[string]string{"Error": err.Error()})
		return
	}
	srcBounds := firstImg.Bounds()
	encW, encH := computeEvenTargetSize(srcBounds.Dx(), srcBounds.Dy(), cfg.MaxWidth, cfg.MaxHeight)

	encoder := newDesktopEncoder(desktopFormatH264, cfg.Encoder, encW, encH, 75, fps)
	defer encoder.Close()
	if encoder.Format() != desktopFormatH264 {
		_ = s.sender.sendJSON(s.streamID, map[string]string{"Error": "go.264 h264 encoder unavailable"})
		return
	}

	_ = s.sender.sendJSON(s.streamID, "NewVideo")
	_ = s.sender.sendJSON(s.streamID, "ConfigOk")
	_ = s.sender.sendJSON(s.streamID, map[string]any{
		"RuntimeStatus": map[string]string{
			"captureBackend":  "desktop-capture",
			"encoderBackend":  encoder.Backend(),
			"pointerBackend":  inputBackend,
			"keyboardBackend": inputBackend,
		},
	})

	var avccBuf bytes.Buffer
	var workRGBA *image.RGBA
	initSent := false
	var seq uint32 = 1
	var pts uint64
	frameDur := uint32(90000 / fps)
	if frameDur == 0 {
		frameDur = 3750
	}

	emitFrame := func(img image.Image) error {
		rgba := imageToTargetRGBA(img, encW, encH, &workRGBA)
		avccBuf.Reset()
		if err := encoder.Encode(rgba, &avccBuf); err != nil {
			return err
		}
		if avccBuf.Len() <= 1 {
			return nil
		}
		payload := avccBuf.Bytes()
		keyframe := payload[0] == 1
		sample := payload[1:]

		if !initSent {
			info := encoder.CodecInfo()
			if len(info.Description) == 0 {
				return nil
			}
			initSeg := buildFMP4InitSegment(uint32(encW), uint32(encH), info.Description)
			if err := s.sender.sendFrame(weylusFrameBinary, s.streamID, initSeg); err != nil {
				return err
			}
			initSent = true
		}

		frag := buildFMP4Fragment(seq, pts, frameDur, sample, keyframe)
		seq++
		pts += uint64(frameDur)
		return s.sender.sendFrame(weylusFrameBinary, s.streamID, frag)
	}

	if err := emitFrame(firstImg); err != nil {
		return
	}

	ticker := time.NewTicker(time.Second / time.Duration(fps))
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if s.paused.Load() {
				continue
			}
			img, cerr := capImpl.Capture()
			if cerr != nil {
				continue
			}
			if err := emitFrame(img); err != nil {
				return
			}
		}
	}
}

func computeEvenTargetSize(srcW, srcH, maxW, maxH int) (int, int) {
	if srcW <= 0 {
		srcW = 1280
	}
	if srcH <= 0 {
		srcH = 720
	}
	w, h := srcW, srcH
	if maxW > 0 && w > maxW {
		h = int(math.Round(float64(h) * float64(maxW) / float64(w)))
		w = maxW
	}
	if maxH > 0 && h > maxH {
		w = int(math.Round(float64(w) * float64(maxH) / float64(h)))
		h = maxH
	}
	w = w &^ 1
	h = h &^ 1
	if w < 2 {
		w = 2
	}
	if h < 2 {
		h = 2
	}
	return w, h
}

func imageToTargetRGBA(src image.Image, dstW, dstH int, scratch **image.RGBA) *image.RGBA {
	b := src.Bounds()
	srcW := b.Dx()
	srcH := b.Dy()
	if rgba, ok := src.(*image.RGBA); ok && srcW == dstW && srcH == dstH {
		return rgba
	}
	dst := reusableDesktopRGBA(*scratch, dstW, dstH)
	*scratch = dst
	if srcW <= 0 || srcH <= 0 {
		return dst
	}
	if rgba, ok := src.(*image.RGBA); ok {
		for y := 0; y < dstH; y++ {
			sy := b.Min.Y + (y*srcH)/dstH
			dstRow := y * dst.Stride
			for x := 0; x < dstW; x++ {
				sx := b.Min.X + (x*srcW)/dstW
				soff := rgba.PixOffset(sx, sy)
				doff := dstRow + x*4
				copy(dst.Pix[doff:doff+4], rgba.Pix[soff:soff+4])
			}
		}
		return dst
	}
	for y := 0; y < dstH; y++ {
		sy := b.Min.Y + (y*srcH)/dstH
		dstRow := y * dst.Stride
		for x := 0; x < dstW; x++ {
			sx := b.Min.X + (x*srcW)/dstW
			r, g, bl, a := src.At(sx, sy).RGBA()
			doff := dstRow + x*4
			dst.Pix[doff] = byte(r >> 8)
			dst.Pix[doff+1] = byte(g >> 8)
			dst.Pix[doff+2] = byte(bl >> 8)
			dst.Pix[doff+3] = byte(a >> 8)
		}
	}
	return dst
}

func mp4Box(boxType string, payload ...[]byte) []byte {
	size := 8
	for _, p := range payload {
		size += len(p)
	}
	out := make([]byte, 8, size)
	binary.BigEndian.PutUint32(out[0:4], uint32(size))
	copy(out[4:8], boxType)
	for _, p := range payload {
		out = append(out, p...)
	}
	return out
}

func mp4FullBox(boxType string, version byte, flags uint32, payload ...[]byte) []byte {
	hdr := [4]byte{version, byte(flags >> 16), byte(flags >> 8), byte(flags)}
	all := make([][]byte, 0, 1+len(payload))
	all = append(all, hdr[:])
	all = append(all, payload...)
	return mp4Box(boxType, all...)
}

func buildFMP4InitSegment(width, height uint32, avcC []byte) []byte {
	ftyp := mp4Box("ftyp",
		[]byte("isom"),
		[]byte{0, 0, 2, 0},
		[]byte("isomiso6mp41"),
	)

	mvhdBody := make([]byte, 96)
	binary.BigEndian.PutUint32(mvhdBody[8:12], 90000) // timescale
	binary.BigEndian.PutUint32(mvhdBody[24:28], 0x00010000)
	binary.BigEndian.PutUint16(mvhdBody[28:30], 0x0100)
	binary.BigEndian.PutUint32(mvhdBody[40:44], 0x00010000)
	binary.BigEndian.PutUint32(mvhdBody[56:60], 0x00010000)
	binary.BigEndian.PutUint32(mvhdBody[72:76], 0x40000000)
	binary.BigEndian.PutUint32(mvhdBody[92:96], 2) // next_track_ID
	mvhd := mp4FullBox("mvhd", 0, 0, mvhdBody)

	tkhdBody := make([]byte, 80)
	binary.BigEndian.PutUint32(tkhdBody[8:12], 1) // track_ID
	binary.BigEndian.PutUint32(tkhdBody[36:40], 0x00010000)
	binary.BigEndian.PutUint32(tkhdBody[52:56], 0x00010000)
	binary.BigEndian.PutUint32(tkhdBody[68:72], 0x40000000)
	binary.BigEndian.PutUint32(tkhdBody[72:76], width<<16)
	binary.BigEndian.PutUint32(tkhdBody[76:80], height<<16)
	tkhd := mp4FullBox("tkhd", 0, 3, tkhdBody)

	mdhdBody := make([]byte, 20)
	binary.BigEndian.PutUint32(mdhdBody[8:12], 90000)
	binary.BigEndian.PutUint16(mdhdBody[16:18], 0x55c4)
	mdhd := mp4FullBox("mdhd", 0, 0, mdhdBody)

	hdlrBody := make([]byte, 20)
	copy(hdlrBody[4:8], "vide")
	hdlr := mp4FullBox("hdlr", 0, 0, hdlrBody, []byte("VideoHandler\x00"))

	vmhd := mp4FullBox("vmhd", 0, 1, make([]byte, 8))
	dref := mp4FullBox("dref", 0, 0, []byte{0, 0, 0, 1}, mp4FullBox("url ", 0, 1))
	dinf := mp4Box("dinf", dref)

	avc1Body := make([]byte, 78)
	binary.BigEndian.PutUint16(avc1Body[6:8], 1)
	binary.BigEndian.PutUint16(avc1Body[24:26], uint16(width))
	binary.BigEndian.PutUint16(avc1Body[26:28], uint16(height))
	binary.BigEndian.PutUint32(avc1Body[28:32], 0x00480000)
	binary.BigEndian.PutUint32(avc1Body[32:36], 0x00480000)
	binary.BigEndian.PutUint16(avc1Body[40:42], 1)
	binary.BigEndian.PutUint16(avc1Body[74:76], 24)
	binary.BigEndian.PutUint16(avc1Body[76:78], 0xffff)
	avc1 := mp4Box("avc1", avc1Body, mp4Box("avcC", avcC))

	stsd := mp4FullBox("stsd", 0, 0, []byte{0, 0, 0, 1}, avc1)
	stts := mp4FullBox("stts", 0, 0, make([]byte, 4))
	stsc := mp4FullBox("stsc", 0, 0, make([]byte, 4))
	stsz := mp4FullBox("stsz", 0, 0, make([]byte, 8))
	stco := mp4FullBox("stco", 0, 0, make([]byte, 4))
	stbl := mp4Box("stbl", stsd, stts, stsc, stsz, stco)

	minf := mp4Box("minf", vmhd, dinf, stbl)
	mdia := mp4Box("mdia", mdhd, hdlr, minf)
	trak := mp4Box("trak", tkhd, mdia)

	trexBody := make([]byte, 20)
	binary.BigEndian.PutUint32(trexBody[0:4], 1)
	binary.BigEndian.PutUint32(trexBody[4:8], 1)
	mvex := mp4Box("mvex", mp4FullBox("trex", 0, 0, trexBody))

	moov := mp4Box("moov", mvhd, trak, mvex)
	out := make([]byte, 0, len(ftyp)+len(moov))
	out = append(out, ftyp...)
	out = append(out, moov...)
	return out
}

func buildFMP4Fragment(seq uint32, baseDecodeTime uint64, duration uint32, sampleData []byte, keyframe bool) []byte {
	mfhdBody := make([]byte, 4)
	binary.BigEndian.PutUint32(mfhdBody, seq)
	mfhd := mp4FullBox("mfhd", 0, 0, mfhdBody)

	tfhdBody := make([]byte, 4)
	binary.BigEndian.PutUint32(tfhdBody, 1)
	tfhd := mp4FullBox("tfhd", 0, 0x020000, tfhdBody)

	tfdtBody := make([]byte, 8)
	binary.BigEndian.PutUint64(tfdtBody, baseDecodeTime)
	tfdt := mp4FullBox("tfdt", 1, 0, tfdtBody)

	sampleFlags := uint32(0x01010000)
	if keyframe {
		sampleFlags = 0x02000000
	}
	trunBody := make([]byte, 20)
	binary.BigEndian.PutUint32(trunBody[0:4], 1)        // sample_count
	binary.BigEndian.PutUint32(trunBody[8:12], duration) // sample_duration
	binary.BigEndian.PutUint32(trunBody[12:16], uint32(len(sampleData)))
	binary.BigEndian.PutUint32(trunBody[16:20], sampleFlags)

	trun := mp4FullBox("trun", 0, 0x000701, trunBody)
	traf := mp4Box("traf", tfhd, tfdt, trun)
	moof := mp4Box("moof", mfhd, traf)

	// Patch trun data_offset (relative to start of moof, pointing to mdat payload = len(moof)+8).
	dataOffset := uint32(len(moof) + 8)
	binary.BigEndian.PutUint32(moof[len(moof)-16:len(moof)-12], dataOffset)

	mdat := mp4Box("mdat", sampleData)
	out := make([]byte, 0, len(moof)+len(mdat))
	out = append(out, moof...)
	out = append(out, mdat...)
	return out
}

func weylusButtonToDesktopButton(bit int) int {
	switch bit {
	case 1:
		return 0
	case 2:
		return 2
	case 4:
		return 1
	case 8:
		return 3
	case 16:
		return 4
	case 32:
		return 5
	default:
		return 0
	}
}

func (s *weylusStream) applyPointer(ev weylusPointerPayload) {
	s.mu.Lock()
	in := s.input
	bounds := s.bounds
	s.mu.Unlock()
	if in == nil {
		return
	}
	evType := ""
	switch ev.EventType {
	case "pointerdown":
		evType = "mouse_down"
	case "pointerup", "pointercancel":
		evType = "mouse_up"
	case "pointermove":
		evType = "mouse_move"
	default:
		return
	}
	x := bounds.Min.X + int(math.Round(math.Max(0, math.Min(1, ev.X))*float64(max(1, bounds.Dx()-1))))
	y := bounds.Min.Y + int(math.Round(math.Max(0, math.Min(1, ev.Y))*float64(max(1, bounds.Dy()-1))))
	_ = in.Apply(InputEvent{
		Type:   evType,
		X:      x,
		Y:      y,
		Button: weylusButtonToDesktopButton(ev.Button),
	})
}

func (s *weylusStream) applyWheel(ev weylusWheelPayload) {
	s.mu.Lock()
	in := s.input
	s.mu.Unlock()
	if in == nil {
		return
	}
	_ = in.Apply(InputEvent{
		Type:   "wheel",
		DeltaX: ev.DX,
		DeltaY: -ev.DY,
	})
}

func (s *weylusStream) applyKeyboard(ev weylusKeyboardPayload) {
	s.mu.Lock()
	in := s.input
	s.mu.Unlock()
	if in == nil {
		return
	}
	evType := "key_down"
	if ev.EventType == "up" {
		evType = "key_up"
	}
	_ = in.Apply(InputEvent{
		Type:     evType,
		Key:      ev.Key,
		Code:     ev.Code,
		CtrlKey:  ev.Ctrl,
		AltKey:   ev.Alt,
		ShiftKey: ev.Shift,
		MetaKey:  ev.Meta,
	})
}
