package statuswire

import (
	"encoding/hex"
	"testing"
	"time"
)

func TestEncodeBinaryV1GoldenAndBounds(t *testing.T) {
	beforeEpoch := time.UnixMilli(-1).UTC()
	v, err := EncodeBinaryV1([]Row{{ID: 1}, {ID: 4294967297, Online: true, LastSeen: &beforeEpoch}})
	const golden = "4144533100020000000000000001000000000000000000000000010000000103ffffffffffffffff"
	if err != nil || hex.EncodeToString(v) != golden {
		t.Fatalf("invalid golden frame %x: %v", v, err)
	}
	v, err = EncodeBinaryV1(nil)
	if err != nil || hex.EncodeToString(v) != "414453310000" {
		t.Fatalf("invalid empty frame %x: %v", v, err)
	}
	tooLate := time.UnixMilli(maxExactMillis + 1)
	invalid := [][]Row{{{ID: 0}}, {{ID: maxSafeID + 1}}, {{ID: 1}, {ID: 1}}, {{ID: 1, LastSeen: &tooLate}}, make([]Row, MaxRows+1)}
	for i, rs := range invalid {
		if b, err := EncodeBinaryV1(rs); err == nil || b != nil {
			t.Fatalf("accepted invalid test %d", i)
		}
	}
}
