//go:build darwin

package inventory

import (
	"bytes"
	"fmt"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

func Collect(opts CollectOptions) Snapshot {
	now := time.Now().UTC().Format(time.RFC3339)
	snapID := strings.TrimSpace(opts.SnapshotID)
	if snapID == "" {
		snapID = uuid.NewString()
	}
	trigger := strings.TrimSpace(opts.Trigger)
	if trigger == "" {
		trigger = "manual"
	}

	sections := Sections{
		OS:     collectDarwinOS(now),
		CPU:    collectDarwinCPU(now),
		Memory: collectDarwinMemory(now),
		Disks:  collectDarwinDisks(now),
		GPUs:   collectHostGPUs(now),
	}
	return Snapshot{
		SchemaVersion: SchemaVersion,
		SnapshotID:    snapID,
		CollectedAt:   now,
		Trigger:       trigger,
		Completeness:  computeCompleteness(sections),
		ClientCore:    opts.ClientCore,
		ClientGUI:     opts.ClientGUI,
		ClientVersion: opts.ClientVersion,
		Sections:      sections,
	}
}

func runDarwinCmd(name string, args ...string) string {
	out, err := exec.Command(name, args...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func collectDarwinOS(now string) Section[OSInfo] {
	prodName := runDarwinCmd("sw_vers", "-productName")
	prodVer := runDarwinCmd("sw_vers", "-productVersion")
	kernel := runDarwinCmd("sysctl", "-n", "kern.osrelease")
	model := runDarwinCmd("sysctl", "-n", "hw.model")
	osName := strings.TrimSpace(prodName + " " + prodVer)
	if osName == "" {
		osName = "macOS"
	}
	info := OSInfo{
		OSName:          osName,
		OSID:            "darwin",
		Version:         prodVer,
		KernelVersion:   kernel,
		Architecture:    runtime.GOARCH,
		Platform:        "darwin",
		HostModel:       model,
		HostModelSource: "darwin:sysctl",
	}
	return Section[OSInfo]{
		Quality:    QualityObserved,
		Source:     "darwin:sw_vers+sysctl",
		ObservedAt: now,
		Value:      &info,
	}
}

func collectDarwinCPU(now string) Section[CPUInfo] {
	brand := runDarwinCmd("sysctl", "-n", "machdep.cpu.brand_string")
	if brand == "" {
		brand = runDarwinCmd("sysctl", "-n", "hw.model")
	}
	phys, _ := strconv.Atoi(runDarwinCmd("sysctl", "-n", "hw.physicalcpu"))
	logical, _ := strconv.Atoi(runDarwinCmd("sysctl", "-n", "hw.logicalcpu"))
	if logical <= 0 {
		logical = runtime.NumCPU()
	}
	if phys <= 0 {
		phys = logical
	}
	var maxMHz uint64
	if hz, err := strconv.ParseUint(runDarwinCmd("sysctl", "-n", "hw.cpufrequency_max"), 10, 64); err == nil && hz > 0 {
		maxMHz = hz / 1_000_000
	}
	vendor := ""
	if strings.Contains(strings.ToLower(brand), "apple") {
		vendor = "Apple"
	} else if strings.Contains(strings.ToLower(brand), "intel") {
		vendor = "Intel"
	}
	info := CPUInfo{
		ModelName:     brand,
		Vendor:        vendor,
		Architecture:  runtime.GOARCH,
		Sockets:       1,
		PhysicalCores: phys,
		LogicalCores:  logical,
		MaxFreqMHz:    maxMHz,
	}
	return Section[CPUInfo]{
		Quality:    QualityObserved,
		Source:     "darwin:sysctl",
		ObservedAt: now,
		Value:      &info,
	}
}

func collectDarwinMemory(now string) Section[MemoryInfo] {
	memRaw := runDarwinCmd("sysctl", "-n", "hw.memsize")
	memBytes, err := strconv.ParseUint(memRaw, 10, 64)
	if err != nil || memBytes == 0 {
		return Section[MemoryInfo]{
			Quality:    QualityTransientError,
			Source:     "darwin:sysctl",
			ObservedAt: now,
			Error:      "unable to read hw.memsize",
		}
	}
	osBytes := memBytes
	physBytes := memBytes
	info := MemoryInfo{
		OSVisibleBytes:         &osBytes,
		OSVisibleSource:        "darwin:sysctl_hw_memsize",
		OSVisibleQuality:       QualityObserved,
		PhysicalInstalledBytes: &physBytes,
		PhysicalSource:         "darwin:sysctl_hw_memsize",
		PhysicalQuality:        QualityObserved,
	}
	return Section[MemoryInfo]{
		Quality:    QualityObserved,
		Source:     "darwin:sysctl",
		ObservedAt: now,
		Value:      &info,
	}
}

func collectDarwinDisks(now string) Section[[]DiskInfo] {
	listOut := runDarwinCmd("diskutil", "list", "physical")
	if listOut == "" {
		return Section[[]DiskInfo]{
			Quality:    QualityTransientError,
			Source:     "darwin:diskutil",
			ObservedAt: now,
			Error:      "diskutil list physical returned empty output",
		}
	}
	var disks []DiskInfo
	seen := map[string]bool{}
	for _, line := range strings.Split(listOut, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "/dev/disk") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		devPath := fields[0]
		if seen[devPath] {
			continue
		}
		seen[devPath] = true
		infoOut, err := exec.Command("diskutil", "info", devPath).Output()
		if err != nil {
			continue
		}
		d := parseDarwinDiskutilInfo(devPath, infoOut)
		if d.CapacityBytes > 0 {
			disks = append(disks, d)
		}
	}
	return Section[[]DiskInfo]{
		Quality:    QualityObserved,
		Source:     "darwin:diskutil",
		ObservedAt: now,
		Value:      &disks,
	}
}

func parseDarwinDiskutilInfo(devPath string, raw []byte) DiskInfo {
	devName := strings.TrimPrefix(devPath, "/dev/")
	d := DiskInfo{
		DiskKey:    "darwin:" + devName,
		DeviceName: devName,
		Source:     "darwin:diskutil",
		Quality:    QualityObserved,
	}
	for _, line := range bytes.Split(raw, []byte("\n")) {
		parts := strings.SplitN(string(line), ":", 2)
		if len(parts) != 2 {
			continue
		}
		k := strings.TrimSpace(parts[0])
		v := strings.TrimSpace(parts[1])
		switch k {
		case "Device / Media Name":
			d.Model = v
		case "Protocol":
			d.BusType = v
		case "Solid State":
			if strings.EqualFold(v, "Yes") {
				d.MediaType = "SSD"
			} else if strings.EqualFold(v, "No") {
				d.MediaType = "HDD"
			}
		case "Disk Size":
			// Example: "500.3 GB (500277792768 Bytes) (exactly ...)"
			if i := strings.Index(v, "("); i >= 0 {
				rest := v[i+1:]
				if sp := strings.Index(rest, " "); sp > 0 {
					if n, err := strconv.ParseUint(rest[:sp], 10, 64); err == nil {
						d.CapacityBytes = n
					}
				}
			}
		case "Virtual":
			if strings.EqualFold(v, "Yes") {
				d.IsVirtual = true
			}
		}
	}
	if d.Model == "" {
		d.Model = fmt.Sprintf("macOS Disk %s", devName)
	}
	return d
}
