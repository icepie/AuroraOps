//go:build linux

package monitor

import (
	"errors"
	"io"
	"os"
	"path/filepath"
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

// platformIO reports only aggregate namespace traffic and the application
// filesystem capacity; no mount path or interface names reach the API.
func platformIO(path string) (used, total, received, sent *uint64) {
	fs, err := appFilesystem(path)
	if err == nil && fs.Bsize > 0 && fs.Blocks > 0 && fs.Bfree <= fs.Blocks {
		blockSize := uint64(fs.Bsize)
		if fs.Blocks <= ^uint64(0)/blockSize {
			all, consumed := fs.Blocks*blockSize, (fs.Blocks-fs.Bfree)*blockSize
			used, total = &consumed, &all
		}
	}
	// /proc/self/net/dev comes from this service's network namespace.
	if file, err := os.Open("/proc/self/net/dev"); err == nil {
		defer file.Close()
		const max = 256 << 10
		if content, err := io.ReadAll(io.LimitReader(file, max+1)); err == nil && len(content) <= max {
			received, sent = parseNetworkCounters(string(content))
		}
	}
	return
}

// The default releases directory may not exist yet. Only missing directories
// fall back to the nearest existing parent; permission/I/O errors stay unavailable.
func appFilesystem(path string) (fs syscall.Statfs_t, err error) {
	for path, depth := filepath.Clean(path), 0; depth < 16; depth++ {
		err = syscall.Statfs(path, &fs)
		if !errors.Is(err, syscall.ENOENT) {
			return
		}
		parent := filepath.Dir(path)
		if parent == path {
			return
		}
		path = parent
	}
	return
}

func parseNetworkCounters(input string) (received, sent *uint64) {
	lines := strings.Split(input, "\n")
	if len(lines) < 3 || !strings.Contains(lines[0], "Receive") || !strings.Contains(lines[0], "Transmit") {
		return nil, nil
	}
	var rx, tx uint64
	found := false
	for _, raw := range lines[2:] {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		colon := strings.LastIndexByte(raw, ':')
		if colon <= 0 {
			return nil, nil
		}
		fields := strings.Fields(raw[colon+1:])
		if len(fields) != 16 {
			return nil, nil
		}
		read, errRead := strconv.ParseUint(fields[0], 10, 64)
		wrote, errWrite := strconv.ParseUint(fields[8], 10, 64)
		if errRead != nil || errWrite != nil || read > ^uint64(0)-rx || wrote > ^uint64(0)-tx {
			return nil, nil
		}
		rx, tx = rx+read, tx+wrote
		found = true
	}
	if !found {
		return nil, nil
	}
	return &rx, &tx
}
