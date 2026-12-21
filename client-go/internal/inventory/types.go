package inventory

import (
	"strings"
)

const (
	SchemaVersion = 1

	QualityObserved         = "observed"
	QualityPermissionDenied = "permission_denied"
	QualityUnsupported      = "unsupported"
	QualitySourceConflict   = "source_conflict"
	QualityTransientError   = "transient_error"

	CompletenessComplete = "complete"
	CompletenessPartial  = "partial"
	CompletenessFailed   = "failed"
)

// Snapshot is the shared hardware & OS inventory payload across Go/MyGo,
// Rust/CPUI, and the AuroraOps Go server. It is strictly decoupled from
// real-time performance telemetry (no CPU %, memory usage %, or I/O rates).
type Snapshot struct {
	SchemaVersion int      `json:"schemaVersion"`
	SnapshotID    string   `json:"snapshotId"`
	CollectedAt   string   `json:"collectedAt"`
	Trigger       string   `json:"trigger"`
	Completeness  string   `json:"completeness"`
	ClientCore    string   `json:"clientCore"`
	ClientGUI     string   `json:"clientGui"`
	ClientVersion string   `json:"clientVersion"`
	Sections      Sections `json:"sections"`
}

type Sections struct {
	OS     Section[OSInfo]     `json:"os"`
	CPU    Section[CPUInfo]    `json:"cpu"`
	Memory Section[MemoryInfo] `json:"memory"`
	Disks  Section[[]DiskInfo] `json:"disks"`
	GPUs   Section[[]GPUInfo]  `json:"gpus,omitempty"`
}

type GPUInfo struct {
	GPUKey      string `json:"gpuKey"`
	Name        string `json:"name"`
	Vendor      string `json:"vendor,omitempty"`
	MemoryBytes uint64 `json:"memoryBytes,omitempty"`
	Cores       int    `json:"cores,omitempty"`
	Source      string `json:"source"`
	Quality     string `json:"quality"`
}

type Section[T any] struct {
	Quality    string `json:"quality"`
	Source     string `json:"source"`
	ObservedAt string `json:"observedAt"`
	Error      string `json:"error,omitempty"`
	Value      *T     `json:"value,omitempty"`
}

type OSInfo struct {
	OSName          string `json:"osName"`
	OSID            string `json:"osId,omitempty"`
	Version         string `json:"version,omitempty"`
	KernelVersion   string `json:"kernelVersion,omitempty"`
	Architecture    string `json:"architecture"`
	Platform        string `json:"platform"`
	HostModel       string `json:"hostModel,omitempty"`
	HostModelSource string `json:"hostModelSource,omitempty"`
	InContainer     bool   `json:"inContainer"`
}

type CPUInfo struct {
	ModelName     string `json:"modelName"`
	Vendor        string `json:"vendor,omitempty"`
	Architecture  string `json:"architecture"`
	Sockets       int    `json:"sockets"`
	PhysicalCores int    `json:"physicalCores"`
	LogicalCores  int    `json:"logicalCores"`
	MaxFreqMHz    uint64 `json:"maxFreqMHz,omitempty"`
}

// MemoryInfo keeps OS-visible capacity strictly separate from physical DIMM
// installed capacity so kernel-visible memory never impersonates physical RAM.
type MemoryInfo struct {
	OSVisibleBytes         *uint64        `json:"osVisibleBytes,omitempty"`
	OSVisibleSource        string         `json:"osVisibleSource,omitempty"`
	OSVisibleQuality       string         `json:"osVisibleQuality"`
	OSVisibleError         string         `json:"osVisibleError,omitempty"`
	PhysicalInstalledBytes *uint64        `json:"physicalInstalledBytes,omitempty"`
	PhysicalSource         string         `json:"physicalSource,omitempty"`
	PhysicalQuality        string         `json:"physicalQuality"`
	PhysicalError          string         `json:"physicalError,omitempty"`
	Modules                []MemoryModule `json:"modules"`
}

type MemoryModule struct {
	SlotKey       string `json:"slotKey"`
	CapacityBytes uint64 `json:"capacityBytes"`
	MemoryType    string `json:"memoryType,omitempty"`
	SpeedMTs      uint32 `json:"speedMTs,omitempty"`
	Manufacturer  string `json:"manufacturer,omitempty"`
	PartNumber    string `json:"partNumber,omitempty"`
	SerialNo      string `json:"serialNo,omitempty"`
	Source        string `json:"source"`
	Quality       string `json:"quality"`
}

// DiskInfo represents a physical (or clearly marked virtual) whole-disk block
// device. Partitions (sda1, nvme0n1p1) and pseudo-devices (loop, dm, zram) are
// excluded by design.
type DiskInfo struct {
	DiskKey       string `json:"diskKey"`
	DeviceName    string `json:"deviceName"`
	Model         string `json:"model,omitempty"`
	Vendor        string `json:"vendor,omitempty"`
	BusType       string `json:"busType,omitempty"`
	MediaType     string `json:"mediaType,omitempty"`
	CapacityBytes uint64 `json:"capacityBytes"`
	SerialNo      string `json:"serialNo,omitempty"`
	WWN           string `json:"wwn,omitempty"`
	IsVirtual     bool   `json:"isVirtual"`
	Source        string `json:"source"`
	Quality       string `json:"quality"`
}

// CollectOptions configures a single inventory collection pass.
type CollectOptions struct {
	SnapshotID     string
	Trigger        string
	ClientCore     string
	ClientGUI      string
	ClientVersion  string
	IncludeSerials bool // controlled by organization setting; default false unless requested
}

// SanitizeFirmwareString strips NULs and rejects placeholder firmware strings
// ("To Be Filled By O.E.M.", "Default string", all-zeroes, etc.).
func SanitizeFirmwareString(raw string) string {
	s := strings.TrimSpace(strings.ReplaceAll(raw, "\x00", ""))
	if s == "" {
		return ""
	}
	lower := strings.ToLower(s)
	switch lower {
	case "none", "unknown", "not specified", "n/a", "na", "empty", "null",
		"system product name", "system manufacturer", "system serial number",
		"base board serial number", "chassis serial number", "default string",
		"no dimm", "not present", "not available", "undefined", "0", "00000000", "ffffffff":
		return ""
	}
	if strings.Contains(lower, "to be filled") || strings.Contains(lower, "default string") {
		return ""
	}
	allZeroOrF := true
	for _, r := range lower {
		if r != '0' && r != 'f' && r != '-' && r != ' ' {
			allZeroOrF = false
			break
		}
	}
	if allZeroOrF {
		return ""
	}
	return s
}

func computeCompleteness(s Sections) string {
	qualities := []string{s.OS.Quality, s.CPU.Quality, s.Memory.Quality, s.Disks.Quality}
	observed := 0
	for _, q := range qualities {
		if q == QualityObserved {
			observed++
		}
	}
	if observed == 0 {
		return CompletenessFailed
	}
	// If all core sections are observed AND memory physical capacity was observed, complete;
	// if any section or physical DIMM table was denied/unavailable/errored, partial.
	if observed == len(qualities) && s.Memory.Value != nil &&
		s.Memory.Value.OSVisibleQuality == QualityObserved &&
		s.Memory.Value.PhysicalQuality == QualityObserved {
		return CompletenessComplete
	}
	return CompletenessPartial
}
