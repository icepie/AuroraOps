// Package statuswire encodes the minimal read-only device status projection.
package statuswire

import (
	"encoding/binary"
	"errors"
	"time"
)

const (
	BinaryProtocol = "aurora-device-status.v1"
	MaxRows        = 100
	headerSize     = 6
	rowSize        = 17
	maxSafeID      = 1<<53 - 1
	maxExactMillis = 8_640_000_000_000_000
)

type Row struct {
	ID       uint64     `json:"id"`
	Online   bool       `json:"online"`
	LastSeen *time.Time `json:"lastSeen"`
}

// EncodeBinaryV1 returns ADS1, a big-endian uint16 count, followed by each row's
// big-endian uint64 ID, uint8 flags, and big-endian int64 Unix UTC milliseconds.
// Flag 0 denotes online; flag 1 denotes presence of last-seen. Remaining bits
// are zero. Missing time has the canonical all-zero eight-byte representation.
func EncodeBinaryV1(rows []Row) ([]byte, error) {
	if len(rows) > MaxRows {
		return nil, errors.New("too many device status rows")
	}
	out := make([]byte, headerSize+rowSize*len(rows))
	copy(out, "ADS1")
	binary.BigEndian.PutUint16(out[4:6], uint16(len(rows)))
	seen := make(map[uint64]bool, len(rows))
	for i, r := range rows {
		if r.ID == 0 || r.ID > maxSafeID || seen[r.ID] {
			return nil, errors.New("invalid or duplicate device status ID")
		}
		seen[r.ID] = true
		offset := headerSize + rowSize*i
		binary.BigEndian.PutUint64(out[offset:offset+8], r.ID)
		if r.Online {
			out[offset+8] = 1
		}
		if r.LastSeen != nil {
			if r.LastSeen.Year() < -271821 || r.LastSeen.Year() > 275760 {
				return nil, errors.New("device status timestamp out of range")
			}
			millis := r.LastSeen.UnixMilli()
			if millis < -maxExactMillis || millis > maxExactMillis {
				return nil, errors.New("device status timestamp out of range")
			}
			out[offset+8] |= 2
			binary.BigEndian.PutUint64(out[offset+9:offset+17], uint64(millis))
		}
	}
	return out, nil
}
