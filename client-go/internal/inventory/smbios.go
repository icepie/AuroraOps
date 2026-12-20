package inventory

import (
	"encoding/binary"
	"fmt"
	"strings"
)

// SMBIOSInfo holds parsed fields extracted from a raw SMBIOS structure table
// (shared between Linux /sys/firmware/dmi/tables/DMI and Windows GetSystemFirmwareTable('RSMB')).
type SMBIOSInfo struct {
	SystemVendor string
	SystemModel  string
	CPUModel     string
	CPUVendor    string
	CPUMaxMHz    uint64
	Modules      []MemoryModule
}

// ParseSMBIOSTable parses raw SMBIOS structure entries (without requiring
// dmidecode or any external executable). Supports SMBIOS 2.1+ and 3.x Type 1
// (System), Type 4 (Processor), and Type 17 (Memory Device).
func ParseSMBIOSTable(raw []byte, source string, includeSerials bool) SMBIOSInfo {
	var out SMBIOSInfo
	offset := 0
	slotIdx := 0

	for offset+4 <= len(raw) {
		recType := raw[offset]
		recLen := int(raw[offset+1])
		if recLen < 4 || offset+recLen > len(raw) {
			break
		}
		formatted := raw[offset : offset+recLen]
		strStart := offset + recLen
		strs, nextOffset, ok := readSMBIOSStrings(raw, strStart)
		if !ok {
			break
		}

		switch recType {
		case 1: // System Information
			if recLen >= 6 {
				if v := SanitizeFirmwareString(smbiosString(strs, formatted[4])); v != "" && out.SystemVendor == "" {
					out.SystemVendor = v
				}
				if m := SanitizeFirmwareString(smbiosString(strs, formatted[5])); m != "" && out.SystemModel == "" {
					out.SystemModel = m
				}
			}
		case 4: // Processor Information
			if recLen >= 0x18 {
				if v := SanitizeFirmwareString(smbiosString(strs, formatted[0x07])); v != "" && out.CPUVendor == "" {
					out.CPUVendor = v
				}
				if m := SanitizeFirmwareString(smbiosString(strs, formatted[0x10])); m != "" && out.CPUModel == "" {
					out.CPUModel = m
				}
				if maxMHz := uint64(binary.LittleEndian.Uint16(formatted[0x14:0x16])); maxMHz > 0 && out.CPUMaxMHz == 0 {
					out.CPUMaxMHz = maxMHz
				}
			}
		case 17: // Memory Device
			slotIdx++
			if mod, ok := parseSMBIOSMemoryDevice(formatted, strs, slotIdx, source, includeSerials); ok {
				out.Modules = append(out.Modules, mod)
			}
		case 127: // End-of-table
			return out
		}

		offset = nextOffset
	}
	return out
}

func readSMBIOSStrings(raw []byte, start int) ([]string, int, bool) {
	if start+2 > len(raw) {
		return nil, len(raw), false
	}
	if raw[start] == 0 && raw[start+1] == 0 {
		return nil, start + 2, true
	}
	var strs []string
	cur := start
	for cur < len(raw) {
		if raw[cur] == 0 {
			return strs, cur + 1, true
		}
		end := cur
		for end < len(raw) && raw[end] != 0 {
			end++
		}
		if end >= len(raw) {
			return strs, len(raw), false
		}
		strs = append(strs, string(raw[cur:end]))
		cur = end + 1
	}
	return strs, len(raw), false
}

func smbiosString(strs []string, idx byte) string {
	if idx == 0 || int(idx) > len(strs) {
		return ""
	}
	return strings.TrimSpace(strs[int(idx)-1])
}

func parseSMBIOSMemoryDevice(formatted []byte, strs []string, slotIdx int, source string, includeSerials bool) (MemoryModule, bool) {
	if len(formatted) < 0x15 {
		return MemoryModule{}, false
	}
	sizeField := binary.LittleEndian.Uint16(formatted[0x0C:0x0E])
	if sizeField == 0 || sizeField == 0xFFFF {
		// Empty DIMM slot or unknown size; skip unpopulated slots.
		return MemoryModule{}, false
	}
	var capacityBytes uint64
	if sizeField == 0x7FFF && len(formatted) >= 0x20 {
		extMB := uint64(binary.LittleEndian.Uint32(formatted[0x1C:0x20]) & 0x7FFFFFFF)
		capacityBytes = extMB * 1024 * 1024
	} else if (sizeField & 0x8000) != 0 {
		capacityBytes = uint64(sizeField&0x7FFF) * 1024 // KiB
	} else {
		capacityBytes = uint64(sizeField) * 1024 * 1024 // MiB
	}
	if capacityBytes == 0 {
		return MemoryModule{}, false
	}

	devLoc := SanitizeFirmwareString(smbiosString(strs, formatted[0x10]))
	bankLoc := SanitizeFirmwareString(smbiosString(strs, formatted[0x11]))
	slotKey := devLoc
	if bankLoc != "" && devLoc != "" && !strings.EqualFold(bankLoc, devLoc) {
		slotKey = bankLoc + "/" + devLoc
	} else if slotKey == "" {
		slotKey = fmt.Sprintf("slot-%d", slotIdx)
	}

	memType := smbiosMemoryTypeName(formatted[0x12])
	var speedMTs uint32
	if len(formatted) >= 0x17 {
		speedMTs = uint32(binary.LittleEndian.Uint16(formatted[0x15:0x17]))
		if speedMTs == 0xFFFF {
			speedMTs = 0
		}
	}
	// Configured Memory Speed (SMBIOS 2.7+) if available and non-zero
	if len(formatted) >= 0x22 {
		if cfg := uint32(binary.LittleEndian.Uint16(formatted[0x20:0x22])); cfg > 0 && cfg != 0xFFFF {
			speedMTs = cfg
		}
	}

	var manufacturer, serialNo, partNumber string
	if len(formatted) >= 0x1B {
		manufacturer = SanitizeFirmwareString(smbiosString(strs, formatted[0x17]))
		if includeSerials {
			serialNo = SanitizeFirmwareString(smbiosString(strs, formatted[0x18]))
		}
		partNumber = SanitizeFirmwareString(smbiosString(strs, formatted[0x1A]))
	}

	return MemoryModule{
		SlotKey:       slotKey,
		CapacityBytes: capacityBytes,
		MemoryType:    memType,
		SpeedMTs:      speedMTs,
		Manufacturer:  manufacturer,
		PartNumber:    partNumber,
		SerialNo:      serialNo,
		Source:        source,
		Quality:       QualityObserved,
	}, true
}

func smbiosMemoryTypeName(code byte) string {
	switch code {
	case 0x12:
		return "DDR"
	case 0x13:
		return "DDR2"
	case 0x18:
		return "DDR3"
	case 0x1A:
		return "DDR4"
	case 0x1B:
		return "LPDDR"
	case 0x1C:
		return "LPDDR2"
	case 0x1D:
		return "LPDDR3"
	case 0x1E:
		return "LPDDR4"
	case 0x22:
		return "DDR5"
	case 0x23:
		return "LPDDR5"
	default:
		return ""
	}
}
