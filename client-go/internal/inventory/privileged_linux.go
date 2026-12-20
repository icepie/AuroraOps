//go:build linux

package inventory

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/unix"
)

const (
	privilegedDir    = "/var/lib/auroraops-inventory"
	privilegedFile   = "physical-memory.json"
	smbiosPath       = "/sys/firmware/dmi/tables/DMI"
	smbiosLimit      = 1024 * 1024
	cacheLimit       = 128 * 1024
	maxCacheAge      = 15 * time.Minute
	privilegedSource = "linux:smbios_root_collector"
)

type physicalCache struct {
	ObservedAt time.Time      `json:"observedAt"`
	Modules    []MemoryModule `json:"modules"`
}

// CollectPrivilegedMemory is a standalone, local-only, no-argument entry point.
// Do not call it from the socket/API daemon. It reads only the kernel SMBIOS
// table and writes a sanitized snapshot into a service-manager-owned directory.
func CollectPrivilegedMemory() error {
	if os.Geteuid() != 0 {
		return errors.New("the optional hardware collector requires the Linux system service")
	}
	if err := validateCacheDir(privilegedDir); err != nil {
		return err
	}
	f, err := openRegular(smbiosPath, 0)
	if err != nil {
		return fmt.Errorf("read SMBIOS: %w", err)
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, smbiosLimit+1))
	if err != nil {
		return fmt.Errorf("read SMBIOS: %w", err)
	}
	if len(raw) > smbiosLimit {
		return errors.New("SMBIOS table exceeds allowed size")
	}
	modules := ParseSMBIOSTable(raw, privilegedSource, false).Modules
	if len(modules) == 0 {
		return errors.New("SMBIOS has no populated memory module records")
	}
	return writePhysicalCache(privilegedDir, physicalCache{ObservedAt: time.Now().UTC(), Modules: modules})
}

// openRegular refuses final-component symlinks, pipes, and non-root owners.
// The directory itself is separately validated for the cache; sysfs is fixed.
func openRegular(path string, mode os.FileMode) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), path)
	fi, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		f.Close()
		return nil, err
	}
	if !fi.Mode().IsRegular() || st.Uid != 0 || (mode != 0 && fi.Mode().Perm() != mode) {
		f.Close()
		return nil, errors.New("inventory source owner or file mode is invalid")
	}
	return f, nil
}

func validateCacheDir(dir string) error {
	fi, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	var st unix.Stat_t
	if err := unix.Lstat(dir, &st); err != nil {
		return err
	}
	if !fi.IsDir() || st.Uid != 0 || fi.Mode().Perm() != 0750 {
		return errors.New("inventory cache directory must be root-owned with mode 0750")
	}
	return nil
}

func writePhysicalCache(dir string, cache physicalCache) error {
	raw, err := json.Marshal(cache)
	if err != nil {
		return err
	}
	if len(raw) > cacheLimit {
		return errors.New("SMBIOS inventory snapshot exceeds allowed size")
	}
	tmp, err := os.CreateTemp(dir, ".physical-memory-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	if err := tmp.Chmod(0640); err != nil {
		return err
	}
	if _, err := tmp.Write(raw); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(dir, privilegedFile))
}

func readPhysicalCache(dir string, now time.Time) (physicalCache, error) {
	var cache physicalCache
	if err := validateCacheDir(dir); err != nil {
		return cache, err
	}
	f, err := openRegular(filepath.Join(dir, privilegedFile), 0640)
	if err != nil {
		return cache, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, cacheLimit+1))
	if err != nil {
		return cache, err
	}
	if len(raw) > cacheLimit {
		return cache, errors.New("oversized inventory cache")
	}
	if err := json.Unmarshal(raw, &cache); err != nil {
		return cache, err
	}
	age := now.Sub(cache.ObservedAt)
	if age < 0 || age > maxCacheAge || len(cache.Modules) == 0 || len(cache.Modules) > 1024 {
		return cache, errors.New("empty, future, or stale inventory cache")
	}
	return cache, nil
}

func applyPhysicalCache(snap *Snapshot, cache physicalCache) {
	mem := snap.Sections.Memory.Value
	if mem == nil || mem.PhysicalQuality == QualityObserved {
		return
	}
	total := uint64(0)
	for i := range cache.Modules {
		m := &cache.Modules[i]
		if m.CapacityBytes == 0 || ^uint64(0)-total < m.CapacityBytes {
			return
		}
		total += m.CapacityBytes
		m.SerialNo = ""
		m.Source = privilegedSource
		m.Quality = QualityObserved
	}
	mem.PhysicalInstalledBytes = &total
	mem.PhysicalSource = privilegedSource
	mem.PhysicalQuality = QualityObserved
	mem.PhysicalError = ""
	mem.Modules = cache.Modules
	snap.Sections.Memory.Quality = QualityObserved
	snap.Sections.Memory.Source = privilegedSource
	// Cache sample time must not pretend to be freshly collected.
	snap.Sections.Memory.ObservedAt = cache.ObservedAt.UTC().Format(time.RFC3339)
	snap.Completeness = computeCompleteness(snap.Sections)
}
