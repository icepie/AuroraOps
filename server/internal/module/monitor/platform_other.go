//go:build !linux

package monitor

func platformContainerMemory() (limit, current *uint64) {
	return nil, nil
}
