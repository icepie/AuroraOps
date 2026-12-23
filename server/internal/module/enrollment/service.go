package enrollment

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	ErrTokenInvalid     = errors.New("enrollment token is invalid")
	ErrTokenExpired     = errors.New("enrollment token has expired")
	ErrTokenRevoked     = errors.New("enrollment token has been revoked")
	ErrTokenUsed        = errors.New("enrollment token has already been used")
	ErrDeviceAuthFailed = errors.New("device authentication failed")
	ErrDeviceRevoked    = errors.New("device binding has been revoked")
	ErrDeviceConflict   = errors.New("device UUID conflict detected")
	ErrVersionConflict  = errors.New("profile version conflict; reload before saving")
	ErrNotFound         = errors.New("record not found")
	ErrValidation       = errors.New("validation failed")
)

type Service struct {
	db               *gorm.DB
	tunnel           *tunnel.Manager
	storageDir       string
	serverName       string
	now              func() time.Time
	onDeviceEnrolled func(ctx context.Context, deviceID uint64)
}

func (s *Service) SetOnDeviceEnrolled(fn func(ctx context.Context, deviceID uint64)) {
	s.onDeviceEnrolled = fn
}

var imageFileIDPattern = regexp.MustCompile(`^img_[A-Za-z0-9_-]{8,128}$`)

// ValidateStorageDir validates that the configured enrollment image directory is
// non-empty and strictly separate from any configured staticAdminDir web root.
func ValidateStorageDir(storageDir, staticAdminDir string) (string, error) {
	trimmed := strings.TrimSpace(storageDir)
	if trimmed == "" {
		return "", fmt.Errorf("%w: missing enrollment image storage directory", ErrValidation)
	}
	absStorage, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("%w: resolve enrollment image directory: %v", ErrValidation, err)
	}
	if staticTrim := strings.TrimSpace(staticAdminDir); staticTrim != "" {
		absStatic, err := filepath.Abs(staticTrim)
		if err != nil {
			return "", fmt.Errorf("%w: resolve static admin directory: %v", ErrValidation, err)
		}
		if pathWithinOrEqual(absStorage, absStatic) || pathWithinOrEqual(absStatic, absStorage) {
			return "", fmt.Errorf("%w: enrollment image storage directory must be separate from staticAdminDir", ErrValidation)
		}
	}
	return absStorage, nil
}

func pathWithinOrEqual(target, root string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel))
}

func resolveContainedPath(storageDir, relPath string) (string, error) {
	cleanRel := strings.TrimSpace(relPath)
	if cleanRel == "" || cleanRel == "." || cleanRel == ".." || filepath.Base(cleanRel) != cleanRel || strings.ContainsAny(cleanRel, `/\`) {
		return "", ErrNotFound
	}
	absDir, err := filepath.Abs(storageDir)
	if err != nil {
		return "", ErrNotFound
	}
	full := filepath.Join(absDir, cleanRel)
	if !pathWithinOrEqual(full, absDir) || full == absDir {
		return "", ErrNotFound
	}
	return full, nil
}

func NewService(db *gorm.DB, tm *tunnel.Manager, storageDir, serverName string) *Service {
	if strings.TrimSpace(storageDir) == "" {
		storageDir = filepath.Join("storage", "enrollment-images")
	}
	if abs, err := filepath.Abs(strings.TrimSpace(storageDir)); err == nil {
		storageDir = abs
	}
	if strings.TrimSpace(serverName) == "" {
		serverName = "AuroraOps"
	}
	return &Service{
		db:         db,
		tunnel:     tm,
		storageDir: storageDir,
		serverName: serverName,
		now:        time.Now,
	}
}

func hashSecret(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func constantTimeHashEqual(a, b string) bool {
	if len(a) == 0 || len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func generateRandomToken(prefix string, byteLen int) (string, error) {
	buf := make([]byte, byteLen)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return prefix + base64.RawURLEncoding.EncodeToString(buf), nil
}

type IssueTokenInput struct {
	AllowedLocationIDs []uint64
	Label              string
	LocationHint       string
	TTLMinutes         int
	ActorUserID        uint64
	ActorUsername      string
}

type IssuedTokenResult struct {
	Token     EnrollmentToken `json:"token"`
	Plaintext string          `json:"enrollmentToken"`
}

func (s *Service) IssueToken(ctx context.Context, in IssueTokenInput) (*IssuedTokenResult, error) {
	if err := validateLocationScope(in.AllowedLocationIDs); err != nil {
		return nil, err
	}
	if in.TTLMinutes <= 0 {
		in.TTLMinutes = 30
	}
	if in.TTLMinutes > 24*60 {
		return nil, fmt.Errorf("%w: ttlMinutes cannot exceed 1440", ErrValidation)
	}
	tokenID, err := generateRandomToken("etok_", 12)
	if err != nil {
		return nil, err
	}
	plaintext, err := generateRandomToken("aops_enroll_", 24)
	if err != nil {
		return nil, err
	}
	now := s.now().UTC()
	rec := EnrollmentToken{
		TokenID:            tokenID,
		TokenHash:          hashSecret(plaintext),
		Label:              strings.TrimSpace(in.Label),
		LocationHint:       strings.TrimSpace(in.LocationHint),
		AllowedLocationIDs: append([]uint64(nil), in.AllowedLocationIDs...),
		CreatedByUserID:    in.ActorUserID,
		CreatedByUsername:  strings.TrimSpace(in.ActorUsername),
		ExpiresAt:          now.Add(time.Duration(in.TTLMinutes) * time.Minute),
		CreatedAt:          now,
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, id := range rec.AllowedLocationIDs {
			option, err := resolveLocation(tx, id, true)
			if err != nil {
				return err
			}
			if option == nil {
				return fmt.Errorf("%w: an allowed enrollment location is unavailable", ErrValidation)
			}
		}
		if err := tx.Create(&rec).Error; err != nil {
			return err
		}
		return s.writeAudit(tx, EnrollmentAuditLog{
			Action:    "token.issue",
			ActorType: "admin",
			ActorID:   rec.CreatedByUsername,
			TokenID:   rec.TokenID,
			Summary:   fmt.Sprintf("Issued one-time enrollment token %s (%s)", rec.TokenID, rec.Label),
			DetailJSON: mustJSON(map[string]any{
				"expiresAt":          rec.ExpiresAt,
				"locationHint":       rec.LocationHint,
				"allowedLocationIds": rec.AllowedLocationIDs,
			}),
			CreatedAt: now,
		})
	})
	if err != nil {
		return nil, err
	}
	return &IssuedTokenResult{Token: rec, Plaintext: plaintext}, nil
}

func (s *Service) RevokeToken(ctx context.Context, tokenID, reason, actorUsername string) error {
	tokenID = strings.TrimSpace(tokenID)
	if tokenID == "" {
		return fmt.Errorf("%w: tokenId is required", ErrValidation)
	}
	now := s.now().UTC()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var tok EnrollmentToken
		if err := tx.Where("token_id = ?", tokenID).First(&tok).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if tok.UsedAt != nil {
			return ErrTokenUsed
		}
		if tok.RevokedAt != nil {
			return nil
		}
		if err := tx.Model(&tok).Updates(map[string]any{
			"revoked_at":          &now,
			"revoked_by_username": strings.TrimSpace(actorUsername),
			"revoke_reason":       strings.TrimSpace(reason),
		}).Error; err != nil {
			return err
		}
		return s.writeAudit(tx, EnrollmentAuditLog{
			Action:     "token.revoke",
			ActorType:  "admin",
			ActorID:    strings.TrimSpace(actorUsername),
			TokenID:    tok.TokenID,
			Summary:    fmt.Sprintf("Revoked enrollment token %s", tok.TokenID),
			DetailJSON: mustJSON(map[string]any{"reason": strings.TrimSpace(reason)}),
			CreatedAt:  now,
		})
	})
}

func (s *Service) ListTokens(ctx context.Context) ([]EnrollmentToken, error) {
	var list []EnrollmentToken
	if err := s.db.WithContext(ctx).Order("id DESC").Limit(200).Find(&list).Error; err != nil {
		return nil, err
	}
	return list, nil
}

func (s *Service) verifyUsableToken(tx *gorm.DB, plaintext string) (*EnrollmentToken, error) {
	plaintext = strings.TrimSpace(plaintext)
	if plaintext == "" {
		if openTok, allowed, err := s.openEnrollmentToken(tx); err != nil {
			return nil, err
		} else if allowed {
			return openTok, nil
		}
		return nil, ErrTokenInvalid
	}
	if accessTok, matched, err := s.matchAccessPassword(tx, plaintext); err != nil {
		return nil, err
	} else if matched {
		return accessTok, nil
	}
	var tok EnrollmentToken
	err := tx.Where("token_hash = ?", hashSecret(plaintext)).First(&tok).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrTokenInvalid
		}
		return nil, err
	}
	if tok.RevokedAt != nil {
		return nil, ErrTokenRevoked
	}
	if tok.UsedAt != nil {
		return nil, ErrTokenUsed
	}
	if s.now().UTC().After(tok.ExpiresAt) {
		return nil, ErrTokenExpired
	}
	return &tok, nil
}

func (s *Service) SaveFieldDefinition(ctx context.Context, def ProfileFieldDefinition, actorUsername string) (*ProfileFieldDefinition, error) {
	if _, err := ValidateFieldDefinition(&def); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrValidation, err)
	}
	now := s.now().UTC()
	var saved ProfileFieldDefinition
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var maxVer int
		tx.Model(&ProfileFieldDefinition{}).Select("COALESCE(MAX(template_version), 0)").Scan(&maxVer)
		nextVer := maxVer + 1

		var existing ProfileFieldDefinition
		err := tx.Where("field_key = ?", def.FieldKey).First(&existing).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			def.TemplateVersion = nextVer
			def.CreatedAt = now
			def.UpdatedAt = now
			if err := tx.Create(&def).Error; err != nil {
				return err
			}
			saved = def
		} else if err != nil {
			return err
		} else {
			existing.Label = def.Label
			existing.Description = def.Description
			existing.FieldType = def.FieldType
			existing.Required = def.Required
			existing.Enabled = def.Enabled
			existing.Sort = def.Sort
			existing.ConfigJSON = def.ConfigJSON
			existing.TemplateVersion = nextVer
			existing.UpdatedAt = now
			if err := tx.Save(&existing).Error; err != nil {
				return err
			}
			saved = existing
		}
		return s.writeAudit(tx, EnrollmentAuditLog{
			Action:    "schema.update",
			ActorType: "admin",
			ActorID:   strings.TrimSpace(actorUsername),
			Summary:   fmt.Sprintf("Saved profile field %s (%s, enabled=%v, required=%v)", saved.FieldKey, saved.FieldType, saved.Enabled, saved.Required),
			DetailJSON: mustJSON(map[string]any{
				"fieldKey":        saved.FieldKey,
				"fieldType":       saved.FieldType,
				"required":        saved.Required,
				"enabled":         saved.Enabled,
				"templateVersion": saved.TemplateVersion,
			}),
			CreatedAt: now,
		})
	})
	if err != nil {
		return nil, err
	}
	return &saved, nil
}

func (s *Service) ListFieldDefinitions(ctx context.Context, enabledOnly bool) ([]ProfileFieldDefinition, int, error) {
	q := s.db.WithContext(ctx).Model(&ProfileFieldDefinition{})
	if enabledOnly {
		q = q.Where("enabled = ?", true)
	}
	var list []ProfileFieldDefinition
	if err := q.Order("sort ASC, id ASC").Find(&list).Error; err != nil {
		return nil, 0, err
	}
	var maxVer int
	s.db.WithContext(ctx).Model(&ProfileFieldDefinition{}).Select("COALESCE(MAX(template_version), 1)").Scan(&maxVer)
	if maxVer <= 0 {
		maxVer = 1
	}
	return list, maxVer, nil
}

type SchemaResponse struct {
	Locations       []EnrollmentLocationOption `json:"locations"`
	ProtocolVersion string                     `json:"protocolVersion"`
	ServerName      string                     `json:"serverName"`
	TemplateVersion int                        `json:"templateVersion"`
	LocationHint    string                     `json:"locationHint"`
	Fields          []ProfileFieldDefinition   `json:"fields"`
}

func (s *Service) GetEnrollmentSchema(ctx context.Context, enrollmentToken string) (*SchemaResponse, error) {
	tx := s.db.WithContext(ctx)
	tok, err := s.verifyUsableToken(tx, enrollmentToken)
	if err != nil {
		return nil, err
	}
	locations := make([]EnrollmentLocationOption, 0, len(tok.AllowedLocationIDs))
	for _, id := range tok.AllowedLocationIDs {
		option, err := resolveLocation(tx, id, false)
		if err != nil {
			return nil, err
		}
		if option != nil {
			locations = append(locations, *option)
		}
	}
	fields, ver, err := s.ListFieldDefinitions(ctx, true)
	if err != nil {
		return nil, err
	}
	return &SchemaResponse{
		Locations:       locations,
		ProtocolVersion: "1",
		ServerName:      s.serverName,
		TemplateVersion: ver,
		LocationHint:    tok.LocationHint,
		Fields:          fields,
	}, nil
}

// StageImage validates and stores an uploaded PNG/JPEG bound either to an active
// one-time enrollment token or to an already-enrolled device credential.
func (s *Service) StageImage(ctx context.Context, enrollmentToken, deviceUUID, deviceCredential, fieldKey string, data []byte) (*EnrollmentImage, error) {
	fieldKey = strings.TrimSpace(strings.ToLower(fieldKey))
	var def ProfileFieldDefinition
	if err := s.db.WithContext(ctx).Where("field_key = ? AND enabled = ?", fieldKey, true).First(&def).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, fmt.Errorf("%w: image field %q not found or disabled", ErrValidation, fieldKey)
		}
		return nil, err
	}
	if def.FieldType != FieldTypeImage {
		return nil, fmt.Errorf("%w: field %q is not an image field", ErrValidation, fieldKey)
	}
	var cfg FieldConfig
	if def.ConfigJSON != "" {
		_ = json.Unmarshal([]byte(def.ConfigJSON), &cfg)
	}

	var tokenHash string
	var deviceID uint64
	var actorType, actorID string

	if strings.TrimSpace(enrollmentToken) != "" || (strings.TrimSpace(deviceUUID) == "" && strings.TrimSpace(deviceCredential) == "") {
		tok, err := s.verifyUsableToken(s.db.WithContext(ctx), enrollmentToken)
		if err != nil {
			return nil, err
		}
		tokenHash = tok.TokenHash
		actorType = "device"
		actorID = "token:" + tok.TokenID
	} else {
		binding, err := s.authenticateDevice(ctx, deviceUUID, deviceCredential)
		if err != nil {
			return nil, err
		}
		deviceID = binding.DeviceID
		actorType = "device"
		actorID = binding.DeviceUUID
	}

	contentType, w, h, err := ValidateUploadedImage(data, cfg.MaxImageBytes)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrValidation, err)
	}

	fileID, err := generateRandomToken("img_", 16)
	if err != nil {
		return nil, err
	}
	ext := ".png"
	if contentType == "image/jpeg" {
		ext = ".jpg"
	}
	if err := os.MkdirAll(s.storageDir, 0700); err != nil {
		return nil, fmt.Errorf("create image storage dir: %w", err)
	}
	relPath := fileID + ext
	fullPath := filepath.Join(s.storageDir, relPath)
	if err := os.WriteFile(fullPath, data, 0600); err != nil {
		return nil, fmt.Errorf("write image file: %w", err)
	}

	sum := sha256.Sum256(data)
	now := s.now().UTC()
	rec := EnrollmentImage{
		FileID:           fileID,
		StagingTokenHash: tokenHash,
		DeviceID:         deviceID,
		FieldKey:         fieldKey,
		ContentType:      contentType,
		Width:            w,
		Height:           h,
		SizeBytes:        int64(len(data)),
		SHA256:           hex.EncodeToString(sum[:]),
		StorageRelPath:   relPath,
		Committed:        false,
		ExpiresAt:        now.Add(2 * time.Hour),
		CreatedAt:        now,
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&rec).Error; err != nil {
			return err
		}
		return s.writeAudit(tx, EnrollmentAuditLog{
			Action:    "image.stage",
			ActorType: actorType,
			ActorID:   actorID,
			DeviceID:  deviceID,
			Summary:   fmt.Sprintf("Staged image %s for field %s (%dx%d, %d bytes)", rec.FileID, fieldKey, w, h, len(data)),
			CreatedAt: now,
		})
	})
	if err != nil {
		_ = os.Remove(fullPath)
		return nil, err
	}
	return &rec, nil
}

func (s *Service) CleanupExpiredStagedImages(ctx context.Context) (int, error) {
	now := s.now().UTC()
	var expired []EnrollmentImage
	if err := s.db.WithContext(ctx).Where("committed = ? AND expires_at < ?", false, now).Find(&expired).Error; err != nil {
		return 0, err
	}
	removed := 0
	for _, img := range expired {
		_ = os.Remove(filepath.Join(s.storageDir, img.StorageRelPath))
		if err := s.db.WithContext(ctx).Delete(&img).Error; err == nil {
			removed++
		}
	}
	return removed, nil
}

func (s *Service) ReadImage(ctx context.Context, fileID string) (*EnrollmentImage, []byte, error) {
	cleanID := strings.TrimSpace(fileID)
	if !imageFileIDPattern.MatchString(cleanID) {
		return nil, nil, fmt.Errorf("%w: invalid image fileId", ErrValidation)
	}
	var img EnrollmentImage
	if err := s.db.WithContext(ctx).Where("file_id = ?", cleanID).First(&img).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, ErrNotFound
		}
		return nil, nil, err
	}
	fullPath, err := resolveContainedPath(s.storageDir, img.StorageRelPath)
	if err != nil {
		return nil, nil, ErrNotFound
	}
	data, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, nil, ErrNotFound
	}
	return &img, data, nil
}

// ReadCommittedDeviceImage enforces device scoping and committed-only visibility
// for admin image viewing. Uncommitted staged uploads and cross-device mismatches
// return ErrNotFound (default deny).
func (s *Service) ReadCommittedDeviceImage(ctx context.Context, deviceID uint64, fileID string) (*EnrollmentImage, []byte, error) {
	if deviceID == 0 {
		return nil, nil, fmt.Errorf("%w: deviceId is required", ErrValidation)
	}
	cleanID := strings.TrimSpace(fileID)
	if !imageFileIDPattern.MatchString(cleanID) {
		return nil, nil, fmt.Errorf("%w: invalid image fileId", ErrValidation)
	}
	var img EnrollmentImage
	if err := s.db.WithContext(ctx).
		Where("file_id = ? AND device_id = ? AND committed = ?", cleanID, deviceID, true).
		First(&img).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, ErrNotFound
		}
		return nil, nil, err
	}
	fullPath, err := resolveContainedPath(s.storageDir, img.StorageRelPath)
	if err != nil {
		return nil, nil, ErrNotFound
	}
	data, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, nil, ErrNotFound
	}
	return &img, data, nil
}

type RegisterDeviceInput struct {
	LocationID      uint64         `json:"locationId"`
	EnrollmentToken string         `json:"enrollmentToken"`
	DeviceUUID      string         `json:"deviceUuid"`
	DeviceName      string         `json:"deviceName"`
	Location        string         `json:"location"`
	Hostname        string         `json:"hostname"`
	IP              string         `json:"ip"`
	MacAddress      string         `json:"macAddress"`
	OsName          string         `json:"osName"`
	Architecture    string         `json:"architecture"`
	KernelVersion   string         `json:"kernelVersion"`
	ClientVersion   string         `json:"clientVersion"`
	ClientCore      string         `json:"clientCore"`
	ClientGUI       string         `json:"clientGui"`
	ProfileValues   map[string]any `json:"profileValues"`
}

type RegisterDeviceResult struct {
	LocationID       uint64         `json:"locationId,omitempty"`
	Location         string         `json:"location"`
	DeviceID         uint64         `json:"deviceId"`
	DeviceUUID       string         `json:"deviceUuid"`
	BindingState     string         `json:"bindingState"`
	Online           bool           `json:"online"`
	ProfileVersion   int            `json:"profileVersion"`
	ProfileValues    map[string]any `json:"profileValues"`
	DeviceCredential string         `json:"deviceCredential"`
	EnrolledAt       time.Time      `json:"enrolledAt"`
}

// RegisterDevice performs the single-use, certificate-verified enrollment closure.
// It NEVER marks the device online; online status requires an authenticated management connection.
func (s *Service) RegisterDevice(ctx context.Context, in RegisterDeviceInput) (*RegisterDeviceResult, error) {
	cleanUUID, err := ValidateUUIDv4(in.DeviceUUID)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrValidation, err)
	}
	deviceName := strings.TrimSpace(in.DeviceName)
	if deviceName == "" || len([]rune(deviceName)) > 128 {
		return nil, fmt.Errorf("%w: deviceName is required and must be <= 128 characters", ErrValidation)
	}
	location := strings.TrimSpace(in.Location)
	if len([]rune(location)) > 128 {
		return nil, fmt.Errorf("%w: location must be <= 128 characters", ErrValidation)
	}

	now := s.now().UTC()
	var result *RegisterDeviceResult
	var conflictErr error

	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		tok, err := s.verifyUsableToken(tx, in.EnrollmentToken)
		if err != nil {
			return err
		}

		selected, err := selectedEnrollmentLocation(tx, tok, in.LocationID)
		if err != nil {
			return err
		}
		if selected != nil {
			location = selected.Label
		}

		// Check whether this UUID already exists; duplicate UUID with a new enrollment
		// attempt MUST NOT silently overwrite or hijack the existing device.
		var existing DeviceEnrollment
		err = tx.Where("device_uuid = ?", cleanUUID).First(&existing).Error
		if err == nil {
			reason := fmt.Sprintf("duplicate enrollment attempt for UUID %s using token %s", cleanUUID, tok.TokenID)
			if updErr := tx.Model(&existing).Updates(map[string]any{
				"binding_state":        BindingConflict,
				"conflict_reason":      reason,
				"conflict_detected_at": &now,
				"updated_at":           now,
			}).Error; updErr != nil {
				return updErr
			}
			if auditErr := s.writeAudit(tx, EnrollmentAuditLog{
				Action:     "device.conflict",
				ActorType:  "device",
				ActorID:    cleanUUID,
				DeviceID:   existing.DeviceID,
				DeviceUUID: cleanUUID,
				TokenID:    tok.TokenID,
				Summary:    reason,
				CreatedAt:  now,
			}); auditErr != nil {
				return auditErr
			}
			conflictErr = ErrDeviceConflict
			return nil // commit conflict flag + audit log cleanly!
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		var defs []ProfileFieldDefinition
		if err := tx.Where("enabled = ?", true).Order("sort ASC, id ASC").Find(&defs).Error; err != nil {
			return err
		}

		normalizedVals, imageIDs, err := ValidateAndNormalizeProfileValues(defs, in.ProfileValues, nil, func(fieldKey, fileID string) error {
			var img EnrollmentImage
			if err := tx.Where("file_id = ?", fileID).First(&img).Error; err != nil {
				return errors.New("image not found")
			}
			if img.FieldKey != fieldKey {
				return errors.New("image belongs to a different field")
			}
			if img.Committed {
				return errors.New("image already bound to another device")
			}
			if !constantTimeHashEqual(img.StagingTokenHash, tok.TokenHash) {
				return errors.New("image staging authorization mismatch")
			}
			if now.After(img.ExpiresAt) {
				return errors.New("staged image has expired")
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("%w: %v", ErrValidation, err)
		}

		// Consume one-time token atomically; reusable access passwords have tok.ID == 0.
		if tok.ID > 0 {
			res := tx.Model(&EnrollmentToken{}).
				Where("id = ? AND used_at IS NULL AND revoked_at IS NULL", tok.ID).
				Update("used_at", &now)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected != 1 {
				return ErrTokenUsed
			}
		}

		// Create OpsDevice with HeartbeatAt = nil (never forge online status!).
		dev := ops.OpsDevice{
			LocationID:    in.LocationID,
			Name:          deviceName,
			Hostname:      strings.TrimSpace(in.Hostname),
			IP:            strings.TrimSpace(in.IP),
			MacAddress:    strings.TrimSpace(in.MacAddress),
			DeviceType:    "managed_client",
			OsName:        strings.TrimSpace(in.OsName),
			Architecture:  strings.TrimSpace(in.Architecture),
			KernelVersion: strings.TrimSpace(in.KernelVersion),
			ClientVersion: strings.TrimSpace(in.ClientVersion),
			Location:      location,
			HeartbeatAt:   nil,
			Status:        ops.StatusEnabled,
		}
		if err := tx.Create(&dev).Error; err != nil {
			return err
		}

		credential, err := generateRandomToken("aops_dev_", 32)
		if err != nil {
			return err
		}

		binding := DeviceEnrollment{
			DeviceID:          dev.ID,
			DeviceUUID:        cleanUUID,
			BindingState:      BindingEnrolled,
			CredentialHash:    hashSecret(credential),
			ProfileVersion:    1,
			ProfileValuesJSON: mustJSON(normalizedVals),
			ClientCore:        strings.TrimSpace(in.ClientCore),
			ClientGUI:         strings.TrimSpace(in.ClientGUI),
			EnrolledByTokenID: tok.TokenID,
			EnrolledAt:        now,
			UpdatedAt:         now,
		}
		if err := tx.Create(&binding).Error; err != nil {
			return err
		}

		if tok.ID > 0 {
			if err := tx.Model(&EnrollmentToken{}).Where("id = ?", tok.ID).Updates(map[string]any{
				"used_by_device_id":   dev.ID,
				"used_by_device_uuid": cleanUUID,
			}).Error; err != nil {
				return err
			}
		}

		for _, fid := range imageIDs {
			if err := tx.Model(&EnrollmentImage{}).Where("file_id = ?", fid).Updates(map[string]any{
				"device_id": dev.ID,
				"committed": true,
			}).Error; err != nil {
				return err
			}
		}

		if err := s.writeAudit(tx, EnrollmentAuditLog{
			Action:     "device.enroll",
			ActorType:  "device",
			ActorID:    cleanUUID,
			DeviceID:   dev.ID,
			DeviceUUID: cleanUUID,
			TokenID:    tok.TokenID,
			Summary:    fmt.Sprintf("Enrolled device #%d (%s) via token %s", dev.ID, dev.Name, tok.TokenID),
			DetailJSON: mustJSON(map[string]any{
				"clientCore": binding.ClientCore,
				"clientGui":  binding.ClientGUI,
				"location":   dev.Location,
				"locationId": dev.LocationID,
			}),
			CreatedAt: now,
		}); err != nil {
			return err
		}

		result = &RegisterDeviceResult{
			LocationID:       dev.LocationID,
			Location:         dev.Location,
			DeviceID:         dev.ID,
			DeviceUUID:       cleanUUID,
			BindingState:     BindingEnrolled,
			Online:           false,
			ProfileVersion:   1,
			ProfileValues:    normalizedVals,
			DeviceCredential: credential,
			EnrolledAt:       now,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if conflictErr != nil {
		return nil, conflictErr
	}
	if s.onDeviceEnrolled != nil && result != nil && result.DeviceID > 0 {
		go s.onDeviceEnrolled(context.Background(), result.DeviceID)
	}
	return result, nil
}

// AuthenticateDevice verifies an enrolled device's UUIDv4 and credential hash
// using constant-time comparison and rejects revoked or conflicted bindings.
func (s *Service) AuthenticateDevice(ctx context.Context, deviceUUID, credential string) (*DeviceEnrollment, error) {
	return s.authenticateDevice(ctx, deviceUUID, credential)
}

func (s *Service) authenticateDevice(ctx context.Context, deviceUUID, credential string) (*DeviceEnrollment, error) {
	cleanUUID, err := ValidateUUIDv4(deviceUUID)
	if err != nil {
		return nil, ErrDeviceAuthFailed
	}
	credential = strings.TrimSpace(credential)
	if credential == "" {
		return nil, ErrDeviceAuthFailed
	}
	var binding DeviceEnrollment
	if err := s.db.WithContext(ctx).Where("device_uuid = ?", cleanUUID).First(&binding).Error; err != nil {
		return nil, ErrDeviceAuthFailed
	}
	if binding.BindingState == BindingRevoked {
		return nil, ErrDeviceRevoked
	}
	if binding.BindingState == BindingConflict {
		return nil, ErrDeviceConflict
	}
	if !constantTimeHashEqual(binding.CredentialHash, hashSecret(credential)) {
		return nil, ErrDeviceAuthFailed
	}
	return &binding, nil
}

type ClientLocationNode struct {
	ID   uint64 `json:"id"`
	PID  uint64 `json:"pid"`
	Name string `json:"name"`
	Path string `json:"path"`
}

type DeviceProfilePayload struct {
	LocationID     uint64                   `json:"locationId,omitempty"`
	DeviceID       uint64                   `json:"deviceId"`
	DeviceUUID     string                   `json:"deviceUuid"`
	DeviceName     string                   `json:"deviceName"`
	Location       string                   `json:"location"`
	LocationTree   []ClientLocationNode     `json:"locationTree,omitempty"`
	BindingState   string                   `json:"bindingState"`
	Online         bool                     `json:"online"`
	ProfileVersion int                      `json:"profileVersion"`
	ProfileValues  map[string]any           `json:"profileValues"`
	Fields         []ProfileFieldDefinition `json:"fields"`
}

func (s *Service) listEnabledLocationTree(ctx context.Context) []ClientLocationNode {
	var rows []ops.OpsLocation
	if err := s.db.WithContext(ctx).Where("status = ?", ops.StatusEnabled).Order("sort ASC, id ASC").Find(&rows).Error; err != nil || len(rows) == 0 {
		return nil
	}
	byID := make(map[uint64]ops.OpsLocation, len(rows))
	for _, r := range rows {
		byID[r.ID] = r
	}
	resolvePath := func(id uint64) string {
		parts := make([]string, 0, 6)
		seen := make(map[uint64]bool, 6)
		cur := id
		for cur != 0 && !seen[cur] && len(parts) < 10 {
			seen[cur] = true
			node, ok := byID[cur]
			if !ok {
				break
			}
			parts = append(parts, node.Name)
			cur = node.Pid
		}
		for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
			parts[i], parts[j] = parts[j], parts[i]
		}
		return strings.Join(parts, " / ")
	}
	out := make([]ClientLocationNode, 0, len(rows))
	for _, r := range rows {
		out = append(out, ClientLocationNode{
			ID:   r.ID,
			PID:  r.Pid,
			Name: r.Name,
			Path: resolvePath(r.ID),
		})
	}
	return out
}

func (s *Service) GetClientProfile(ctx context.Context, deviceUUID, credential string) (*DeviceProfilePayload, error) {
	binding, err := s.authenticateDevice(ctx, deviceUUID, credential)
	if err != nil {
		return nil, err
	}
	var dev ops.OpsDevice
	if err := s.db.WithContext(ctx).First(&dev, binding.DeviceID).Error; err != nil {
		return nil, ErrNotFound
	}
	fields, _, err := s.ListFieldDefinitions(ctx, true)
	if err != nil {
		return nil, err
	}
	return &DeviceProfilePayload{
		DeviceID:       dev.ID,
		DeviceUUID:     binding.DeviceUUID,
		DeviceName:     dev.Name,
		LocationID:     dev.LocationID,
		Location:       dev.Location,
		LocationTree:   s.listEnabledLocationTree(ctx),
		BindingState:   binding.BindingState,
		Online:         s.isDeviceOnline(dev),
		ProfileVersion: binding.ProfileVersion,
		ProfileValues:  parseProfileValues(binding.ProfileValuesJSON),
		Fields:         fields,
	}, nil
}

type UpdateProfileInput struct {
	DeviceName      string         `json:"deviceName"`
	LocationID      *uint64        `json:"locationId,omitempty"`
	Location        string         `json:"location"`
	ExpectedVersion int            `json:"expectedVersion"`
	ProfileValues   map[string]any `json:"profileValues"`
}

func (s *Service) UnregisterClientDevice(ctx context.Context, deviceUUID, credential string) error {
	binding, err := s.authenticateDevice(ctx, deviceUUID, credential)
	if err != nil {
		return err
	}
	now := s.now().UTC()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&DeviceEnrollment{}).Where("id = ?", binding.ID).Updates(map[string]any{
			"binding_state":   BindingRevoked,
			"credential_hash": "",
			"revoked_at":      &now,
			"updated_at":      now,
		}).Error; err != nil {
			return err
		}
		return s.writeAudit(tx, EnrollmentAuditLog{
			Action:     "device.client_unregister",
			ActorType:  "device",
			ActorID:    binding.DeviceUUID,
			DeviceID:   binding.DeviceID,
			DeviceUUID: binding.DeviceUUID,
			Summary:    fmt.Sprintf("Device #%d unregistered from client", binding.DeviceID),
			DetailJSON: "{}",
			CreatedAt:  now,
		})
	})
}

func (s *Service) UpdateClientProfile(ctx context.Context, deviceUUID, credential string, in UpdateProfileInput) (*DeviceProfilePayload, error) {
	binding, err := s.authenticateDevice(ctx, deviceUUID, credential)
	if err != nil {
		return nil, err
	}
	return s.updateDeviceProfileInternal(ctx, binding.DeviceID, in, "device", binding.DeviceUUID, "profile.client_update")
}

func (s *Service) UpdateAdminDeviceProfile(ctx context.Context, deviceID uint64, in UpdateProfileInput, actorUsername string) (*DeviceProfilePayload, error) {
	return s.updateDeviceProfileInternal(ctx, deviceID, in, "admin", strings.TrimSpace(actorUsername), "profile.admin_update")
}

func (s *Service) updateDeviceProfileInternal(ctx context.Context, deviceID uint64, in UpdateProfileInput, actorType, actorID, action string) (*DeviceProfilePayload, error) {
	deviceName := strings.TrimSpace(in.DeviceName)
	if deviceName == "" || len([]rune(deviceName)) > 128 {
		return nil, fmt.Errorf("%w: deviceName is required and must be <= 128 characters", ErrValidation)
	}
	location := strings.TrimSpace(in.Location)
	if len([]rune(location)) > 128 {
		return nil, fmt.Errorf("%w: location must be <= 128 characters", ErrValidation)
	}

	now := s.now().UTC()
	var updatedPayload *DeviceProfilePayload

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var binding DeviceEnrollment
		if err := tx.Where("device_id = ?", deviceID).First(&binding).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if binding.BindingState == BindingRevoked {
			return ErrDeviceRevoked
		}
		if in.ExpectedVersion > 0 && binding.ProfileVersion != in.ExpectedVersion {
			return ErrVersionConflict
		}

		var defs []ProfileFieldDefinition
		if err := tx.Where("enabled = ?", true).Order("sort ASC, id ASC").Find(&defs).Error; err != nil {
			return err
		}
		existingVals := parseProfileValues(binding.ProfileValuesJSON)
		normalizedVals, imageIDs, err := ValidateAndNormalizeProfileValues(defs, in.ProfileValues, existingVals, func(fieldKey, fileID string) error {
			var img EnrollmentImage
			if err := tx.Where("file_id = ?", fileID).First(&img).Error; err != nil {
				return errors.New("image not found")
			}
			if img.FieldKey != fieldKey {
				return errors.New("image belongs to a different field")
			}
			if img.DeviceID != 0 && img.DeviceID != binding.DeviceID {
				return errors.New("image belongs to another device")
			}
			if !img.Committed && now.After(img.ExpiresAt) {
				return errors.New("staged image has expired")
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("%w: %v", ErrValidation, err)
		}

		nextVersion := binding.ProfileVersion + 1
		res := tx.Model(&DeviceEnrollment{}).
			Where("id = ? AND profile_version = ?", binding.ID, binding.ProfileVersion).
			Updates(map[string]any{
				"profile_version":     nextVersion,
				"profile_values_json": mustJSON(normalizedVals),
				"updated_at":          now,
			})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return ErrVersionConflict
		}

		devUpdates := map[string]any{
			"name":     deviceName,
			"location": location,
		}
		if in.LocationID != nil {
			locID := *in.LocationID
			if locID > 0 {
				var loc ops.OpsLocation
				if err := tx.Where("id = ? AND status = ?", locID, ops.StatusEnabled).First(&loc).Error; err != nil {
					return fmt.Errorf("%w: 所选位置不存在或已停用", ErrValidation)
				}
				devUpdates["location_id"] = locID
				if location == "" {
					for _, node := range s.listEnabledLocationTree(ctx) {
						if node.ID == locID {
							devUpdates["location"] = node.Path
							location = node.Path
							break
						}
					}
				}
			} else {
				devUpdates["location_id"] = uint64(0)
			}
		}
		if err := tx.Model(&ops.OpsDevice{}).Where("id = ?", binding.DeviceID).Updates(devUpdates).Error; err != nil {
			return err
		}

		for _, fid := range imageIDs {
			if err := tx.Model(&EnrollmentImage{}).Where("file_id = ?", fid).Updates(map[string]any{
				"device_id": binding.DeviceID,
				"committed": true,
			}).Error; err != nil {
				return err
			}
		}

		if err := s.writeAudit(tx, EnrollmentAuditLog{
			Action:     action,
			ActorType:  actorType,
			ActorID:    actorID,
			DeviceID:   binding.DeviceID,
			DeviceUUID: binding.DeviceUUID,
			Summary:    fmt.Sprintf("Updated profile for device #%d to v%d", binding.DeviceID, nextVersion),
			DetailJSON: mustJSON(map[string]any{
				"deviceName": deviceName,
				"location":   location,
				"version":    nextVersion,
			}),
			CreatedAt: now,
		}); err != nil {
			return err
		}

		var dev ops.OpsDevice
		if err := tx.First(&dev, binding.DeviceID).Error; err != nil {
			return err
		}
		updatedPayload = &DeviceProfilePayload{
			DeviceID:       dev.ID,
			DeviceUUID:     binding.DeviceUUID,
			DeviceName:     dev.Name,
			LocationID:     dev.LocationID,
			Location:       dev.Location,
			BindingState:   binding.BindingState,
			Online:         s.isDeviceOnline(dev),
			ProfileVersion: nextVersion,
			ProfileValues:  normalizedVals,
			Fields:         defs,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return updatedPayload, nil
}

func (s *Service) RevokeDevice(ctx context.Context, deviceID uint64, reason, actorUsername string) error {
	now := s.now().UTC()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var binding DeviceEnrollment
		if err := tx.Where("device_id = ?", deviceID).First(&binding).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if err := tx.Model(&binding).Updates(map[string]any{
			"binding_state":   BindingRevoked,
			"credential_hash": "",
			"revoked_at":      &now,
			"updated_at":      now,
		}).Error; err != nil {
			return err
		}
		return s.writeAudit(tx, EnrollmentAuditLog{
			Action:     "device.revoke",
			ActorType:  "admin",
			ActorID:    strings.TrimSpace(actorUsername),
			DeviceID:   binding.DeviceID,
			DeviceUUID: binding.DeviceUUID,
			Summary:    fmt.Sprintf("Revoked enrollment binding for device #%d", binding.DeviceID),
			DetailJSON: mustJSON(map[string]any{"reason": strings.TrimSpace(reason)}),
			CreatedAt:  now,
		})
	})
}

type RebindDeviceResult struct {
	DeviceID         uint64 `json:"deviceId"`
	PreviousUUID     string `json:"previousUuid"`
	DeviceUUID       string `json:"deviceUuid"`
	BindingState     string `json:"bindingState"`
	DeviceCredential string `json:"deviceCredential"`
}

// RebindDevice explicitly binds a cleanly reinstalled device's new UUIDv4 to an
// existing DeviceID, revoking the previous credential and writing an audit record.
func (s *Service) RebindDevice(ctx context.Context, deviceID uint64, newUUID, reason, actorUsername string) (*RebindDeviceResult, error) {
	cleanUUID, err := ValidateUUIDv4(newUUID)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrValidation, err)
	}
	now := s.now().UTC()
	var res *RebindDeviceResult
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var binding DeviceEnrollment
		if err := tx.Where("device_id = ?", deviceID).First(&binding).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		var dupCount int64
		if err := tx.Model(&DeviceEnrollment{}).
			Where("device_uuid = ? AND device_id <> ?", cleanUUID, deviceID).
			Count(&dupCount).Error; err != nil {
			return err
		}
		if dupCount > 0 {
			return ErrDeviceConflict
		}
		cred, err := generateRandomToken("aops_dev_", 32)
		if err != nil {
			return err
		}
		prevUUID := binding.DeviceUUID
		if err := tx.Model(&binding).Updates(map[string]any{
			"device_uuid":          cleanUUID,
			"binding_state":        BindingEnrolled,
			"credential_hash":      hashSecret(cred),
			"conflict_reason":      "",
			"conflict_detected_at": nil,
			"revoked_at":           nil,
			"updated_at":           now,
		}).Error; err != nil {
			return err
		}
		if err := s.writeAudit(tx, EnrollmentAuditLog{
			Action:     "device.rebind",
			ActorType:  "admin",
			ActorID:    strings.TrimSpace(actorUsername),
			DeviceID:   binding.DeviceID,
			DeviceUUID: cleanUUID,
			Summary:    fmt.Sprintf("Rebound device #%d from %s to %s", binding.DeviceID, prevUUID, cleanUUID),
			DetailJSON: mustJSON(map[string]any{"previousUuid": prevUUID, "reason": strings.TrimSpace(reason)}),
			CreatedAt:  now,
		}); err != nil {
			return err
		}
		res = &RebindDeviceResult{
			DeviceID:         binding.DeviceID,
			PreviousUUID:     prevUUID,
			DeviceUUID:       cleanUUID,
			BindingState:     BindingEnrolled,
			DeviceCredential: cred,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return res, nil
}

type DiagnosticEventInput struct {
	EventID    string         `json:"eventId"`
	Level      string         `json:"level"`
	Category   string         `json:"category"`
	Message    string         `json:"message"`
	Metadata   map[string]any `json:"metadata"`
	OccurredAt string         `json:"occurredAt"`
}

type DiagnosticIngestResult struct {
	AckedIDs     []string `json:"ackedIds"`
	Accepted     int      `json:"accepted"`
	Deduplicated int      `json:"deduplicated"`
	Rejected     int      `json:"rejected"`
}

func (s *Service) IngestDiagnosticLogs(ctx context.Context, deviceUUID, credential string, events []DiagnosticEventInput) (*DiagnosticIngestResult, error) {
	binding, err := s.authenticateDevice(ctx, deviceUUID, credential)
	if err != nil {
		return nil, err
	}
	if len(events) > maxDiagnosticBatch {
		return nil, fmt.Errorf("%w: diagnostic batch cannot exceed 200 events", ErrValidation)
	}
	now := s.now().UTC()
	out := &DiagnosticIngestResult{AckedIDs: make([]string, 0, len(events))}

	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, ev := range events {
			eventID := strings.TrimSpace(ev.EventID)
			category, level, classified := diagnosticClassification(ev.Category, ev.Level)
			if !validDiagnosticEventID(eventID) || !classified || len(ev.Message) > maxDiagnosticMessageBytes ||
				strings.TrimSpace(ev.Message) == "" {
				out.Rejected++
				continue
			}
			metaJSON, err := SanitizeDiagnosticMetadata(ev.Metadata)
			if err != nil {
				out.Rejected++
				continue
			}
			occurredAt := now
			if parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(ev.OccurredAt)); err == nil {
				occurredAt = parsed.UTC()
			}

			rec := DiagnosticLogRecord{
				DeviceID:     binding.DeviceID,
				DeviceUUID:   binding.DeviceUUID,
				EventID:      eventID,
				Level:        level,
				Category:     category,
				Message:      category + "." + level,
				MetadataJSON: metaJSON,
				OccurredAt:   occurredAt,
				ReceivedAt:   now,
			}
			res := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "device_id"}, {Name: "event_id"}},
				DoNothing: true,
			}).Create(&rec)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 1 {
				out.Accepted++
			} else {
				out.Deduplicated++
			}
			out.AckedIDs = append(out.AckedIDs, eventID)
		}
		if len(out.AckedIDs) == 0 {
			return nil
		}
		return tx.Model(&DeviceEnrollment{}).Where("id = ?", binding.ID).Update("last_diagnostic_at", &now).Error
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

type EnrolledDeviceSummary struct {
	DeviceEnrollment
	DeviceName    string         `json:"deviceName"`
	Location      string         `json:"location"`
	Hostname      string         `json:"hostname"`
	IP            string         `json:"ip"`
	OsName        string         `json:"osName"`
	Architecture  string         `json:"architecture"`
	ClientVersion string         `json:"clientVersion"`
	Online        bool           `json:"online"`
	ProfileValues map[string]any `json:"profileValues"`
}

func (s *Service) ListEnrolledDevices(ctx context.Context) ([]EnrolledDeviceSummary, error) {
	var bindings []DeviceEnrollment
	if err := s.db.WithContext(ctx).Order("id DESC").Limit(500).Find(&bindings).Error; err != nil {
		return nil, err
	}
	if len(bindings) == 0 {
		return []EnrolledDeviceSummary{}, nil
	}
	ids := make([]uint64, 0, len(bindings))
	for _, b := range bindings {
		ids = append(ids, b.DeviceID)
	}
	var devs []ops.OpsDevice
	if err := s.db.WithContext(ctx).Where("id IN ?", ids).Find(&devs).Error; err != nil {
		return nil, err
	}
	devMap := make(map[uint64]ops.OpsDevice, len(devs))
	for _, d := range devs {
		devMap[d.ID] = d
	}
	out := make([]EnrolledDeviceSummary, 0, len(bindings))
	for _, b := range bindings {
		d := devMap[b.DeviceID]
		out = append(out, EnrolledDeviceSummary{
			DeviceEnrollment: b,
			DeviceName:       d.Name,
			Location:         d.Location,
			Hostname:         d.Hostname,
			IP:               d.IP,
			OsName:           d.OsName,
			Architecture:     d.Architecture,
			ClientVersion:    d.ClientVersion,
			Online:           s.isDeviceOnline(d),
			ProfileValues:    parseProfileValues(b.ProfileValuesJSON),
		})
	}
	return out, nil
}

func (s *Service) ListAudits(ctx context.Context) ([]EnrollmentAuditLog, error) {
	var list []EnrollmentAuditLog
	if err := s.db.WithContext(ctx).Order("id DESC").Limit(200).Find(&list).Error; err != nil {
		return nil, err
	}
	return list, nil
}

func (s *Service) isDeviceOnline(d ops.OpsDevice) bool {
	if s.tunnel != nil && s.tunnel.IsDeviceOnline(d.ID) {
		return true
	}
	return d.HeartbeatAt != nil && s.now().Sub(*d.HeartbeatAt) <= 90*time.Second
}

func (s *Service) writeAudit(tx *gorm.DB, entry EnrollmentAuditLog) error {
	if entry.ActorID == "" {
		entry.ActorID = "system"
	}
	return tx.Create(&entry).Error
}

func parseProfileValues(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "{}"
	}
	return string(b)
}
