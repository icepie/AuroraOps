//go:build windows

package inventory

import (
	"encoding/binary"
	"fmt"
	"runtime"
	"sort"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"github.com/google/uuid"
	"github.com/shirou/gopsutil/v4/cpu"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	kernel32Inv                   = windows.NewLazySystemDLL("kernel32.dll")
	setupapiInv                   = windows.NewLazySystemDLL("setupapi.dll")
	procGlobalMemoryStatusEx      = kernel32Inv.NewProc("GlobalMemoryStatusEx")
	procGetSystemFirmwareTable    = kernel32Inv.NewProc("GetSystemFirmwareTable")
	procSetupDiGetClassDevsW      = setupapiInv.NewProc("SetupDiGetClassDevsW")
	procSetupDiEnumDevInterfaces  = setupapiInv.NewProc("SetupDiEnumDeviceInterfaces")
	procSetupDiGetDevIfaceDetailW = setupapiInv.NewProc("SetupDiGetDeviceInterfaceDetailW")
	procSetupDiDestroyDevInfoList = setupapiInv.NewProc("SetupDiDestroyDeviceInfoList")
)

const (
	firmTableProviderRSMB      = 0x52534D42 // 'RSMB'
	digcfPresent               = 0x00000002
	digcfDeviceInterface       = 0x00000010
	ioctlStorageQueryProperty  = 0x002D1400
	ioctlDiskGetLengthInfo     = 0x0007405C
	storageDeviceProperty      = 0
	propertyStandardQuery      = 0
	invalidHandleValue         = ^uintptr(0)
)

var guidDevInterfaceDisk = windows.GUID{
	Data1: 0x53f56307,
	Data2: 0xb6bf,
	Data3: 0x11d0,
	Data4: [8]byte{0x94, 0xf2, 0x00, 0xa0, 0xc9, 0x1e, 0xfb, 0x8b},
}

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

type spDeviceInterfaceData struct {
	CbSize             uint32
	InterfaceClassGuid windows.GUID
	Flags              uint32
	Reserved           uintptr
}

type storagePropertyQuery struct {
	PropertyID           uint32
	QueryType            uint32
	AdditionalParameters [1]byte
}

type storageDeviceDescriptor struct {
	Version               uint32
	Size                  uint32
	DeviceType            byte
	DeviceTypeModifier    byte
	RemovableMedia        byte
	CommandQueueing       byte
	VendorIDOffset        uint32
	ProductIDOffset       uint32
	ProductRevisionOffset uint32
	SerialNumberOffset    uint32
	BusType               uint32
	RawPropertiesLength   uint32
}

// Collect gathers a normalized hardware & OS inventory snapshot using native
// Win32 APIs (GlobalMemoryStatusEx, GetSystemFirmwareTable RSMB, SetupAPI, and
// IOCTL_STORAGE_QUERY_PROPERTY) without invoking any shell commands.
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

	smbios, smbiosErr := readWindowsSMBIOS(opts.IncludeSerials)
	sections := Sections{
		OS:     collectWindowsOS(now, smbios),
		CPU:    collectWindowsCPU(now, smbios),
		Memory: collectWindowsMemory(now, smbios, smbiosErr),
		Disks:  collectWindowsDisks(now, opts.IncludeSerials),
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

func readWindowsSMBIOS(includeSerials bool) (SMBIOSInfo, error) {
	if err := procGetSystemFirmwareTable.Find(); err != nil {
		return SMBIOSInfo{}, err
	}
	size, _, callErr := procGetSystemFirmwareTable.Call(firmTableProviderRSMB, 0, 0, 0)
	if size == 0 {
		return SMBIOSInfo{}, fmt.Errorf("GetSystemFirmwareTable(RSMB) returned 0: %w", callErr)
	}
	buf := make([]byte, size)
	written, _, callErr := procGetSystemFirmwareTable.Call(
		firmTableProviderRSMB, 0, uintptr(unsafe.Pointer(&buf[0])), size,
	)
	if written < 8 {
		return SMBIOSInfo{}, fmt.Errorf("GetSystemFirmwareTable(RSMB) short read: %w", callErr)
	}
	// RawSMBIOSData header is 8 bytes: Used20CallingMethod, Major, Minor, DmiRevision, Length(u32).
	tableLen := int(binary.LittleEndian.Uint32(buf[4:8]))
	table := buf[8:]
	if tableLen > 0 && tableLen < len(table) {
		table = table[:tableLen]
	}
	return ParseSMBIOSTable(table, "windows:smbios_rsmb", includeSerials), nil
}

func collectWindowsOS(now string, sm SMBIOSInfo) Section[OSInfo] {
	info := OSInfo{
		Platform:     "windows",
		Architecture: runtime.GOARCH,
		OSID:         "windows",
	}
	if v := windows.RtlGetVersion(); v != nil {
		info.KernelVersion = fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.BuildNumber)
		info.Version = info.KernelVersion
	}
	if k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE); err == nil {
		defer k.Close()
		prod, _, _ := k.GetStringValue("ProductName")
		disp, _, _ := k.GetStringValue("DisplayVersion")
		build, _, _ := k.GetStringValue("CurrentBuildNumber")
		if prod != "" {
			info.OSName = strings.TrimSpace(prod + " " + disp)
		}
		if build != "" {
			info.Version = build
		}
	}
	if info.OSName == "" {
		info.OSName = "Windows"
	}
	if sm.SystemModel != "" {
		if sm.SystemVendor != "" && !strings.HasPrefix(strings.ToLower(sm.SystemModel), strings.ToLower(sm.SystemVendor)) {
			info.HostModel = sm.SystemVendor + " " + sm.SystemModel
		} else {
			info.HostModel = sm.SystemModel
		}
		info.HostModelSource = "windows:smbios_rsmb"
	}
	return Section[OSInfo]{
		Quality:    QualityObserved,
		Source:     "windows:rtl_get_version+registry",
		ObservedAt: now,
		Value:      &info,
	}
}

func collectWindowsCPU(now string, sm SMBIOSInfo) Section[CPUInfo] {
	physCores := runtime.NumCPU()
	if c, err := cpu.Counts(false); err == nil && c > 0 {
		physCores = c
	}
	info := CPUInfo{
		Architecture:  runtime.GOARCH,
		Sockets:       1,
		LogicalCores:  runtime.NumCPU(),
		PhysicalCores: physCores,
		ModelName:     sm.CPUModel,
		Vendor:        sm.CPUVendor,
		MaxFreqMHz:    sm.CPUMaxMHz,
	}
	sources := []string{"windows:system_info"}
	if k, err := registry.OpenKey(registry.LOCAL_MACHINE, `HARDWARE\DESCRIPTION\System\CentralProcessor\0`, registry.QUERY_VALUE); err == nil {
		defer k.Close()
		if name, _, err := k.GetStringValue("ProcessorNameString"); err == nil && strings.TrimSpace(name) != "" {
			info.ModelName = strings.TrimSpace(name)
		}
		if vendor, _, err := k.GetStringValue("VendorIdentifier"); err == nil && strings.TrimSpace(vendor) != "" {
			info.Vendor = strings.TrimSpace(vendor)
		}
		if mhz, _, err := k.GetIntegerValue("~MHz"); err == nil && mhz > 0 && info.MaxFreqMHz == 0 {
			info.MaxFreqMHz = mhz
		}
		sources = append(sources, "windows:registry_processor")
	}
	if sm.CPUModel != "" {
		sources = append(sources, "windows:smbios_rsmb")
	}
	return Section[CPUInfo]{
		Quality:    QualityObserved,
		Source:     strings.Join(sources, "+"),
		ObservedAt: now,
		Value:      &info,
	}
}

func collectWindowsMemory(now string, sm SMBIOSInfo, smErr error) Section[MemoryInfo] {
	mem := MemoryInfo{
		OSVisibleQuality: QualityTransientError,
		PhysicalQuality:  QualityUnsupported,
		Modules:          []MemoryModule{},
	}
	sources := []string{}

	if err := procGlobalMemoryStatusEx.Find(); err == nil {
		var st memoryStatusEx
		st.Length = uint32(unsafe.Sizeof(st))
		if r1, _, _ := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&st))); r1 != 0 && st.TotalPhys > 0 {
			total := st.TotalPhys
			mem.OSVisibleBytes = &total
			mem.OSVisibleSource = "windows:global_memory_status_ex"
			mem.OSVisibleQuality = QualityObserved
			sources = append(sources, "windows:global_memory_status_ex")
		}
	}

	if smErr == nil && len(sm.Modules) > 0 {
		var installed uint64
		for _, m := range sm.Modules {
			installed += m.CapacityBytes
		}
		mem.PhysicalInstalledBytes = &installed
		mem.PhysicalSource = "windows:smbios_rsmb"
		mem.PhysicalQuality = QualityObserved
		mem.Modules = sm.Modules
		sources = append(sources, "windows:smbios_rsmb")
	} else if smErr != nil {
		mem.PhysicalQuality = QualityTransientError
		mem.PhysicalError = smErr.Error()
	}

	q := QualityTransientError
	if mem.OSVisibleQuality == QualityObserved || mem.PhysicalQuality == QualityObserved {
		q = QualityObserved
	}
	return Section[MemoryInfo]{
		Quality:    q,
		Source:     strings.Join(sources, "+"),
		ObservedAt: now,
		Value:      &mem,
	}
}

func collectWindowsDisks(now string, includeSerials bool) Section[[]DiskInfo] {
	if err := procSetupDiGetClassDevsW.Find(); err != nil {
		return Section[[]DiskInfo]{
			Quality:    QualityUnsupported,
			Source:     "windows:setupapi+storage_query_property",
			ObservedAt: now,
			Error:      err.Error(),
		}
	}
	hDevInfo, _, err := procSetupDiGetClassDevsW.Call(
		uintptr(unsafe.Pointer(&guidDevInterfaceDisk)),
		0, 0,
		uintptr(digcfPresent|digcfDeviceInterface),
	)
	if hDevInfo == invalidHandleValue || hDevInfo == 0 {
		return Section[[]DiskInfo]{
			Quality:    QualityTransientError,
			Source:     "windows:setupapi+storage_query_property",
			ObservedAt: now,
			Error:      err.Error(),
		}
	}
	defer procSetupDiDestroyDevInfoList.Call(hDevInfo)

	disks := make([]DiskInfo, 0, 4)
	deniedCount := 0
	for idx := uint32(0); ; idx++ {
		var iface spDeviceInterfaceData
		iface.CbSize = uint32(unsafe.Sizeof(iface))
		ok, _, _ := procSetupDiEnumDevInterfaces.Call(
			hDevInfo, 0,
			uintptr(unsafe.Pointer(&guidDevInterfaceDisk)),
			uintptr(idx),
			uintptr(unsafe.Pointer(&iface)),
		)
		if ok == 0 {
			break
		}
		var reqSize uint32
		procSetupDiGetDevIfaceDetailW.Call(
			hDevInfo,
			uintptr(unsafe.Pointer(&iface)),
			0, 0,
			uintptr(unsafe.Pointer(&reqSize)),
			0,
		)
		if reqSize <= 4 {
			continue
		}
		buf := make([]byte, reqSize)
		// SP_DEVICE_INTERFACE_DETAIL_DATA_W.cbSize is 8 on 64-bit Windows, 6 on 32-bit.
		if unsafe.Sizeof(uintptr(0)) == 8 {
			binary.LittleEndian.PutUint32(buf[0:4], 8)
		} else {
			binary.LittleEndian.PutUint32(buf[0:4], 6)
		}
		ok, _, _ = procSetupDiGetDevIfaceDetailW.Call(
			hDevInfo,
			uintptr(unsafe.Pointer(&iface)),
			uintptr(unsafe.Pointer(&buf[0])),
			uintptr(reqSize),
			0, 0,
		)
		if ok == 0 {
			continue
		}
		devPath := utf16BytesToString(buf[4:])
		if devPath == "" {
			continue
		}
		d, err := queryWindowsPhysicalDisk(devPath, idx, includeSerials)
		if err != nil {
			if err == windows.ERROR_ACCESS_DENIED {
				deniedCount++
			}
			continue
		}
		disks = append(disks, d)
	}

	if len(disks) == 0 && deniedCount > 0 {
		return Section[[]DiskInfo]{
			Quality:    QualityPermissionDenied,
			Source:     "windows:setupapi+storage_query_property",
			ObservedAt: now,
			Error:      "access denied querying physical disk storage descriptors",
		}
	}
	sort.Slice(disks, func(i, j int) bool { return disks[i].DiskKey < disks[j].DiskKey })
	return Section[[]DiskInfo]{
		Quality:    QualityObserved,
		Source:     "windows:setupapi+storage_query_property",
		ObservedAt: now,
		Value:      &disks,
	}
}

func queryWindowsPhysicalDisk(devPath string, idx uint32, includeSerials bool) (DiskInfo, error) {
	pathPtr, err := windows.UTF16PtrFromString(devPath)
	if err != nil {
		return DiskInfo{}, err
	}
	h, err := windows.CreateFile(pathPtr, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		h, err = windows.CreateFile(pathPtr, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
		if err != nil {
			return DiskInfo{}, err
		}
	}
	defer windows.CloseHandle(h)

	q := storagePropertyQuery{
		PropertyID: storageDeviceProperty,
		QueryType:  propertyStandardQuery,
	}
	out := make([]byte, 4096)
	var bytesRet uint32
	err = windows.DeviceIoControl(
		h,
		ioctlStorageQueryProperty,
		(*byte)(unsafe.Pointer(&q)),
		uint32(unsafe.Sizeof(q)),
		&out[0],
		uint32(len(out)),
		&bytesRet,
		nil,
	)
	if err != nil {
		return DiskInfo{}, err
	}

	var capacity uint64
	var lengthBuf [8]byte
	var lenRet uint32
	if err := windows.DeviceIoControl(h, ioctlDiskGetLengthInfo, nil, 0, &lengthBuf[0], 8, &lenRet, nil); err == nil && lenRet >= 8 {
		capacity = binary.LittleEndian.Uint64(lengthBuf[:])
	}

	desc := (*storageDeviceDescriptor)(unsafe.Pointer(&out[0]))
	vendor := SanitizeFirmwareString(cStringAt(out, desc.VendorIDOffset))
	model := SanitizeFirmwareString(cStringAt(out, desc.ProductIDOffset))
	rawSerial := SanitizeFirmwareString(cStringAt(out, desc.SerialNumberOffset))
	bus := windowsBusTypeName(desc.BusType)
	isVirtual := desc.BusType == 14 || desc.BusType == 15 || // BusTypeVirtual / BusTypeFileBackedVirtual
		strings.Contains(strings.ToLower(vendor+" "+model), "virtual") ||
		strings.Contains(strings.ToLower(vendor+" "+model), "qemu") ||
		strings.Contains(strings.ToLower(vendor+" "+model), "vmware")

	devName := fmt.Sprintf("PhysicalDrive%d", idx)
	diskKey := fmt.Sprintf("win:%s", devName)
	if rawSerial != "" {
		diskKey = fmt.Sprintf("serial:%s:%s", strings.ToLower(bus), strings.ToLower(strings.ReplaceAll(rawSerial, " ", "_")))
	} else if model != "" {
		diskKey = fmt.Sprintf("win:%s:%s", devName, strings.ToLower(strings.ReplaceAll(model, " ", "_")))
	}
	serialOut := ""
	if includeSerials {
		serialOut = rawSerial
	}

	media := "Unknown"
	if bus == "NVMe" {
		media = "NVMe"
	}
	return DiskInfo{
		DiskKey:       diskKey,
		DeviceName:    devName,
		Model:         model,
		Vendor:        vendor,
		BusType:       bus,
		MediaType:     media,
		CapacityBytes: capacity,
		SerialNo:      serialOut,
		IsVirtual:     isVirtual,
		Source:        "windows:setupapi+storage_query_property",
		Quality:       QualityObserved,
	}, nil
}

func windowsBusTypeName(code uint32) string {
	switch code {
	case 1:
		return "SCSI"
	case 3:
		return "SATA"
	case 7:
		return "USB"
	case 11:
		return "SATA"
	case 14, 15:
		return "Virtual"
	case 17:
		return "NVMe"
	default:
		return "Unknown"
	}
}

func cStringAt(buf []byte, off uint32) string {
	if off == 0 || int(off) >= len(buf) {
		return ""
	}
	end := int(off)
	for end < len(buf) && buf[end] != 0 {
		end++
	}
	return strings.TrimSpace(string(buf[off:end]))
}

func utf16BytesToString(b []byte) string {
	n := len(b) / 2
	u16 := make([]uint16, 0, n)
	for i := 0; i+1 < len(b); i += 2 {
		v := binary.LittleEndian.Uint16(b[i : i+2])
		if v == 0 {
			break
		}
		u16 = append(u16, v)
	}
	return syscall.UTF16ToString(u16)
}
