package config

import "os"

type StorageConfig struct {
	Driver    string `yaml:"driver"`
	LocalDir  string `yaml:"localDir"`
	Endpoint  string `yaml:"endpoint"`
	Bucket    string `yaml:"bucket"`
	Region    string `yaml:"region"`
	KeyPrefix string `yaml:"keyPrefix"`
}

func applyStorageEnvOverrides(cfg *StorageConfig) {
	for name, field := range map[string]*string{
		"AURORA_STORAGE_DRIVER": &cfg.Driver, "AURORA_STORAGE_LOCAL_DIR": &cfg.LocalDir,
		"AURORA_STORAGE_ENDPOINT": &cfg.Endpoint,
		"AURORA_STORAGE_BUCKET": &cfg.Bucket, "AURORA_STORAGE_REGION": &cfg.Region,
		"AURORA_STORAGE_KEY_PREFIX": &cfg.KeyPrefix,
	} {
		if value, ok := os.LookupEnv(name); ok {
			*field = value
		}
	}
}
