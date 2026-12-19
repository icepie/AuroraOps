//go:build linux

package monitor

import (
	"os"
	"strconv"
	"strings"
	"syscall"
)

func platformCounters() (rss *uint64, limit *uint64, cpu float64, cpuOK bool) {
	// Read only this process and only the current mount namespace's memory cap.
	// Never traverse cgroups or inspect host-wide resource/process/network data.
	if status, err := os.ReadFile("/proc/self/status"); err == nil {
		for _, line := range strings.Split(string(status), "\n") {
			if value, ok := strings.CutPrefix(line, "VmRSS:"); ok {
				words := strings.Fields(value)
				if len(words) >= 2 && words[1] == "kB" {
					if kb, err := strconv.ParseUint(words[0], 10, 64); err == nil && kb <= ^uint64(0)/1024 {
						bytes := kb * 1024
						rss = &bytes
					}
				}
				break
			}
		}
	}
	if data, err := os.ReadFile("/sys/fs/cgroup/memory.max"); err == nil {
		if n, err := strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64); err == nil && n > 0 && n < 1<<60 {
			limit = &n
		}
	}
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err == nil {
		cpu = float64(usage.Utime.Sec) + float64(usage.Stime.Sec) +
			(float64(usage.Utime.Usec)+float64(usage.Stime.Usec))/1e6
		cpuOK = true
	}
	return
}
