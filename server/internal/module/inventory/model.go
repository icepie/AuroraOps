package inventory

import (
	"time"

	"auroraops/internal/module/ops"
	"gorm.io/gorm"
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

	ChangeAdded    = "added"
	ChangeRemoved  = "removed"
	ChangeModified = "modified"

	AckStatusUnacked = "unacked"
	AckStatusAcked   = "acked"

	ValueStateValue        = "value"
	ValueStateNotCollected = "not_collected"
	ValueStateNone         = "none"
	ValueStateRemoved      = "removed"

	ItemStateActive  = "active"
	ItemStateRemoved = "removed"
)

// ---------- Client Snapshot Wire Contract (shared with Go/MyGo & Rust/CPUI) ----------

type SnapshotPayload struct {
	SchemaVersion int              `json:"schemaVersion"`
	SnapshotID    string           `json:"snapshotId"`
	CollectedAt   string           `json:"collectedAt"`
	Trigger       string           `json:"trigger"`
	Completeness  string           `json:"completeness"`
	ClientCore    string           `json:"clientCore"`
	ClientGUI     string           `json:"clientGui"`
	ClientVersion string           `json:"clientVersion"`
	Sections      SnapshotSections `json:"sections"`
}

type SnapshotSections struct {
	OS            SectionPayload[OSInfo]             `json:"os"`
	CPU           SectionPayload[CPUInfo]            `json:"cpu"`
	Memory        SectionPayload[MemoryInfo]         `json:"memory"`
	Disks         SectionPayload[[]DiskInfo]         `json:"disks"`
	GPUs          SectionPayload[[]GPUInfo]          `json:"gpus,omitempty"`
	Motherboard   *SectionPayload[MotherboardInfo]   `json:"motherboard,omitempty"`
	NICs          *SectionPayload[[]NICInfo]         `json:"nics,omitempty"`
	Monitors      *SectionPayload[[]MonitorInfo]     `json:"monitors,omitempty"`
	OpticalDrives *SectionPayload[[]OpticalDriveInfo] `json:"opticalDrives,omitempty"`
	Printers      *SectionPayload[[]PrinterInfo]     `json:"printers,omitempty"`
	USBDevices    *SectionPayload[[]USBDeviceInfo]   `json:"usbDevices,omitempty"`
}

type MotherboardInfo struct {
	BoardVendor  string `json:"boardVendor,omitempty"`
	BoardName    string `json:"boardName,omitempty"`
	BoardVersion string `json:"boardVersion,omitempty"`
	BoardSerial  string `json:"boardSerial,omitempty"`
	BIOSVendor   string `json:"biosVendor,omitempty"`
	BIOSVersion  string `json:"biosVersion,omitempty"`
	BIOSDate     string `json:"biosDate,omitempty"`
	SystemVendor string `json:"systemVendor,omitempty"`
	SystemModel  string `json:"systemModel,omitempty"`
	SystemSerial string `json:"systemSerial,omitempty"`
	SystemUUID   string `json:"systemUuid,omitempty"`
}

type GPUInfo struct {
	GPUKey        string `json:"gpuKey"`
	Name          string `json:"name"`
	Vendor        string `json:"vendor,omitempty"`
	MemoryBytes   uint64 `json:"memoryBytes,omitempty"`
	Cores         int    `json:"cores,omitempty"`
	DriverVersion string `json:"driverVersion,omitempty"`
	BusType       string `json:"busType,omitempty"`
	Source        string `json:"source"`
	Quality       string `json:"quality"`
}

type NICInfo struct {
	NICKey      string   `json:"nicKey"`
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	MacAddress  string   `json:"macAddress,omitempty"`
	SpeedMbps   uint64   `json:"speedMbps,omitempty"`
	LinkUp      bool     `json:"linkUp"`
	IsVirtual   bool     `json:"isVirtual"`
	IPv4Addrs   []string `json:"ipv4Addrs,omitempty"`
	IPv6Addrs   []string `json:"ipv6Addrs,omitempty"`
	Driver      string   `json:"driver,omitempty"`
	Source      string   `json:"source"`
	Quality     string   `json:"quality"`
}

type MonitorInfo struct {
	MonitorKey     string  `json:"monitorKey"`
	Name           string  `json:"name"`
	Manufacturer   string  `json:"manufacturer,omitempty"`
	Model          string  `json:"model,omitempty"`
	SerialNo       string  `json:"serialNo,omitempty"`
	WidthPx        int     `json:"widthPx,omitempty"`
	HeightPx       int     `json:"heightPx,omitempty"`
	DiagonalInches float64 `json:"diagonalInches,omitempty"`
	InterfaceType  string  `json:"interfaceType,omitempty"`
	Source         string  `json:"source"`
	Quality        string  `json:"quality"`
}

type OpticalDriveInfo struct {
	DriveKey    string   `json:"driveKey"`
	DeviceName  string   `json:"deviceName"`
	Vendor      string   `json:"vendor,omitempty"`
	Model       string   `json:"model,omitempty"`
	FirmwareRev string   `json:"firmwareRev,omitempty"`
	BusType     string   `json:"busType,omitempty"`
	MediaTypes  []string `json:"mediaTypes,omitempty"`
	SerialNo    string   `json:"serialNo,omitempty"`
	Source      string   `json:"source"`
	Quality     string   `json:"quality"`
}

type PrinterInfo struct {
	PrinterKey     string `json:"printerKey"`
	Name           string `json:"name"`
	DriverName     string `json:"driverName,omitempty"`
	PortName       string `json:"portName,omitempty"`
	ConnectionType string `json:"connectionType,omitempty"` // usb | network | local | virtual
	Location       string `json:"location,omitempty"`
	ShareName      string `json:"shareName,omitempty"`
	State          string `json:"state,omitempty"` // idle | printing | paused | offline | error
	IsDefault      bool   `json:"isDefault"`
	IsVirtual      bool   `json:"isVirtual"`
	Source         string `json:"source"`
	Quality        string `json:"quality"`
}

type USBDeviceInfo struct {
	USBKey        string `json:"usbKey"`
	SubCategory   string `json:"subCategory"` // usb_storage | printer | optical | smartcard | camera | audio | hid | hub | wireless | other
	Name          string `json:"name"`
	Manufacturer  string `json:"manufacturer,omitempty"`
	Product       string `json:"product,omitempty"`
	VendorID      string `json:"vendorId,omitempty"`
	ProductID     string `json:"productId,omitempty"`
	SerialNo      string `json:"serialNo,omitempty"`
	BusPath       string `json:"busPath,omitempty"`
	SpeedMbps     uint32 `json:"speedMbps,omitempty"`
	USBClass      string `json:"usbClass,omitempty"`
	CapacityBytes uint64 `json:"capacityBytes,omitempty"`
	BlockDevice   string `json:"blockDevice,omitempty"`
	IsRemovable   bool   `json:"isRemovable"`
	Source        string `json:"source"`
	Quality       string `json:"quality"`
}

type SectionPayload[T any] struct {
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

// ---------- Persistent Observation & Diff Models (Separate from OpsAsset) ----------

type InventorySnapshot struct {
	ID            uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID      uint64    `json:"deviceId" gorm:"column:device_id;uniqueIndex:idx_inv_device_snap;index;not null"`
	DeviceUUID    string    `json:"deviceUuid" gorm:"column:device_uuid;size:64;index;not null"`
	SnapshotID    string    `json:"snapshotId" gorm:"column:snapshot_id;size:128;uniqueIndex:idx_inv_device_snap;not null"`
	SchemaVersion int       `json:"schemaVersion" gorm:"column:schema_version;not null"`
	Trigger       string    `json:"trigger" gorm:"column:trigger_type;size:32;default:'manual'"`
	Completeness  string    `json:"completeness" gorm:"column:completeness;size:32;not null"`
	ClientCore    string    `json:"clientCore" gorm:"column:client_core;size:32;default:''"`
	ClientGUI     string    `json:"clientGui" gorm:"column:client_gui;size:32;default:''"`
	ClientVersion string    `json:"clientVersion" gorm:"column:client_version;size:64;default:''"`
	CollectedAt   time.Time `json:"collectedAt" gorm:"column:collected_at;not null"`
	ReceivedAt    time.Time `json:"receivedAt" gorm:"column:received_at;not null"`
	IsBaseline    bool      `json:"isBaseline" gorm:"column:is_baseline;not null;default:false"`
	HasChanges    bool      `json:"hasChanges" gorm:"column:has_changes;not null;default:false"`
	ChangeSummary string    `json:"changeSummary" gorm:"column:change_summary;size:512;default:''"`
	AddedCount    int       `json:"addedCount" gorm:"column:added_count;default:0"`
	RemovedCount  int       `json:"removedCount" gorm:"column:removed_count;default:0"`
	ModifiedCount int       `json:"modifiedCount" gorm:"column:modified_count;default:0"`
	PayloadJSON   string    `json:"-" gorm:"column:payload_json;type:text"`
}

func (InventorySnapshot) TableName() string { return "aurora_inventory_snapshot" }

type InventoryObservedItem struct {
	ID             uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID       uint64    `json:"deviceId" gorm:"column:device_id;uniqueIndex:idx_inv_item_key;index;not null"`
	Category       string    `json:"category" gorm:"column:category;size:32;uniqueIndex:idx_inv_item_key;not null"`
	ItemKey        string    `json:"itemKey" gorm:"column:item_key;size:191;uniqueIndex:idx_inv_item_key;not null"`
	DisplayName    string    `json:"displayName" gorm:"column:display_name;size:191;not null"`
	SpecSummary    string    `json:"specSummary" gorm:"column:spec_summary;size:255;default:''"`
	AttributesJSON string    `json:"attributesJson" gorm:"column:attributes_json;type:text"`
	Source         string    `json:"source" gorm:"column:source;size:128;not null"`
	Quality        string    `json:"quality" gorm:"column:quality;size:32;not null"`
	State          string    `json:"state" gorm:"column:state;size:32;not null;default:'active'"`
	LastSnapshotID string    `json:"lastSnapshotId" gorm:"column:last_snapshot_id;size:128;not null"`
	ObservedAt     time.Time `json:"observedAt" gorm:"column:observed_at;not null"`
	UpdatedAt      time.Time `json:"updatedAt" gorm:"column:updated_at;not null"`
}

func (InventoryObservedItem) TableName() string { return "aurora_inventory_item" }

type InventoryChangeEvent struct {
	ID             uint64     `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID       uint64     `json:"deviceId" gorm:"column:device_id;index;not null"`
	SnapshotID     string     `json:"snapshotId" gorm:"column:snapshot_id;size:128;index;not null"`
	PrevSnapshotID string     `json:"prevSnapshotId" gorm:"column:prev_snapshot_id;size:128;default:''"`
	Category       string     `json:"category" gorm:"column:category;size:32;not null"`
	ItemKey        string     `json:"itemKey" gorm:"column:item_key;size:191;not null"`
	ChangeType     string     `json:"changeType" gorm:"column:change_type;size:16;not null"`
	FieldLabel     string     `json:"fieldLabel" gorm:"column:field_label;size:128;not null"`
	BeforeValue    string     `json:"beforeValue" gorm:"column:before_value;size:255;default:''"`
	AfterValue     string     `json:"afterValue" gorm:"column:after_value;size:255;default:''"`
	BeforeState    string     `json:"beforeState" gorm:"column:before_state;size:32;not null"`
	AfterState     string     `json:"afterState" gorm:"column:after_state;size:32;not null"`
	Source         string     `json:"source" gorm:"column:source;size:128;not null"`
	OccurredAt     time.Time  `json:"occurredAt" gorm:"column:occurred_at;not null"`
	AckStatus      string     `json:"ackStatus" gorm:"column:ack_status;size:16;index;not null;default:'unacked'"`
	AckedBy        string     `json:"ackedBy" gorm:"column:acked_by;size:64;default:''"`
	AckedAt        *time.Time `json:"ackedAt" gorm:"column:acked_at"`
	AckNote        string     `json:"ackNote" gorm:"column:ack_note;size:255;default:''"`
}

func (InventoryChangeEvent) TableName() string { return "aurora_inventory_change" }

// ---------- API Response DTOs ----------

type IngestResult struct {
	SnapshotID    string `json:"snapshotId"`
	Deduplicated  bool   `json:"deduplicated"`
	IsBaseline    bool   `json:"isBaseline"`
	HasChanges    bool   `json:"hasChanges"`
	ChangeSummary string `json:"changeSummary"`
	AddedCount    int    `json:"addedCount"`
	RemovedCount  int    `json:"removedCount"`
	ModifiedCount int    `json:"modifiedCount"`
}

type ChangeBatchDTO struct {
	DeviceID      uint64                 `json:"deviceId,omitempty"`
	DeviceName    string                 `json:"deviceName,omitempty"`
	SnapshotID    string                 `json:"snapshotId"`
	CollectedAt   time.Time              `json:"collectedAt"`
	ReceivedAt    time.Time              `json:"receivedAt"`
	Completeness  string                 `json:"completeness"`
	IsBaseline    bool                   `json:"isBaseline"`
	ChangeSummary string                 `json:"changeSummary"`
	AddedCount    int                    `json:"addedCount"`
	RemovedCount  int                    `json:"removedCount"`
	ModifiedCount int                    `json:"modifiedCount"`
	UnackedCount  int                    `json:"unackedCount"`
	Events        []InventoryChangeEvent `json:"events"`
}

type ObservedItemRow struct {
	InventoryObservedItem
	DeviceName            string `json:"deviceName"`
	Hostname              string `json:"hostname"`
	IP                    string `json:"ip"`
	LocationID            uint64 `json:"locationId"`
	LocationPath          string `json:"locationPath"`
	DepartmentID          int64  `json:"departmentId"`
	SubCategory           string `json:"subCategory,omitempty"`
	SerialNo              string `json:"serialNo,omitempty"`
	IsVirtual             bool   `json:"isVirtual,omitempty"`
	LinkedAssetID         uint64 `json:"linkedAssetId,omitempty"`
	LinkedAssetCode       string `json:"linkedAssetCode,omitempty"`
	LinkedLifecycleStatus string `json:"linkedLifecycleStatus,omitempty"`
	LinkedDeviceID        uint64 `json:"linkedDeviceId,omitempty"`
	LinkedDeviceName      string `json:"linkedDeviceName,omitempty"`
	OwnershipMismatch     bool   `json:"ownershipMismatch,omitempty"`
}

type SnapshotDiffItem struct {
	Category    string `json:"category"`
	ItemKey     string `json:"itemKey"`
	DisplayName string `json:"displayName"`
	DiffType    string `json:"diffType"` // added | removed | modified | unchanged
	BeforeValue string `json:"beforeValue"`
	AfterValue  string `json:"afterValue"`
	Source      string `json:"source"`
}

type SnapshotDiffResult struct {
	DeviceID      uint64             `json:"deviceId"`
	FromSnapshot  InventorySnapshot  `json:"fromSnapshot"`
	ToSnapshot    InventorySnapshot  `json:"toSnapshot"`
	AddedCount    int                `json:"addedCount"`
	RemovedCount  int                `json:"removedCount"`
	ModifiedCount int                `json:"modifiedCount"`
	UnchangedCount int               `json:"unchangedCount"`
	Items         []SnapshotDiffItem `json:"items"`
}

type DeviceInventoryView struct {
	DeviceID       uint64                  `json:"deviceId"`
	LatestSnapshot *InventorySnapshot      `json:"latestSnapshot"`
	ObservedItems  []InventoryObservedItem `json:"observedItems"`
	ManualAssets   []ops.OpsAsset          `json:"manualAssets"`
	ChangeBatches  []ChangeBatchDTO        `json:"changeBatches"`
}

// ---------- Peripheral Access Control Models ----------

type PeripheralControlPolicy struct {
	ID             uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	ScopeType      string    `json:"scopeType" gorm:"column:scope_type;size:24;uniqueIndex:idx_periph_policy_scope;not null"`
	ScopeID        uint64    `json:"scopeId" gorm:"column:scope_id;uniqueIndex:idx_periph_policy_scope;not null;default:0"`
	Enabled        bool      `json:"enabled" gorm:"column:enabled;not null;default:true"`
	PreferKylinKSC bool      `json:"preferKylinKsc" gorm:"column:prefer_kylin_ksc;not null;default:true"`
	RulesJSON      string    `json:"-" gorm:"column:rules_json;type:text"`
	UpdatedBy      string    `json:"updatedBy" gorm:"column:updated_by;size:64;default:''"`
	UpdatedAt      time.Time `json:"updatedAt" gorm:"column:updated_at;not null"`
}

func (PeripheralControlPolicy) TableName() string { return "aurora_peripheral_policy" }

type PeripheralWhitelistItem struct {
	ID        uint64     `json:"id" gorm:"primaryKey;autoIncrement"`
	Category  string     `json:"category" gorm:"column:category;size:32;index;not null"`
	Label     string     `json:"label" gorm:"column:label;size:128;not null"`
	VID       string     `json:"vid" gorm:"column:vid;size:16;default:''"`
	PID       string     `json:"pid" gorm:"column:pid;size:16;default:''"`
	SerialNo  string     `json:"serialNo" gorm:"column:serial_no;size:128;index;default:''"`
	ScopeType string     `json:"scopeType" gorm:"column:scope_type;size:24;not null;default:'global'"`
	ScopeID   uint64     `json:"scopeId" gorm:"column:scope_id;not null;default:0"`
	Enabled   bool       `json:"enabled" gorm:"column:enabled;not null;default:true"`
	ExpiresAt *time.Time `json:"expiresAt" gorm:"column:expires_at"`
	Remark    string     `json:"remark" gorm:"column:remark;size:255;default:''"`
	CreatedBy string     `json:"createdBy" gorm:"column:created_by;size:64;default:''"`
	CreatedAt time.Time  `json:"createdAt" gorm:"column:created_at;not null"`
	UpdatedAt time.Time  `json:"updatedAt" gorm:"column:updated_at;not null"`
}

func (PeripheralWhitelistItem) TableName() string { return "aurora_peripheral_whitelist" }

type PeripheralTempAllow struct {
	ID             uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID       uint64    `json:"deviceId" gorm:"column:device_id;index;not null"`
	CategoriesJSON string    `json:"-" gorm:"column:categories_json;type:text"`
	Reason         string    `json:"reason" gorm:"column:reason;size:255;default:''"`
	ExpiresAt      time.Time `json:"expiresAt" gorm:"column:expires_at;index;not null"`
	Revoked        bool      `json:"revoked" gorm:"column:revoked;not null;default:false"`
	CreatedBy      string    `json:"createdBy" gorm:"column:created_by;size:64;default:''"`
	CreatedAt      time.Time `json:"createdAt" gorm:"column:created_at;not null"`
}

func (PeripheralTempAllow) TableName() string { return "aurora_peripheral_temp_allow" }

type PeripheralAuditEvent struct {
	ID          uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID    uint64    `json:"deviceId" gorm:"column:device_id;index;not null"`
	Action      string    `json:"action" gorm:"column:action;size:32;index;not null"`
	Category    string    `json:"category" gorm:"column:category;size:32;index;not null"`
	DisplayName string    `json:"displayName" gorm:"column:display_name;size:191;default:''"`
	VID         string    `json:"vid" gorm:"column:vid;size:16;default:''"`
	PID         string    `json:"pid" gorm:"column:pid;size:16;default:''"`
	SerialNo    string    `json:"serialNo" gorm:"column:serial_no;size:128;default:''"`
	PolicyMode  string    `json:"policyMode" gorm:"column:policy_mode;size:32;default:''"`
	Engine      string    `json:"engine" gorm:"column:engine;size:32;default:''"`
	Message     string    `json:"message" gorm:"column:message;size:255;default:''"`
	OccurredAt  time.Time `json:"occurredAt" gorm:"column:occurred_at;index;not null"`
	CreatedAt   time.Time `json:"createdAt" gorm:"column:created_at;not null"`
}

func (PeripheralAuditEvent) TableName() string { return "aurora_peripheral_event" }

type PeripheralPolicyReceipt struct {
	ID               uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID         uint64    `json:"deviceId" gorm:"column:device_id;uniqueIndex;not null"`
	Engine           string    `json:"engine" gorm:"column:engine;size:32;default:''"`
	KylinKSCStatus   string    `json:"kylinKscStatus" gorm:"column:kylin_ksc_status;size:128;default:''"`
	AppliedRuleCount int       `json:"appliedRuleCount" gorm:"column:applied_rule_count;default:0"`
	LastError        string    `json:"lastError" gorm:"column:last_error;size:255;default:''"`
	AppliedAt        time.Time `json:"appliedAt" gorm:"column:applied_at;not null"`
}

func (PeripheralPolicyReceipt) TableName() string { return "aurora_peripheral_receipt" }

func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(
		&InventorySnapshot{},
		&InventoryObservedItem{},
		&InventoryChangeEvent{},
		&PeripheralControlPolicy{},
		&PeripheralWhitelistItem{},
		&PeripheralTempAllow{},
		&PeripheralAuditEvent{},
		&PeripheralPolicyReceipt{},
	)
}
