//go:build !linux

package monitor

func platformCounters() (*uint64, *uint64, float64, bool) { return nil, nil, 0, false }
