//go:build linux

package monitor

import (
	"os"
	"strconv"
	"strings"
)

func platformContainerMemory() (limit, current *uint64) {
	if data, err := os.ReadFile("/sys/fs/cgroup/memory.max"); err == nil {
		if n, err := strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64); err == nil && n > 0 && n < 1<<60 {
			limit = &n
		}
	}
	if data, err := os.ReadFile("/sys/fs/cgroup/memory.current"); err == nil {
		if cur, err := strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64); err == nil {
			current = &cur
		}
	}
	return limit, current
}
