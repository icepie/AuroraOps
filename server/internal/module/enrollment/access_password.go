package enrollment

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"auroraops/internal/pkg/password"
	"gorm.io/gorm"
)

const (
	accessConfigSingletonID = 1
	accessPasswordTokenID   = "access_password"
	openEnrollmentTokenID   = "open_enrollment"
	MinAccessPasswordLength = 6
	MaxAccessPasswordLength = 20
)

type AccessPasswordStatus struct {
	Configured         bool       `json:"configured"`
	Enabled            bool       `json:"enabled"`
	LocationHint       string     `json:"locationHint"`
	AllowedLocationIDs []uint64   `json:"allowedLocationIds"`
	UpdatedByUsername  string     `json:"updatedByUsername"`
	UpdatedAt          *time.Time `json:"updatedAt,omitempty"`
}

type SaveAccessPasswordInput struct {
	Enabled            bool
	Password           string
	LocationHint       string
	AllowedLocationIDs []uint64
	ActorUserID        uint64
	ActorUsername      string
}

func validateAccessPassword(raw string) (string, error) {
	if raw != strings.TrimSpace(raw) {
		return "", fmt.Errorf("%w: 设备接入密码首尾不能包含空白字符", ErrValidation)
	}
	n := utf8.RuneCountInString(raw)
	if n < MinAccessPasswordLength || n > MaxAccessPasswordLength {
		return "", fmt.Errorf("%w: 设备接入密码长度需为 %d 至 %d 位", ErrValidation, MinAccessPasswordLength, MaxAccessPasswordLength)
	}
	return raw, nil
}

func (s *Service) GetAccessPasswordStatus(ctx context.Context) (*AccessPasswordStatus, error) {
	var cfg EnrollmentAccessConfig
	err := s.db.WithContext(ctx).Where("id = ?", accessConfigSingletonID).First(&cfg).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return &AccessPasswordStatus{
			Configured:         false,
			Enabled:            false,
			LocationHint:       "",
			AllowedLocationIDs: []uint64{},
		}, nil
	}
	if err != nil {
		return nil, err
	}
	locs := cfg.AllowedLocationIDs
	if locs == nil {
		locs = []uint64{}
	}
	var updatedAt *time.Time
	if !cfg.UpdatedAt.IsZero() {
		ts := cfg.UpdatedAt
		updatedAt = &ts
	}
	return &AccessPasswordStatus{
		Configured:         cfg.PasswordHash != "",
		Enabled:            cfg.Enabled && cfg.PasswordHash != "",
		LocationHint:       cfg.LocationHint,
		AllowedLocationIDs: locs,
		UpdatedByUsername:  cfg.UpdatedByUsername,
		UpdatedAt:          updatedAt,
	}, nil
}

func (s *Service) SaveAccessPassword(ctx context.Context, in SaveAccessPasswordInput) (*AccessPasswordStatus, error) {
	locationHint := strings.TrimSpace(in.LocationHint)
	if utf8.RuneCountInString(locationHint) > 128 {
		return nil, fmt.Errorf("%w: 位置提示不能超过 128 个字符", ErrValidation)
	}

	var hashed string
	passwordUpdated := in.Password != ""
	if passwordUpdated {
		clean, err := validateAccessPassword(in.Password)
		if err != nil {
			return nil, err
		}
		h, err := password.Hash(clean)
		if err != nil {
			return nil, err
		}
		hashed = h
	}

	now := s.now().UTC()
	var saved EnrollmentAccessConfig
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := validateLocationScope(in.AllowedLocationIDs); err != nil {
			return err
		}
		allowedLocations := make([]uint64, 0, len(in.AllowedLocationIDs))
		for _, id := range in.AllowedLocationIDs {
			opt, err := resolveLocation(tx, id, false)
			if err != nil {
				return err
			}
			if opt == nil {
				return fmt.Errorf("%w: 所选位置不可用，请刷新后重试", ErrValidation)
			}
			allowedLocations = append(allowedLocations, id)
		}

		var cfg EnrollmentAccessConfig
		err := tx.Where("id = ?", accessConfigSingletonID).First(&cfg).Error
		exists := err == nil
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if !exists {
			cfg = EnrollmentAccessConfig{ID: accessConfigSingletonID}
		}

		if hashed != "" {
			cfg.PasswordHash = hashed
		}
		if in.Enabled && cfg.PasswordHash == "" {
			return fmt.Errorf("%w: 请先设置 6 至 20 位设备接入密码", ErrValidation)
		}

		cfg.Enabled = in.Enabled
		cfg.LocationHint = locationHint
		cfg.AllowedLocationIDs = allowedLocations
		cfg.UpdatedByUserID = in.ActorUserID
		cfg.UpdatedByUsername = strings.TrimSpace(in.ActorUsername)
		cfg.UpdatedAt = now

		if exists {
			if err := tx.Save(&cfg).Error; err != nil {
				return err
			}
		} else {
			if err := tx.Create(&cfg).Error; err != nil {
				return err
			}
		}

		summary := "已更新设备接入密码设置"
		if passwordUpdated && cfg.Enabled {
			summary = "已设置并启用设备接入密码"
		} else if !cfg.Enabled {
			summary = "已关闭设备接入密码（允许免密注册）"
		}
		if err := s.writeAudit(tx, EnrollmentAuditLog{
			Action:    "access_password.update",
			ActorType: "admin",
			ActorID:   cfg.UpdatedByUsername,
			TokenID:   accessPasswordTokenID,
			Summary:   summary,
			DetailJSON: mustJSON(map[string]any{
				"enabled":            cfg.Enabled,
				"passwordUpdated":    passwordUpdated,
				"allowedLocationIds": cfg.AllowedLocationIDs,
			}),
			CreatedAt: now,
		}); err != nil {
			return err
		}
		saved = cfg
		return nil
	})
	if err != nil {
		return nil, err
	}
	locs := saved.AllowedLocationIDs
	if locs == nil {
		locs = []uint64{}
	}
	ts := saved.UpdatedAt
	return &AccessPasswordStatus{
		Configured:         saved.PasswordHash != "",
		Enabled:            saved.Enabled && saved.PasswordHash != "",
		LocationHint:       saved.LocationHint,
		AllowedLocationIDs: locs,
		UpdatedByUsername:  saved.UpdatedByUsername,
		UpdatedAt:          &ts,
	}, nil
}

func (s *Service) matchAccessPassword(tx *gorm.DB, rawSecret string) (*EnrollmentToken, bool, error) {
	if rawSecret == "" {
		return nil, false, nil
	}
	var cfg EnrollmentAccessConfig
	err := tx.Where("id = ?", accessConfigSingletonID).First(&cfg).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if !cfg.Enabled || cfg.PasswordHash == "" {
		return nil, false, nil
	}
	if err := password.Verify(rawSecret, "", cfg.PasswordHash); err != nil {
		return nil, false, nil
	}
	// Return a reusable virtual token (ID == 0 marks reusable access password).
	return &EnrollmentToken{
		ID:                 0,
		TokenID:            accessPasswordTokenID,
		TokenHash:          hashSecret(accessPasswordTokenID + ":" + cfg.PasswordHash),
		Label:              "设备接入密码",
		AllowedLocationIDs: cfg.AllowedLocationIDs,
		LocationHint:       cfg.LocationHint,
	}, true, nil
}

// openEnrollmentToken returns a reusable virtual token when the device access
// password toggle is turned off (or not yet configured), allowing passwordless
// enrollment while preserving any configured location scope/hint.
func (s *Service) openEnrollmentToken(tx *gorm.DB) (*EnrollmentToken, bool, error) {
	var cfg EnrollmentAccessConfig
	err := tx.Where("id = ?", accessConfigSingletonID).First(&cfg).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return &EnrollmentToken{
			ID:        0,
			TokenID:   openEnrollmentTokenID,
			TokenHash: hashSecret(openEnrollmentTokenID),
			Label:     "免密接入",
		}, true, nil
	}
	if err != nil {
		return nil, false, err
	}
	if cfg.Enabled && cfg.PasswordHash != "" {
		return nil, false, nil
	}
	return &EnrollmentToken{
		ID:                 0,
		TokenID:            openEnrollmentTokenID,
		TokenHash:          hashSecret(openEnrollmentTokenID),
		Label:              "免密接入",
		AllowedLocationIDs: cfg.AllowedLocationIDs,
		LocationHint:       cfg.LocationHint,
	}, true, nil
}
