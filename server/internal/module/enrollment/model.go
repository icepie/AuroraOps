package enrollment

import (
	"time"

	"gorm.io/gorm"
)

const (
	BindingEnrolled = "enrolled"
	BindingConflict = "conflict"
	BindingRevoked  = "revoked"
)

const (
	FieldTypeShortText    = "short_text"
	FieldTypeLongText     = "long_text"
	FieldTypeRichText     = "richtext"
	FieldTypeInteger      = "integer"
	FieldTypeDecimal      = "decimal"
	FieldTypeSingleSelect = "single_select"
	FieldTypeMultiSelect  = "multi_select"
	FieldTypeRegion       = "region"
	FieldTypeImage        = "image"
)

// EnrollmentToken stores one-time, expirable, revocable enrollment tokens.
// Only the SHA-256 hash is persisted; plaintext is returned once upon issuance.
type EnrollmentToken struct {
	ID                 uint64     `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	TokenID            string     `json:"tokenId" gorm:"column:token_id;size:64;uniqueIndex;not null"`
	TokenHash          string     `json:"-" gorm:"column:token_hash;size:64;uniqueIndex;not null"`
	Label              string     `json:"label" gorm:"column:label;size:128;not null;default:''"`
	AllowedLocationIDs []uint64   `json:"allowedLocationIds,omitempty" gorm:"column:allowed_location_ids;type:text;serializer:json"`
	LocationHint       string     `json:"locationHint" gorm:"column:location_hint;size:128;not null;default:''"`
	CreatedByUserID    uint64     `json:"createdByUserId" gorm:"column:created_by_user_id;default:0"`
	CreatedByUsername  string     `json:"createdByUsername" gorm:"column:created_by_username;size:64;default:''"`
	ExpiresAt          time.Time  `json:"expiresAt" gorm:"column:expires_at;index;not null"`
	UsedAt             *time.Time `json:"usedAt" gorm:"column:used_at"`
	UsedByDeviceID     uint64     `json:"usedByDeviceId" gorm:"column:used_by_device_id;default:0"`
	UsedByDeviceUUID   string     `json:"usedByDeviceUuid" gorm:"column:used_by_device_uuid;size:64;default:''"`
	RevokedAt          *time.Time `json:"revokedAt" gorm:"column:revoked_at"`
	RevokedByUsername  string     `json:"revokedByUsername" gorm:"column:revoked_by_username;size:64;default:''"`
	RevokeReason       string     `json:"revokeReason" gorm:"column:revoke_reason;size:255;default:''"`
	CreatedAt          time.Time  `json:"createdAt" gorm:"column:created_at"`
}

func (EnrollmentToken) TableName() string { return "aurora_enrollment_token" }

// ProfileFieldDefinition stores administrator-defined registration fields.
// Disabling a field preserves historical values on already-enrolled devices.
type ProfileFieldDefinition struct {
	ID              uint64    `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	FieldKey        string    `json:"fieldKey" gorm:"column:field_key;size:64;uniqueIndex;not null"`
	Label           string    `json:"label" gorm:"column:label;size:128;not null"`
	Description     string    `json:"description" gorm:"column:description;size:255;default:''"`
	FieldType       string    `json:"fieldType" gorm:"column:field_type;size:32;not null"`
	Required        bool      `json:"required" gorm:"column:required;default:false"`
	Enabled         bool      `json:"enabled" gorm:"column:enabled;default:true"`
	Sort            int       `json:"sort" gorm:"column:sort;default:10"`
	TemplateVersion int       `json:"templateVersion" gorm:"column:template_version;default:1"`
	ConfigJSON      string    `json:"configJson" gorm:"column:config_json;type:text"`
	CreatedAt       time.Time `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt       time.Time `json:"updatedAt" gorm:"column:updated_at"`
}

func (ProfileFieldDefinition) TableName() string { return "aurora_profile_field" }

// DeviceEnrollment binds a persistent RFC 9562 UUIDv4 installation identity to
// a stable OpsDevice ID and tracks its opaque credential hash, conflict state,
// and server-authoritative profile version.
type DeviceEnrollment struct {
	ID                 uint64     `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	DeviceID           uint64     `json:"deviceId" gorm:"column:device_id;uniqueIndex;not null"`
	DeviceUUID         string     `json:"deviceUuid" gorm:"column:device_uuid;size:64;uniqueIndex;not null"`
	BindingState       string     `json:"bindingState" gorm:"column:binding_state;size:32;index;not null;default:'enrolled'"`
	CredentialHash     string     `json:"-" gorm:"column:credential_hash;size:64;not null"`
	ProfileVersion     int        `json:"profileVersion" gorm:"column:profile_version;not null;default:1"`
	ProfileValuesJSON  string     `json:"-" gorm:"column:profile_values_json;type:text"`
	ClientCore         string     `json:"clientCore" gorm:"column:client_core;size:32;default:''"`
	ClientGUI          string     `json:"clientGui" gorm:"column:client_gui;size:32;default:''"`
	EnrolledByTokenID  string     `json:"enrolledByTokenId" gorm:"column:enrolled_by_token_id;size:64;default:''"`
	EnrolledAt         time.Time  `json:"enrolledAt" gorm:"column:enrolled_at"`
	ConflictReason     string     `json:"conflictReason" gorm:"column:conflict_reason;size:255;default:''"`
	ConflictDetectedAt *time.Time `json:"conflictDetectedAt" gorm:"column:conflict_detected_at"`
	RevokedAt          *time.Time `json:"revokedAt" gorm:"column:revoked_at"`
	LastDiagnosticAt   *time.Time `json:"lastDiagnosticAt" gorm:"column:last_diagnostic_at"`
	UpdatedAt          time.Time  `json:"updatedAt" gorm:"column:updated_at"`
}

func (DeviceEnrollment) TableName() string { return "aurora_device_enrollment" }

// EnrollmentImage stores validated private PNG/JPEG assets referenced by file ID.
type EnrollmentImage struct {
	ID               uint64    `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	FileID           string    `json:"fileId" gorm:"column:file_id;size:64;uniqueIndex;not null"`
	StagingTokenHash string    `json:"-" gorm:"column:staging_token_hash;size:64;index;default:''"`
	DeviceID         uint64    `json:"deviceId" gorm:"column:device_id;index;default:0"`
	FieldKey         string    `json:"fieldKey" gorm:"column:field_key;size:64;default:''"`
	ContentType      string    `json:"contentType" gorm:"column:content_type;size:64;not null"`
	Width            int       `json:"width" gorm:"column:width;default:0"`
	Height           int       `json:"height" gorm:"column:height;default:0"`
	SizeBytes        int64     `json:"sizeBytes" gorm:"column:size_bytes;default:0"`
	SHA256           string    `json:"sha256" gorm:"column:sha256;size:64;not null"`
	StorageRelPath   string    `json:"-" gorm:"column:storage_rel_path;size:255;not null"`
	Committed        bool      `json:"committed" gorm:"column:committed;index;default:false"`
	ExpiresAt        time.Time `json:"expiresAt" gorm:"column:expires_at;index;not null"`
	CreatedAt        time.Time `json:"createdAt" gorm:"column:created_at"`
}

func (EnrollmentImage) TableName() string { return "aurora_enrollment_image" }

// DiagnosticLogRecord stores deduplicated, sanitized client diagnostic events.
type DiagnosticLogRecord struct {
	ID           uint64    `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	DeviceID     uint64    `json:"deviceId" gorm:"column:device_id;uniqueIndex:idx_diag_device_event;not null"`
	DeviceUUID   string    `json:"deviceUuid" gorm:"column:device_uuid;size:64;index;not null"`
	EventID      string    `json:"eventId" gorm:"column:event_id;size:96;uniqueIndex:idx_diag_device_event;not null"`
	Level        string    `json:"level" gorm:"column:level;size:16;index;not null"`
	Category     string    `json:"category" gorm:"column:category;size:64;default:''"`
	Message      string    `json:"message" gorm:"column:message;size:1024;not null"`
	MetadataJSON string    `json:"metadataJson" gorm:"column:metadata_json;type:text"`
	OccurredAt   time.Time `json:"occurredAt" gorm:"column:occurred_at;index"`
	ReceivedAt   time.Time `json:"receivedAt" gorm:"column:received_at;index"`
}

func (DiagnosticLogRecord) TableName() string { return "aurora_device_diag_log" }

// EnrollmentAuditLog captures every enrollment, revocation, conflict, schema
// change, and profile update for administrative auditability.
type EnrollmentAuditLog struct {
	ID         uint64    `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	Action     string    `json:"action" gorm:"column:action;size:64;index;not null"`
	ActorType  string    `json:"actorType" gorm:"column:actor_type;size:16;not null"`
	ActorID    string    `json:"actorId" gorm:"column:actor_id;size:128;not null"`
	DeviceID   uint64    `json:"deviceId" gorm:"column:device_id;index;default:0"`
	DeviceUUID string    `json:"deviceUuid" gorm:"column:device_uuid;size:64;index;default:''"`
	TokenID    string    `json:"tokenId" gorm:"column:token_id;size:64;index;default:''"`
	Summary    string    `json:"summary" gorm:"column:summary;size:255;not null"`
	DetailJSON string    `json:"detailJson" gorm:"column:detail_json;type:text"`
	CreatedAt  time.Time `json:"createdAt" gorm:"column:created_at;index"`
}

func (EnrollmentAuditLog) TableName() string { return "aurora_enrollment_audit" }

// EnrollmentAccessConfig stores the reusable 6–20 character device access password
// configured by administrators for enrolling new clients without one-time tokens.
// Only the bcrypt hash is persisted; plaintext is never stored or logged.
type EnrollmentAccessConfig struct {
	ID                 uint64    `json:"id" gorm:"primaryKey;column:id"`
	Enabled            bool      `json:"enabled" gorm:"column:enabled;not null;default:false"`
	PasswordHash       string    `json:"-" gorm:"column:password_hash;size:255;not null;default:''"`
	LocationHint       string    `json:"locationHint" gorm:"column:location_hint;size:128;not null;default:''"`
	AllowedLocationIDs []uint64  `json:"allowedLocationIds,omitempty" gorm:"column:allowed_location_ids;type:text;serializer:json"`
	UpdatedByUserID    uint64    `json:"updatedByUserId" gorm:"column:updated_by_user_id;default:0"`
	UpdatedByUsername  string    `json:"updatedByUsername" gorm:"column:updated_by_username;size:64;not null;default:''"`
	UpdatedAt          time.Time `json:"updatedAt" gorm:"column:updated_at"`
}

func (EnrollmentAccessConfig) TableName() string { return "aurora_enrollment_access_config" }

func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(
		&EnrollmentAccessConfig{},
		&EnrollmentToken{},
		&ProfileFieldDefinition{},
		&DeviceEnrollment{},
		&EnrollmentImage{},
		&DiagnosticLogRecord{},
		&EnrollmentAuditLog{},
	)
}
