package system

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"auroraops/internal/pkg/password"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

const bootstrapUsername = "admin"

type bootstrapCredentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// BootstrapAdmin creates an administrator in an empty member table and seeds
// default menus only if the menu catalog is also empty.
// An empty credentialsPath disables bootstrap.
func BootstrapAdmin(ctx context.Context, db *gorm.DB, roleKey, credentialsPath string) (bool, error) {
	if credentialsPath == "" {
		return false, nil
	}
	var created bool
	err := db.WithContext(ctx).Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)}).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&AdminMember{}).Count(&count).Error; err != nil {
			return fmt.Errorf("query members (run with -migrate for a new database): %w", err)
		}
		if count != 0 {
			return nil
		}
		role := AdminRole{Name: "开发管理员", Key: roleKey, Status: StatusEnabled}
		if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "key"}}, DoNothing: true}).Create(&role).Error; err != nil {
			return fmt.Errorf("initialize administrator role: %w", err)
		}
		if err := tx.Where(&AdminRole{Key: roleKey}).First(&role).Error; err != nil {
			return fmt.Errorf("load administrator role: %w", err)
		}
		if role.Status != StatusEnabled {
			return errors.New("existing administrator role is disabled; it was not modified")
		}
		credentials, err := bootstrapPassword(credentialsPath)
		if err != nil {
			return err
		}
		hash, err := password.Hash(credentials.Password)
		if err != nil {
			return errors.New("hash bootstrap password")
		}
		result := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "username"}}, DoNothing: true}).Create(&AdminMember{
			Username: credentials.Username, RealName: "开发管理员", RoleID: role.ID,
			PasswordHash: hash, Status: StatusEnabled,
		})
		// Do not include a driver error here: it may include the write parameters.
		if result.Error != nil {
			return errors.New("create initial administrator")
		}
		created = result.RowsAffected == 1
		if created {
			return seedBootstrapMenus(tx)
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	return created, nil
}

func bootstrapPassword(path string) (bootstrapCredentials, error) {
	if c, err := readBootstrapCredentials(path); !errors.Is(err, os.ErrNotExist) {
		return c, err
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return bootstrapCredentials{}, fmt.Errorf("create bootstrap credential directory: %w", err)
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return bootstrapCredentials{}, fmt.Errorf("generate bootstrap password: %w", err)
	}
	c := bootstrapCredentials{Username: bootstrapUsername, Password: base64.RawURLEncoding.EncodeToString(raw)}
	f, err := os.CreateTemp(dir, ".auroraops-first-admin-*")
	if err != nil {
		return bootstrapCredentials{}, fmt.Errorf("open private bootstrap credential file: %w", err)
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(c)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		// Decoder/encoder errors should not appear in startup logs with passwords.
		return bootstrapCredentials{}, errors.New("write private bootstrap credential file")
	}
	// Atomic publication without replacing an existing credential file. Keeping
	// the file before insertion lets a retry recover from a failed DB write.
	if err = os.Link(f.Name(), path); errors.Is(err, os.ErrExist) {
		return readBootstrapCredentials(path)
	} else if err != nil {
		return bootstrapCredentials{}, fmt.Errorf("publish private bootstrap credential file: %w", err)
	}
	return c, nil
}

func readBootstrapCredentials(path string) (bootstrapCredentials, error) {
	var c bootstrapCredentials
	info, err := os.Lstat(path)
	if err != nil {
		return c, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
		return c, errors.New("bootstrap credentials must be in a regular 0600 file")
	}
	f, err := os.Open(path)
	if err != nil {
		return c, err
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !os.SameFile(info, current) || current.Mode().Perm() != 0600 {
		return c, errors.New("bootstrap credential file changed while being opened")
	}
	if err := json.NewDecoder(io.LimitReader(f, 4096)).Decode(&c); err != nil {
		return bootstrapCredentials{}, errors.New("invalid bootstrap credential file")
	}
	raw, err := base64.RawURLEncoding.DecodeString(c.Password)
	if c.Username != bootstrapUsername || err != nil || len(raw) != 32 {
		return bootstrapCredentials{}, errors.New("invalid bootstrap credential file")
	}
	return c, nil
}
