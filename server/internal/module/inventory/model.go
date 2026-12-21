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
	OS     SectionPayload[OSInfo]     `json:"os"`
	CPU    SectionPayload[CPUInfo]    `json:"cpu"`
	Memory SectionPayload[MemoryInfo] `json:"memory"`
	Disks  SectionPayload[[]DiskInfo] `json:"disks"`
	GPUs   SectionPayload[[]GPUInfo]  `json:"gpus,omitempty"`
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
	ID             uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID       uint64    `json:"deviceId" gorm:"column:device_id;index;not null"`
	SnapshotID     string    `json:"snapshotId" gorm:"column:snapshot_id;size:128;index;not null"`
	PrevSnapshotID string    `json:"prevSnapshotId" gorm:"column:prev_snapshot_id;size:128;default:''"`
	Category       string    `json:"category" gorm:"column:category;size:32;not null"`
	ItemKey        string    `json:"itemKey" gorm:"column:item_key;size:191;not null"`
	ChangeType     string    `json:"changeType" gorm:"column:change_type;size:16;not null"`
	FieldLabel     string    `json:"fieldLabel" gorm:"column:field_label;size:128;not null"`
	BeforeValue    string    `json:"beforeValue" gorm:"column:before_value;size:255;default:''"`
	AfterValue     string    `json:"afterValue" gorm:"column:after_value;size:255;default:''"`
	BeforeState    string    `json:"beforeState" gorm:"column:before_state;size:32;not null"`
	AfterState     string    `json:"afterState" gorm:"column:after_state;size:32;not null"`
	Source         string    `json:"source" gorm:"column:source;size:128;not null"`
	OccurredAt     time.Time `json:"occurredAt" gorm:"column:occurred_at;not null"`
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
	SnapshotID    string                 `json:"snapshotId"`
	CollectedAt   time.Time              `json:"collectedAt"`
	ReceivedAt    time.Time              `json:"receivedAt"`
	Completeness  string                 `json:"completeness"`
	IsBaseline    bool                   `json:"isBaseline"`
	ChangeSummary string                 `json:"changeSummary"`
	AddedCount    int                    `json:"addedCount"`
	RemovedCount  int                    `json:"removedCount"`
	ModifiedCount int                    `json:"modifiedCount"`
	Events        []InventoryChangeEvent `json:"events"`
}

type DeviceInventoryView struct {
	DeviceID       uint64                  `json:"deviceId"`
	LatestSnapshot *InventorySnapshot      `json:"latestSnapshot"`
	ObservedItems  []InventoryObservedItem `json:"observedItems"`
	ManualAssets   []ops.OpsAsset          `json:"manualAssets"`
	ChangeBatches  []ChangeBatchDTO        `json:"changeBatches"`
}

func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(
		&InventorySnapshot{},
		&InventoryObservedItem{},
		&InventoryChangeEvent{},
	)
}
