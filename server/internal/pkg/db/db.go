package db

import (
	"fmt"
	"log"
	"os"
	"runtime"
	"strings"
	"time"

	"auroraops/internal/config"
	"github.com/glebarez/sqlite"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"gorm.io/gorm/schema"
)

func Open(cfg config.DatabaseConfig) (*gorm.DB, error) {
	var dialector gorm.Dialector
	isSQLite := false
	switch strings.ToLower(cfg.Driver) {
	case "mysql":
		dialector = mysql.Open(cfg.DSN)
	case "postgres", "postgresql", "pgsql":
		dialector = postgres.Open(cfg.DSN)
	case "sqlite", "sqlite3":
		dialector = sqlite.Open(cfg.DSN)
		isSQLite = true
	default:
		return nil, fmt.Errorf("unsupported database driver: %q", cfg.Driver)
	}

	gormLogger := logger.New(
		log.New(os.Stdout, "\r\n", log.LstdFlags),
		logger.Config{
			SlowThreshold:             200 * time.Millisecond,
			LogLevel:                  parseLogLevel(cfg.LogLevel),
			IgnoreRecordNotFoundError: true,
			Colorful:                  false,
		},
	)

	gormCfg := &gorm.Config{
		NamingStrategy: schema.NamingStrategy{
			TablePrefix:   cfg.TablePrefix,
			SingularTable: true,
		},
		Logger: gormLogger,
	}

	gdb, err := gorm.Open(dialector, gormCfg)
	if err != nil {
		return nil, fmt.Errorf("open database (%s): %w", cfg.Driver, err)
	}

	sqlDB, err := gdb.DB()
	if err != nil {
		return nil, err
	}
	cpus := runtime.NumCPU()
	maxIdle := cfg.MaxIdleConns
	if maxIdle <= 0 {
		maxIdle = max(8, cpus*2)
	}
	sqlDB.SetMaxIdleConns(maxIdle)
	sqlDB.SetConnMaxIdleTime(5 * time.Minute)
	sqlDB.SetConnMaxLifetime(30 * time.Minute)
	if isSQLite {
		// Enable WAL + busy_timeout so concurrent readers and short writes do not hit SQLITE_BUSY,
		// while still allowing re-entrant pool connections (e.g. Casbin SavePolicy during transactions).
		for _, pragma := range []string{
			"PRAGMA journal_mode=WAL;",
			"PRAGMA busy_timeout=5000;",
			"PRAGMA synchronous=NORMAL;",
			"PRAGMA cache_size=-32768;",
			"PRAGMA temp_store=MEMORY;",
			"PRAGMA mmap_size=268435456;",
			"PRAGMA foreign_keys=ON;",
		} {
			if err := gdb.Exec(pragma).Error; err != nil {
				return nil, fmt.Errorf("configure sqlite (%s): %w", pragma, err)
			}
		}
	}
	maxOpen := cfg.MaxOpenConns
	if maxOpen <= 0 && !isSQLite {
		maxOpen = max(16, cpus*4)
	}
	if maxOpen > 0 {
		sqlDB.SetMaxOpenConns(maxOpen)
	}
	return gdb, nil
}

func parseLogLevel(lvl string) logger.LogLevel {
	switch strings.ToLower(lvl) {
	case "silent":
		return logger.Silent
	case "error":
		return logger.Error
	case "info":
		return logger.Info
	default:
		return logger.Warn
	}
}
