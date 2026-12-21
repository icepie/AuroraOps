package agentproto

import (
	"encoding/binary"
	"fmt"
	"io"
)

const (
	WireKindJSON   byte = 1
	WireKindBinary byte = 2
	WireKindPing   byte = 3
	WireKindPong   byte = 4
	WireKindClose  byte = 5

	MaxWirePayload = 16 * 1024 * 1024 // 16 MiB
)

// WireFrame is the RDev-compatible 5-byte length-prefixed framing envelope
// used over stream transports (TCP and KCP).
type WireFrame struct {
	Kind    byte
	Payload []byte
}

func ReadWireFrame(r io.Reader) (WireFrame, error) {
	return ReadWireFrameLimit(r, MaxWirePayload)
}

func ReadWireFrameLimit(r io.Reader, maxPayload uint32) (WireFrame, error) {
	if maxPayload == 0 || maxPayload > MaxWirePayload {
		maxPayload = MaxWirePayload
	}
	var hdr [5]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return WireFrame{}, err
	}
	n := binary.BigEndian.Uint32(hdr[1:])
	if n > maxPayload {
		return WireFrame{}, fmt.Errorf("wire frame payload too large: %d", n)
	}
	payload := make([]byte, int(n))
	if n > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return WireFrame{}, err
		}
	}
	return WireFrame{Kind: hdr[0], Payload: payload}, nil
}

func WriteWireFrame(w io.Writer, kind byte, payload []byte) error {
	if len(payload) > MaxWirePayload {
		return fmt.Errorf("wire frame payload too large: %d", len(payload))
	}
	var hdr [5]byte
	hdr[0] = kind
	binary.BigEndian.PutUint32(hdr[1:], uint32(len(payload)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	if len(payload) == 0 {
		return nil
	}
	_, err := w.Write(payload)
	return err
}
