//go:build !linux && !windows && !darwin

package inventory

import (
	"runtime"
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
	osVal := OSInfo{
		OSName:       runtime.GOOS,
		Platform:     runtime.GOOS,
		Architecture: runtime.GOARCH,
	}
	sections := Sections{
		OS: Section[OSInfo]{
			Quality:    QualityObserved,
			Source:     "runtime:goos",
			ObservedAt: now,
			Value:      &osVal,
		},
		CPU: Section[CPUInfo]{
			Quality:    QualityUnsupported,
			Source:     "runtime:unsupported",
			ObservedAt: now,
			Error:      "native inventory collector not implemented for this OS",
		},
		Memory: Section[MemoryInfo]{
			Quality:    QualityUnsupported,
			Source:     "runtime:unsupported",
			ObservedAt: now,
			Error:      "native inventory collector not implemented for this OS",
		},
		Disks: Section[[]DiskInfo]{
			Quality:    QualityUnsupported,
			Source:     "runtime:unsupported",
			ObservedAt: now,
			Error:      "native inventory collector not implemented for this OS",
		},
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
