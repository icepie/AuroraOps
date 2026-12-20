package inventory

import (
	"encoding/json"
	"testing"
	"time"
)

func TestWindowsInventoryWireCompatibility(t *testing.T) {
	raw := []byte(`{"schemaVersion":1,"clientCore":"rust","sections":{"os":{"quality":"observed","source":"win32:IsWow64Process2","value":{"osName":"Windows","architecture":"aarch64"}},"cpu":{"quality":"observed","value":{"architecture":"aarch64","logicalCores":8}},"memory":{"quality":"observed","value":{"osVisibleBytes":4096,"osVisibleQuality":"observed","physicalInstalledBytes":8192,"physicalQuality":"observed","modules":[]}},"disks":{"quality":"unsupported","error":"logical volumes do not identify physical disks"},"windowsFixedVolumes":{"quality":"observed","value":[{"mountPoint":"C:","callerVisibleTotalBytes":4096}]}}}`)
	var payload SnapshotPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	if got := formatCPUSpec(*payload.Sections.CPU.Value); got != "aarch64 · 8 线程" {
		t.Fatalf("unknown physical cores displayed as zero: %q", got)
	}
	if got := formatCPUSpec(CPUInfo{ModelName: "Example", PhysicalCores: 4, LogicalCores: 8}); got != "Example · 4 核 8 线程" {
		t.Fatalf("full CPU summary regressed: %q", got)
	}
	now := time.Now()
	observed, categories := buildNormalizedItems(1, "synthetic", now, now, payload)
	if len(observed) != 4 || !categories["cpu"] || !categories["memory_os"] || !categories["memory_physical"] || categories["disk"] || payload.Sections.Disks.Value != nil {
		t.Fatalf("unexpected normalized observation set: %v / %v", observed, categories)
	}
}
