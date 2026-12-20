//go:build linux

package inventory

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPrivilegedMemoryMergePreservesObservedMemoryAndStripsSerials(t *testing.T) {
	wantOS := uint64(6 << 30)
	snapshot := Snapshot{Sections: Sections{Memory: Section[MemoryInfo]{Value: &MemoryInfo{
		OSVisibleBytes: &wantOS, OSVisibleSource: "linux:proc_meminfo", OSVisibleQuality: QualityObserved,
		PhysicalQuality: QualityPermissionDenied,
	}}}}
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	cache := physicalCache{ObservedAt: at, Modules: []MemoryModule{{CapacityBytes: 8 << 30, SlotKey: "Fixture", SerialNo: "synthetic forbidden serial"}}}
	applyPhysicalCache(&snapshot, cache)
	got := snapshot.Sections.Memory
	if *got.Value.OSVisibleBytes != wantOS || got.Value.OSVisibleSource != "linux:proc_meminfo" ||
		*got.Value.PhysicalInstalledBytes != 8<<30 || got.Value.PhysicalSource != privilegedSource ||
		got.ObservedAt != at.Format(time.RFC3339) || got.Value.Modules[0].SerialNo != "" {
		t.Fatalf("bad optional memory merge: %+v / %+v", got, got.Value)
	}
	applyPhysicalCache(&snapshot, physicalCache{ObservedAt: at, Modules: []MemoryModule{{CapacityBytes: 16 << 30}}})
	if *snapshot.Sections.Memory.Value.PhysicalInstalledBytes != 8<<30 {
		t.Fatal("replaced directly observed memory")
	}
}

func TestPrivilegedCacheTrustBoundary(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0750); err != nil {
		t.Fatal(err)
	}
	if os.Geteuid() != 0 {
		if err := validateCacheDir(dir); err == nil {
			t.Fatal("accepted an ordinary-user-owned directory")
		}
		if err := CollectPrivilegedMemory(); err == nil {
			t.Fatal("ordinary user entered the privileged collector")
		}
		return
	}
	path := filepath.Join(dir, privilegedFile)
	now := time.Now().UTC()
	if err := writePhysicalCache(dir, physicalCache{ObservedAt: now, Modules: []MemoryModule{{CapacityBytes: 8 << 30}}}); err != nil {
		t.Fatal(err)
	}
	if _, err := readPhysicalCache(dir, now); err != nil {
		t.Fatal(err)
	}
	if _, err := readPhysicalCache(dir, now.Add(maxCacheAge+time.Second)); err == nil {
		t.Fatal("accepted stale cache")
	}
	if _, err := readPhysicalCache(dir, now.Add(-time.Second)); err == nil {
		t.Fatal("accepted future cache")
	}
	if err := os.Chmod(path, 0660); err != nil {
		t.Fatal(err)
	}
	if _, err := readPhysicalCache(dir, now); err == nil {
		t.Fatal("accepted group-writable cache")
	}
	if err := os.Rename(path, path+".real"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".real", path); err != nil {
		t.Fatal(err)
	}
	if _, err := readPhysicalCache(dir, now); err == nil {
		t.Fatal("accepted symlink cache")
	}
}
