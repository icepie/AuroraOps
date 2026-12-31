package config

import (
	"fmt"
	"os"
	"strings"

	"auroraops/internal/pkg/offlineupdate"

	"gopkg.in/yaml.v3"
)

type Config struct {
	OfflineUpdate offlineupdate.HTTPConfig `yaml:"offlineUpdate"`
	Server        ServerConfig             `yaml:"server"`
	Database      DatabaseConfig           `yaml:"database"`
	Storage       StorageConfig            `yaml:"storage"`
	Redis         RedisConfig              `yaml:"redis"`
	JWT           JWTConfig                `yaml:"jwt"`
	RBAC          RBACConfig               `yaml:"rbac"`
	Bootstrap     BootstrapConfig          `yaml:"bootstrap"`
	Log           LogConfig                `yaml:"log"`
}

type ServerConfig struct {
	ReleaseDir         string   `yaml:"releaseDir"`
	EnrollmentImageDir string   `yaml:"enrollmentImageDir"`
	Address            string   `yaml:"address"`
	TCPAddress         string   `yaml:"tcpAddress"`
	KCPAddress         string   `yaml:"kcpAddress"`
	QUICAddress        string   `yaml:"quicAddress"`
	QUICCertDir        string   `yaml:"quicCertDir"`
	SSHAddress         string   `yaml:"sshAddress"`
	SSHHostKeyPath     string   `yaml:"sshHostKeyPath"`
	SSHAuthorizedKeys  string   `yaml:"sshAuthorizedKeys"`
	ChannelEndpoints   []string `yaml:"channelEndpoints"`
	Mode               string   `yaml:"mode"`
	AdminPrefix        string   `yaml:"adminPrefix"`
	StaticAdminDir     string   `yaml:"staticAdminDir"`
	ReadTimeoutSec     int      `yaml:"readTimeoutSec"`
	WriteTimeoutSec    int      `yaml:"writeTimeoutSec"`
}

type DatabaseConfig struct {
	Driver       string `yaml:"driver"`
	DSN          string `yaml:"dsn"`
	TablePrefix  string `yaml:"tablePrefix"`
	MaxIdleConns int    `yaml:"maxIdleConns"`
	MaxOpenConns int    `yaml:"maxOpenConns"`
	LogLevel     string `yaml:"logLevel"`
}

type RedisConfig struct {
	Enabled   bool   `yaml:"enabled"`
	Addr      string `yaml:"addr"`
	Password  string `yaml:"password"`
	DB        int    `yaml:"db"`
	KeyPrefix string `yaml:"keyPrefix"`
}

type JWTConfig struct {
	Secret      string `yaml:"secret"`
	Issuer      string `yaml:"issuer"`
	ExpireHours int    `yaml:"expireHours"`
}

type RBACConfig struct {
	ModelPath    string `yaml:"modelPath"`
	SuperRoleKey string `yaml:"superRoleKey"`
}

type BootstrapConfig struct {
	CredentialFile string `yaml:"credentialFile"`
}

type LogConfig struct {
	Level  string `yaml:"level"`
	Format string `yaml:"format"`
}

// Default returns sensible defaults suitable for local development and tests.
func Default() *Config {
	return &Config{
		Server: ServerConfig{
			Address:            ":8000",
			TCPAddress:         ":8099",
			KCPAddress:         ":8098",
			QUICAddress:        ":4433",
			QUICCertDir:        "storage/quic",
			SSHAddress:         ":2222",
			SSHHostKeyPath:     "storage/ssh/host_key",
			SSHAuthorizedKeys:  "",
			Mode:               "release",
			AdminPrefix:        "/admin",
			ReleaseDir:         "storage/releases",
			EnrollmentImageDir: "storage/enrollment-images",
			StaticAdminDir:     "resource/public/admin",
			ReadTimeoutSec:     30,
			WriteTimeoutSec:    60,
		},
		Database: DatabaseConfig{
			Driver:       "sqlite",
			DSN:          "file:auroraops.db?cache=shared",
			TablePrefix:  "hg_",
			MaxIdleConns: 10,
			MaxOpenConns: 100,
			LogLevel:     "warn",
		},
		Storage: StorageConfig{Driver: "database", Bucket: "auroraops", Region: "us-east-1", KeyPrefix: "auroraops"},
		JWT: JWTConfig{
			Secret:      "change-me-in-production-auroraops-secret",
			Issuer:      "auroraops",
			ExpireHours: 168,
		},
		RBAC: RBACConfig{
			ModelPath:    "configs/casbin.conf",
			SuperRoleKey: "super",
		},
		Log: LogConfig{
			Level:  "info",
			Format: "text",
		},
	}
}

// Load reads YAML configuration from path and applies environment variable overrides.
func Load(path string) (*Config, error) {
	cfg := Default()
	if path != "" {
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("read config %q: %w", path, err)
		}
		if err := yaml.Unmarshal(raw, cfg); err != nil {
			return nil, fmt.Errorf("parse config %q: %w", path, err)
		}
	}

	applyEnvOverrides(cfg)
	applyStorageEnvOverrides(&cfg.Storage)
	if cfg.Server.AdminPrefix == "" {
		cfg.Server.AdminPrefix = "/admin"
	}
	if !strings.HasPrefix(cfg.Server.AdminPrefix, "/") {
		cfg.Server.AdminPrefix = "/" + cfg.Server.AdminPrefix
	}
	if cfg.RBAC.SuperRoleKey == "" {
		cfg.RBAC.SuperRoleKey = "super"
	}
	if cfg.JWT.ExpireHours <= 0 {
		cfg.JWT.ExpireHours = 168
	}
	return cfg, nil
}

func applyEnvOverrides(cfg *Config) {
	if v := os.Getenv("AURORA_RELEASE_DIR"); v != "" {
		cfg.Server.ReleaseDir = v
	}
	if v := os.Getenv("AURORA_ENROLLMENT_IMAGE_DIR"); v != "" {
		cfg.Server.EnrollmentImageDir = v
	}
	if v := os.Getenv("AURORA_SERVER_ADDR"); v != "" {
		cfg.Server.Address = v
	}
	if v, ok := os.LookupEnv("AURORA_QUIC_ADDR"); ok {
		cfg.Server.QUICAddress = v
	}
	if v, ok := os.LookupEnv("AURORA_SSH_ADDR"); ok {
		cfg.Server.SSHAddress = v
	}
	if v := os.Getenv("AURORA_SSH_HOST_KEY"); v != "" {
		cfg.Server.SSHHostKeyPath = v
	}
	if v := os.Getenv("AURORA_SSH_AUTHORIZED_KEYS"); v != "" {
		cfg.Server.SSHAuthorizedKeys = v
	}
	if v := os.Getenv("AURORA_QUIC_CERT_DIR"); v != "" {
		cfg.Server.QUICCertDir = v
	}
	if v := os.Getenv("AURORA_DB_DRIVER"); v != "" {
		cfg.Database.Driver = v
	}
	if v := os.Getenv("AURORA_DB_DSN"); v != "" {
		cfg.Database.DSN = v
	}
	if v := os.Getenv("AURORA_JWT_SECRET"); v != "" {
		cfg.JWT.Secret = v
	}
	if v, ok := os.LookupEnv("AURORA_BOOTSTRAP_CREDENTIAL_FILE"); ok {
		cfg.Bootstrap.CredentialFile = v
	}
	if v := os.Getenv("AURORA_REDIS_ADDR"); v != "" {
		cfg.Redis.Addr = v
		cfg.Redis.Enabled = true
	}
}
