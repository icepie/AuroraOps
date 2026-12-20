package enrollment

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

const (
	maxDiagnosticRequestBytes       = 512 << 10
	maxDiagnosticBatch              = 200
	maxDiagnosticMessageBytes       = 4096
	maxDiagnosticMetadataBytes      = 4096
	maxDiagnosticMetadataKeys       = 12
	maxDiagnosticMetadataKeyBytes   = 32
	maxDiagnosticMetadataValueBytes = 1024
)

var legacyDiagnosticEventID = regexp.MustCompile(`^evt-[0-9]{1,9}$`)

func validDiagnosticEventID(id string) bool {
	if legacyDiagnosticEventID.MatchString(id) {
		return true
	}
	if len(id) != 40 || !strings.HasPrefix(id, "evt_") {
		return false
	}
	parsed, err := ValidateUUIDv4(id[4:])
	// Exact spelling preserves existing replay keys and the acknowledgement ID.
	return err == nil && parsed == id[4:]
}

func diagnosticClassification(category, level string) (string, string, bool) {
	category = strings.ToLower(strings.TrimSpace(category))
	switch category {
	case "connect", "enroll", "auth", "profile", "inventory":
	default:
		return "", "", false
	}
	level = strings.ToLower(strings.TrimSpace(level))
	if level == "" {
		level = "info"
	} // older forms omitted the default severity
	switch level {
	case "info", "warn", "error":
		return category, level, true
	default:
		return "", "", false
	}
}

// SanitizeDiagnosticMetadata accepts only a small, flat collection of
// primitives. Client URLs, text, paths and other input values are never stored.
// Only fixed producer identifiers survive; unknown safe legacy scalars are
// discarded, while nested and sensitive metadata is rejected.
func SanitizeDiagnosticMetadata(meta map[string]any) (string, error) {
	if len(meta) > maxDiagnosticMetadataKeys {
		return "", errors.New("too many diagnostic metadata keys")
	}
	clean := make(map[string]string, 2)
	for key, value := range meta {
		if len(key) == 0 || len(key) > maxDiagnosticMetadataKeyBytes {
			return "", errors.New("invalid diagnostic metadata key length")
		}
		norm := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(key), "_", ""), "-", ""))
		if _, bad := forbiddenMetaKeys[norm]; bad {
			return "", errors.New("forbidden diagnostic metadata key")
		}
		switch v := value.(type) {
		case nil, bool, float64, json.Number, int, int64:
		case string:
			if len(v) > maxDiagnosticMetadataValueBytes {
				return "", errors.New("diagnostic metadata string is too long")
			}
		default:
			return "", errors.New("diagnostic metadata must contain only scalar values")
		}
		text, _ := value.(string)
		switch key {
		case "core":
			if text == "go" || text == "rust" {
				clean[key] = text
			}
		case "gui":
			if text == "mygo" || text == "cpui" {
				clean[key] = text
			}
		}
	}
	bounded, err := json.Marshal(meta)
	if err != nil || len(bounded) > maxDiagnosticMetadataBytes {
		return "", errors.New("diagnostic metadata size limit exceeded")
	}
	output, err := json.Marshal(clean)
	return string(output), err
}
