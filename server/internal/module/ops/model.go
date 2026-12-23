package ops

import (
	"time"

	"gorm.io/gorm"
)

const (
	StatusEnabled  = 1
	StatusDisabled = 2

	LifecycleInUse       = "in_use"
	LifecycleIdle        = "idle"
	LifecycleMaintenance = "maintenance"
	LifecycleLoaned      = "loaned"
	LifecycleRetired     = "retired"
)

// OpsLocation maps to <prefix>ops_location.
type OpsLocation struct {
	ID        uint64         `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	Pid       uint64         `json:"pid" gorm:"column:pid;index;default:0"`
	Name      string         `json:"name" gorm:"column:name;size:64;not null"`
	Code      string         `json:"code" gorm:"column:code;size:64;index;default:''"`
	Type      string         `json:"type" gorm:"column:type;size:32;default:''"`
	Icon      string         `json:"icon" gorm:"column:icon;size:64;default:''"`
	Address   string         `json:"address" gorm:"column:address;size:255;default:''"`
	Level     int            `json:"level" gorm:"column:level;default:1"`
	Tree      string         `json:"tree" gorm:"column:tree;size:255;default:''"`
	Sort      int            `json:"sort" gorm:"column:sort;default:10"`
	Remark    string         `json:"remark" gorm:"column:remark;size:255;default:''"`
	Status    int            `json:"status" gorm:"column:status;default:1"`
	CreatedAt time.Time      `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt time.Time      `json:"updatedAt" gorm:"column:updated_at"`
	DeletedAt gorm.DeletedAt `json:"-" gorm:"column:deleted_at;index"`
}

// OpsDevice maps to <prefix>ops_device.
type OpsDevice struct {
	ID                uint64         `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	GroupID           uint64         `json:"groupId" gorm:"column:group_id;index;default:0"`
	DepartmentID      int64          `json:"departmentId" gorm:"column:department_id;index;not null;default:0"`
	LocationID        uint64         `json:"locationId" gorm:"column:location_id;index;default:0"`
	Name              string         `json:"name" gorm:"column:name;size:128;not null"`
	Hostname          string         `json:"hostname" gorm:"column:hostname;size:128;default:''"`
	IP                string         `json:"ip" gorm:"column:ip;size:64;default:''"`
	MacAddress        string         `json:"macAddress" gorm:"column:mac_address;size:64;default:''"`
	DeviceType        string         `json:"deviceType" gorm:"column:device_type;size:32;default:''"`
	OsName            string         `json:"osName" gorm:"column:os_name;size:128;default:''"`
	Architecture      string         `json:"architecture" gorm:"column:architecture;size:64;default:''"`
	KernelVersion     string         `json:"kernelVersion" gorm:"column:kernel_version;size:128;default:''"`
	ClientVersion     string         `json:"clientVersion" gorm:"column:client_version;size:64;default:''"`
	Location          string         `json:"location" gorm:"column:location;size:128;default:''"`
	HeartbeatAt       *time.Time     `json:"heartbeatAt" gorm:"column:heartbeat_at"`
	MonitorSnapshot   string         `json:"monitorSnapshot" gorm:"column:monitor_snapshot;type:text"`
	MonitorReportedAt *time.Time     `json:"monitorReportedAt" gorm:"column:monitor_reported_at"`
	DesktopProtocol   string         `json:"desktopProtocol" gorm:"column:desktop_protocol;size:16;default:''"`
	Sort              int            `json:"sort" gorm:"column:sort;default:10"`
	Remark            string         `json:"remark" gorm:"column:remark;size:255;default:''"`
	Status            int            `json:"status" gorm:"column:status;default:1"`
	CreatedAt         time.Time      `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt         time.Time      `json:"updatedAt" gorm:"column:updated_at"`
	DeletedAt         gorm.DeletedAt `json:"-" gorm:"column:deleted_at;index"`
}

// OpsDeviceGroup maps to <prefix>ops_device_group.
type OpsDeviceGroup struct {
	ID        uint64         `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	Name      string         `json:"name" gorm:"column:name;size:128;not null"`
	Sort      int            `json:"sort" gorm:"column:sort;default:10"`
	Remark    string         `json:"remark" gorm:"column:remark;size:255;default:''"`
	Status    int            `json:"status" gorm:"column:status;default:1"`
	CreatedAt time.Time      `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt time.Time      `json:"updatedAt" gorm:"column:updated_at"`
	DeletedAt gorm.DeletedAt `json:"-" gorm:"column:deleted_at;index"`
}

// OpsAsset maps to <prefix>ops_asset.
type OpsAsset struct {
	ID               uint64         `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	DeviceID         uint64         `json:"deviceId" gorm:"column:device_id;index;default:0"`
	DepartmentID     int64          `json:"departmentId" gorm:"column:department_id;index;not null;default:0"`
	LocationID       uint64         `json:"locationId" gorm:"column:location_id;index;default:0"`
	AssetCode        string         `json:"assetCode" gorm:"column:asset_code;size:64;index;default:''"`
	AssetType        string         `json:"assetType" gorm:"column:asset_type;size:64;index;default:''"`
	UniqueKey        string         `json:"uniqueKey" gorm:"column:unique_key;size:191;index;default:''"`
	AssetName        string         `json:"assetName" gorm:"column:asset_name;size:191;default:''"`
	Brand            string         `json:"brand" gorm:"column:brand;size:128;default:''"`
	Model            string         `json:"model" gorm:"column:model;size:191;default:''"`
	SerialNo         string         `json:"serialNo" gorm:"column:serial_no;size:191;default:''"`
	Specification    string         `json:"specification" gorm:"column:specification;type:text"`
	Custodian        string         `json:"custodian" gorm:"column:custodian;size:64;default:''"`
	LifecycleStatus  string         `json:"lifecycleStatus" gorm:"column:lifecycle_status;size:32;index;default:'in_use'"`
	IsPrimary        bool           `json:"isPrimary" gorm:"column:is_primary;index;default:false"`
	ObservedItemKey  string         `json:"observedItemKey" gorm:"column:observed_item_key;size:191;index;default:''"`
	Supplier         string         `json:"supplier" gorm:"column:supplier;size:128;default:''"`
	PurchasePrice    float64        `json:"purchasePrice" gorm:"column:purchase_price;default:0"`
	PurchaseDate     string         `json:"purchaseDate" gorm:"column:purchase_date;size:32;default:''"`
	WarrantyExpireAt string         `json:"warrantyExpireAt" gorm:"column:warranty_expire_at;size:32;index;default:''"`
	Source           string         `json:"source" gorm:"column:source;size:64;default:'manual'"`
	SyncHash         string         `json:"syncHash" gorm:"column:sync_hash;size:64;default:''"`
	LastSeenAt       *time.Time     `json:"lastSeenAt" gorm:"column:last_seen_at"`
	Sort             int            `json:"sort" gorm:"column:sort;default:10"`
	Remark           string         `json:"remark" gorm:"column:remark;size:255;default:''"`
	Status           int            `json:"status" gorm:"column:status;default:1"`
	CreatedAt        time.Time      `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt        time.Time      `json:"updatedAt" gorm:"column:updated_at"`
	DeletedAt        gorm.DeletedAt `json:"-" gorm:"column:deleted_at;index"`
}

func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(&OpsLocation{}, &OpsDeviceGroup{}, &OpsDevice{}, &OpsAsset{}, &OpsDesktopConfig{})
}
