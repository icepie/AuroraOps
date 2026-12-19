package monitor

import (
	"errors"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"
	"github.com/shirou/gopsutil/v4/process"
)

type cpuTicks struct {
	total float64
	idle  float64
}

type systemSample struct {
	hostname       string
	osName         string
	kernelVersion  string
	cpuModel       string
	cpuCores       int
	processCount   *int
	cpuTicks       *cpuTicks
	memTotal       *uint64
	memUsed        *uint64
	memAvailable   *uint64
	load1          *float64
	load5          *float64
	load15         *float64
	cgroupMemUsage *uint64
}

func platformCounters() (rss *uint64, limit *uint64, cpuSecs float64, cpuOK bool) {
	if proc, err := process.NewProcess(int32(os.Getpid())); err == nil {
		if mi, err := proc.MemoryInfo(); err == nil && mi != nil {
			v := mi.RSS
			rss = &v
		}
		if ts, err := proc.Times(); err == nil && ts != nil {
			total := ts.User + ts.System
			if !math.IsNaN(total) && !math.IsInf(total, 0) && total >= 0 {
				cpuSecs = total
				cpuOK = true
			}
		}
	}
	limit, _ = platformContainerMemory()
	return
}

func platformSystem(memLimit *uint64) systemSample {
	sys := systemSample{
		osName:   runtime.GOOS,
		cpuCores: runtime.NumCPU(),
	}

	if hi, err := host.Info(); err == nil && hi != nil {
		sys.hostname = strings.TrimSpace(hi.Hostname)
		if hi.Platform != "" {
			if hi.PlatformVersion != "" {
				sys.osName = strings.TrimSpace(hi.Platform + " " + hi.PlatformVersion)
			} else {
				sys.osName = strings.TrimSpace(hi.Platform)
			}
		} else if hi.OS != "" {
			sys.osName = strings.TrimSpace(hi.OS)
		}
		sys.kernelVersion = strings.TrimSpace(hi.KernelVersion)
		if hi.Procs > 0 {
			p := int(hi.Procs)
			sys.processCount = &p
		}
	}
	if sys.hostname == "" {
		if name, err := os.Hostname(); err == nil {
			sys.hostname = strings.TrimSpace(name)
		}
	}

	if infos, err := cpu.Info(); err == nil && len(infos) > 0 {
		for _, info := range infos {
			if model := strings.TrimSpace(info.ModelName); model != "" {
				sys.cpuModel = model
				break
			}
		}
	}

	if times, err := cpu.Times(false); err == nil && len(times) > 0 {
		t := times[0]
		total := t.User + t.System + t.Idle + t.Nice + t.Iowait + t.Irq + t.Softirq + t.Steal
		idle := t.Idle + t.Iowait
		if total > 0 && !math.IsNaN(total) && !math.IsInf(total, 0) {
			sys.cpuTicks = &cpuTicks{total: total, idle: idle}
		}
	}

	if vm, err := mem.VirtualMemory(); err == nil && vm != nil && vm.Total > 0 {
		total := vm.Total
		avail := vm.Available
		if avail > total {
			avail = total
		}
		used := vm.Used
		if used == 0 && avail < total {
			used = total - avail
		}
		if used > total {
			used = total
		}
		sys.memTotal = &total
		sys.memUsed = &used
		sys.memAvailable = &avail
	}

	// Container-aware memory override on Linux cgroup v2
	if memLimit != nil && *memLimit > 0 {
		if _, cur := platformContainerMemory(); cur != nil {
			sys.cgroupMemUsage = cur
			total := *memLimit
			used := *cur
			if used > total {
				used = total
			}
			avail := total - used
			sys.memTotal = &total
			sys.memUsed = &used
			sys.memAvailable = &avail
		}
	}

	if avg, err := load.Avg(); err == nil && avg != nil {
		if validLoad(avg.Load1) && validLoad(avg.Load5) && validLoad(avg.Load15) {
			// On Windows, gopsutil load.Avg() is unsupported or returns zeroed/error.
			if runtime.GOOS != "windows" || avg.Load1 > 0 || avg.Load5 > 0 || avg.Load15 > 0 {
				l1, l5, l15 := avg.Load1, avg.Load5, avg.Load15
				sys.load1, sys.load5, sys.load15 = &l1, &l5, &l15
			}
		}
	}

	if sys.processCount == nil {
		if pids, err := process.Pids(); err == nil {
			n := len(pids)
			sys.processCount = &n
		}
	}

	return sys
}

func validLoad(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0
}

// platformIO reports only aggregate network traffic and application filesystem
// capacity across Windows, Linux, and macOS; no mount path or interface names reach the API.
func platformIO(path string) (used, total, received, sent *uint64) {
	if resolved, ok := resolveExistingPath(path); ok {
		if du, err := disk.Usage(resolved); err == nil && du != nil && du.Total > 0 && du.Used <= du.Total {
			u, t := du.Used, du.Total
			used, total = &u, &t
		}
	}
	if counters, err := gnet.IOCounters(false); err == nil && len(counters) > 0 {
		rx, tx := counters[0].BytesRecv, counters[0].BytesSent
		received, sent = &rx, &tx
	}
	return
}

// resolveExistingPath walks up only on os.ErrNotExist (e.g. a not-yet-created releases directory).
// Invalid paths (e.g. NUL bytes or permission errors) return false without falling back.
func resolveExistingPath(path string) (string, bool) {
	if strings.ContainsRune(path, '\x00') {
		return "", false
	}
	cur := filepath.Clean(path)
	for depth := 0; depth < 16; depth++ {
		_, err := os.Stat(cur)
		if err == nil {
			return cur, true
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", false
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return "", false
		}
		cur = parent
	}
	return "", false
}
