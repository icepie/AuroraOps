package enrollment

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

const (
	DefaultMaxImageBytes  = 2 * 1024 * 1024 // 2 MiB
	MaxAllowedImageBytes  = 10 * 1024 * 1024
	MaxImageDimensionPx   = 4096
	MaxImagesPerFieldHard = 10
)

var (
	fieldKeyPattern   = regexp.MustCompile(`^[a-z][a-z0-9_]{1,62}$`)
	scriptTagPattern  = regexp.MustCompile(`(?is)<\s*(script|style|iframe|object|embed|svg|math)[^>]*>.*?<\s*/\s*(script|style|iframe|object|embed|svg|math)\s*>`)
	anyTagPattern     = regexp.MustCompile(`(?is)<\s*(/?)\s*([a-z0-9]+)([^>]*)>`)
	eventAttrPattern  = regexp.MustCompile(`(?i)\bon[a-z]+\s*=`)
	jsProtoPattern    = regexp.MustCompile(`(?i)javascript:|data:|vbscript:`)
	forbiddenMetaKeys = map[string]struct{}{
		"password":      {},
		"devicepassword": {},
		"token":         {},
		"credential":    {},
		"secret":        {},
		"authorization": {},
		"apikey":        {},
		"privatekey":    {},
	}
	allowedRichTags = map[string]bool{
		"p": true, "br": true, "strong": true, "b": true, "em": true, "i": true,
		"u": true, "ul": true, "ol": true, "li": true, "code": true, "blockquote": true,
	}
)

type SelectOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type FieldConfig struct {
	MinValue      *float64       `json:"minValue,omitempty"`
	MaxValue      *float64       `json:"maxValue,omitempty"`
	Options       []SelectOption `json:"options,omitempty"`
	MaxImages     int            `json:"maxImages,omitempty"`
	MaxImageBytes int64          `json:"maxImageBytes,omitempty"`
	AllowMultiple bool           `json:"allowMultiple,omitempty"`
}

type RegionValue struct {
	ProvinceCode string `json:"provinceCode"`
	ProvinceName string `json:"provinceName"`
	CityCode     string `json:"cityCode"`
	CityName     string `json:"cityName"`
}

// ValidateUUIDv4 ensures the installation identifier is strictly an RFC 9562 UUIDv4.
func ValidateUUIDv4(raw string) (string, error) {
	trimmed := strings.TrimSpace(strings.ToLower(raw))
	parsed, err := uuid.Parse(trimmed)
	if err != nil {
		return "", errors.New("invalid deviceUuid format")
	}
	if parsed.Version() != 4 || parsed.Variant() != uuid.RFC4122 {
		return "", errors.New("deviceUuid must be an RFC 9562 UUIDv4")
	}
	return parsed.String(), nil
}

func ValidateFieldDefinition(def *ProfileFieldDefinition) (FieldConfig, error) {
	def.FieldKey = strings.TrimSpace(strings.ToLower(def.FieldKey))
	def.Label = strings.TrimSpace(def.Label)
	def.Description = strings.TrimSpace(def.Description)
	if !fieldKeyPattern.MatchString(def.FieldKey) {
		return FieldConfig{}, errors.New("fieldKey must start with a lowercase letter and contain only a-z, 0-9, _")
	}
	if def.Label == "" || len([]rune(def.Label)) > 64 {
		return FieldConfig{}, errors.New("field label is required and must be <= 64 characters")
	}

	var cfg FieldConfig
	if strings.TrimSpace(def.ConfigJSON) != "" {
		if err := json.Unmarshal([]byte(def.ConfigJSON), &cfg); err != nil {
			return FieldConfig{}, fmt.Errorf("invalid configJson: %w", err)
		}
	}

	switch def.FieldType {
	case FieldTypeShortText, FieldTypeLongText, FieldTypeRichText, FieldTypeRegion:
		// No extra config required
	case FieldTypeInteger, FieldTypeDecimal:
		if cfg.MinValue != nil && cfg.MaxValue != nil && *cfg.MinValue > *cfg.MaxValue {
			return FieldConfig{}, errors.New("minValue cannot be greater than maxValue")
		}
	case FieldTypeSingleSelect, FieldTypeMultiSelect:
		if len(cfg.Options) == 0 {
			return FieldConfig{}, errors.New("select fields require at least one option")
		}
		seen := make(map[string]struct{}, len(cfg.Options))
		for i := range cfg.Options {
			cfg.Options[i].Value = strings.TrimSpace(cfg.Options[i].Value)
			cfg.Options[i].Label = strings.TrimSpace(cfg.Options[i].Label)
			if cfg.Options[i].Value == "" || cfg.Options[i].Label == "" {
				return FieldConfig{}, errors.New("select option value and label are required")
			}
			if _, dup := seen[cfg.Options[i].Value]; dup {
				return FieldConfig{}, fmt.Errorf("duplicate select option value: %s", cfg.Options[i].Value)
			}
			seen[cfg.Options[i].Value] = struct{}{}
		}
	case FieldTypeImage:
		if cfg.MaxImages <= 0 {
			if cfg.AllowMultiple {
				cfg.MaxImages = 5
			} else {
				cfg.MaxImages = 1
			}
		}
		if cfg.MaxImages > MaxImagesPerFieldHard {
			return FieldConfig{}, fmt.Errorf("maxImages cannot exceed %d", MaxImagesPerFieldHard)
		}
		if cfg.MaxImages > 1 {
			cfg.AllowMultiple = true
		}
		if cfg.MaxImageBytes <= 0 {
			cfg.MaxImageBytes = DefaultMaxImageBytes
		}
		if cfg.MaxImageBytes > MaxAllowedImageBytes {
			return FieldConfig{}, fmt.Errorf("maxImageBytes cannot exceed %d", MaxAllowedImageBytes)
		}
	default:
		return FieldConfig{}, fmt.Errorf("unsupported fieldType: %s", def.FieldType)
	}

	raw, _ := json.Marshal(cfg)
	def.ConfigJSON = string(raw)
	return cfg, nil
}

// SanitizeRichText strips unsafe elements/attributes and permits only basic formatting tags.
func SanitizeRichText(input string) string {
	cleaned := scriptTagPattern.ReplaceAllString(input, "")
	cleaned = anyTagPattern.ReplaceAllStringFunc(cleaned, func(match string) string {
		parts := anyTagPattern.FindStringSubmatch(match)
		if len(parts) < 4 {
			return ""
		}
		closing := parts[1] == "/"
		tag := strings.ToLower(parts[2])
		attrs := parts[3]
		if !allowedRichTags[tag] {
			return ""
		}
		if eventAttrPattern.MatchString(attrs) || jsProtoPattern.MatchString(attrs) {
			if closing {
				return "</" + tag + ">"
			}
			return "<" + tag + ">"
		}
		if tag == "br" {
			return "<br>"
		}
		if closing {
			return "</" + tag + ">"
		}
		return "<" + tag + ">"
	})
	return strings.TrimSpace(cleaned)
}

// ValidateAndNormalizeProfileValues validates submitted values against enabled field definitions.
// Existing values for disabled fields are preserved untouched when merging.
func ValidateAndNormalizeProfileValues(
	defs []ProfileFieldDefinition,
	submitted map[string]any,
	existing map[string]any,
	verifyImage func(fieldKey, fileID string) error,
) (map[string]any, []string, error) {
	result := make(map[string]any, len(existing)+len(submitted))
	for k, v := range existing {
		result[k] = v
	}

	var referencedFileIDs []string
	for _, def := range defs {
		if !def.Enabled {
			continue
		}
		var cfg FieldConfig
		if def.ConfigJSON != "" {
			_ = json.Unmarshal([]byte(def.ConfigJSON), &cfg)
		}

		rawVal, provided := submitted[def.FieldKey]
		if !provided || isEmptyValue(rawVal) {
			if def.Required {
				return nil, nil, fmt.Errorf("field %q (%s) is required", def.FieldKey, def.Label)
			}
			delete(result, def.FieldKey)
			continue
		}

		switch def.FieldType {
		case FieldTypeShortText:
			s, ok := rawVal.(string)
			if !ok {
				return nil, nil, fmt.Errorf("field %q must be a string", def.FieldKey)
			}
			s = strings.TrimSpace(s)
			if len([]rune(s)) > 200 {
				return nil, nil, fmt.Errorf("field %q exceeds 200 characters", def.FieldKey)
			}
			if s == "" && def.Required {
				return nil, nil, fmt.Errorf("field %q is required", def.FieldKey)
			}
			result[def.FieldKey] = s

		case FieldTypeLongText:
			s, ok := rawVal.(string)
			if !ok {
				return nil, nil, fmt.Errorf("field %q must be a string", def.FieldKey)
			}
			s = strings.TrimSpace(s)
			if len([]rune(s)) > 4000 {
				return nil, nil, fmt.Errorf("field %q exceeds 4000 characters", def.FieldKey)
			}
			result[def.FieldKey] = s

		case FieldTypeRichText:
			s, ok := rawVal.(string)
			if !ok {
				return nil, nil, fmt.Errorf("field %q must be a string", def.FieldKey)
			}
			if len([]rune(s)) > 16000 {
				return nil, nil, fmt.Errorf("field %q exceeds 16000 characters", def.FieldKey)
			}
			sanitized := SanitizeRichText(s)
			if strings.TrimSpace(stripTags(sanitized)) == "" && def.Required {
				return nil, nil, fmt.Errorf("field %q is required after sanitization", def.FieldKey)
			}
			result[def.FieldKey] = sanitized

		case FieldTypeInteger:
			num, err := toFloat64(rawVal)
			if err != nil || math.Trunc(num) != num || math.IsNaN(num) || math.IsInf(num, 0) {
				return nil, nil, fmt.Errorf("field %q must be an integer", def.FieldKey)
			}
			if cfg.MinValue != nil && num < *cfg.MinValue {
				return nil, nil, fmt.Errorf("field %q must be >= %v", def.FieldKey, *cfg.MinValue)
			}
			if cfg.MaxValue != nil && num > *cfg.MaxValue {
				return nil, nil, fmt.Errorf("field %q must be <= %v", def.FieldKey, *cfg.MaxValue)
			}
			result[def.FieldKey] = int64(num)

		case FieldTypeDecimal:
			num, err := toFloat64(rawVal)
			if err != nil || math.IsNaN(num) || math.IsInf(num, 0) {
				return nil, nil, fmt.Errorf("field %q must be a number", def.FieldKey)
			}
			if cfg.MinValue != nil && num < *cfg.MinValue {
				return nil, nil, fmt.Errorf("field %q must be >= %v", def.FieldKey, *cfg.MinValue)
			}
			if cfg.MaxValue != nil && num > *cfg.MaxValue {
				return nil, nil, fmt.Errorf("field %q must be <= %v", def.FieldKey, *cfg.MaxValue)
			}
			result[def.FieldKey] = num

		case FieldTypeSingleSelect:
			s, ok := rawVal.(string)
			if !ok {
				return nil, nil, fmt.Errorf("field %q must be a string option value", def.FieldKey)
			}
			if !hasOption(cfg.Options, s) {
				return nil, nil, fmt.Errorf("field %q has invalid option %q", def.FieldKey, s)
			}
			result[def.FieldKey] = s

		case FieldTypeMultiSelect:
			items, err := toStringSlice(rawVal)
			if err != nil {
				return nil, nil, fmt.Errorf("field %q must be an array of option values", def.FieldKey)
			}
			if len(items) == 0 && def.Required {
				return nil, nil, fmt.Errorf("field %q requires at least one selection", def.FieldKey)
			}
			dedup := make([]string, 0, len(items))
			seen := make(map[string]struct{}, len(items))
			for _, item := range items {
				if !hasOption(cfg.Options, item) {
					return nil, nil, fmt.Errorf("field %q has invalid option %q", def.FieldKey, item)
				}
				if _, dup := seen[item]; !dup {
					seen[item] = struct{}{}
					dedup = append(dedup, item)
				}
			}
			result[def.FieldKey] = dedup

		case FieldTypeRegion:
			rawBytes, err := json.Marshal(rawVal)
			if err != nil {
				return nil, nil, fmt.Errorf("field %q must be a region object", def.FieldKey)
			}
			var rv RegionValue
			if err := json.Unmarshal(rawBytes, &rv); err != nil {
				return nil, nil, fmt.Errorf("field %q must be a valid region object", def.FieldKey)
			}
			rv.ProvinceCode = strings.TrimSpace(rv.ProvinceCode)
			rv.ProvinceName = strings.TrimSpace(rv.ProvinceName)
			rv.CityCode = strings.TrimSpace(rv.CityCode)
			rv.CityName = strings.TrimSpace(rv.CityName)
			if rv.ProvinceCode == "" || rv.ProvinceName == "" || rv.CityCode == "" || rv.CityName == "" {
				return nil, nil, fmt.Errorf("field %q requires provinceCode, provinceName, cityCode, and cityName", def.FieldKey)
			}
			result[def.FieldKey] = rv

		case FieldTypeImage:
			fileIDs, err := toStringSlice(rawVal)
			if err != nil {
				return nil, nil, fmt.Errorf("field %q must be a list of uploaded file IDs", def.FieldKey)
			}
			maxCount := cfg.MaxImages
			if maxCount <= 0 {
				maxCount = 1
			}
			if len(fileIDs) == 0 && def.Required {
				return nil, nil, fmt.Errorf("field %q requires at least one image", def.FieldKey)
			}
			if len(fileIDs) > maxCount {
				return nil, nil, fmt.Errorf("field %q allows at most %d image(s)", def.FieldKey, maxCount)
			}
			cleanIDs := make([]string, 0, len(fileIDs))
			seen := make(map[string]struct{}, len(fileIDs))
			for _, fid := range fileIDs {
				fid = strings.TrimSpace(fid)
				if !strings.HasPrefix(fid, "img_") || strings.ContainsAny(fid, "/\\: ") {
					return nil, nil, fmt.Errorf("field %q accepts only server-issued private file IDs", def.FieldKey)
				}
				if _, dup := seen[fid]; dup {
					continue
				}
				seen[fid] = struct{}{}
				if verifyImage != nil {
					if err := verifyImage(def.FieldKey, fid); err != nil {
						return nil, nil, fmt.Errorf("field %q image %q rejected: %w", def.FieldKey, fid, err)
					}
				}
				cleanIDs = append(cleanIDs, fid)
				referencedFileIDs = append(referencedFileIDs, fid)
			}
			result[def.FieldKey] = cleanIDs
		}
	}

	return result, referencedFileIDs, nil
}

// ValidateUploadedImage checks actual file bytes, rejects SVG/HTML/spoofed types,
// and decodes image dimensions using Go's stdlib decoders.
func ValidateUploadedImage(data []byte, maxBytes int64) (contentType string, width, height int, err error) {
	if len(data) == 0 {
		return "", 0, 0, errors.New("empty image upload")
	}
	if maxBytes <= 0 {
		maxBytes = DefaultMaxImageBytes
	}
	if int64(len(data)) > maxBytes {
		return "", 0, 0, fmt.Errorf("image size %d exceeds limit %d bytes", len(data), maxBytes)
	}
	trimmed := bytes.TrimSpace(data)
	lowerHead := strings.ToLower(string(trimmed[:min(len(trimmed), 256)]))
	if strings.Contains(lowerHead, "<svg") || strings.Contains(lowerHead, "<html") || strings.Contains(lowerHead, "<?xml") {
		return "", 0, 0, errors.New("SVG and markup uploads are forbidden")
	}

	detected := http.DetectContentType(data)
	if detected != "image/png" && detected != "image/jpeg" {
		return "", 0, 0, fmt.Errorf("unsupported image content type %q (only PNG and JPEG allowed)", detected)
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return "", 0, 0, fmt.Errorf("invalid image payload: %w", err)
	}
	if format != "png" && format != "jpeg" {
		return "", 0, 0, fmt.Errorf("unsupported decoded image format %q", format)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > MaxImageDimensionPx || cfg.Height > MaxImageDimensionPx {
		return "", 0, 0, fmt.Errorf("image dimensions %dx%d out of bounds (max %d)", cfg.Width, cfg.Height, MaxImageDimensionPx)
	}
	return detected, cfg.Width, cfg.Height, nil
}

// SanitizeDiagnosticMetadata drops sensitive keys and enforces bounded JSON output.
func SanitizeDiagnosticMetadata(meta map[string]any) (string, error) {
	if len(meta) == 0 {
		return "{}", nil
	}
	clean := make(map[string]any, len(meta))
	for k, v := range meta {
		norm := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(k), "_", ""), "-", ""))
		if _, forbidden := forbiddenMetaKeys[norm]; forbidden {
			return "", fmt.Errorf("diagnostic metadata key %q is forbidden", k)
		}
		clean[k] = v
	}
	b, err := json.Marshal(clean)
	if err != nil {
		return "", err
	}
	if len(b) > 4096 {
		return "", errors.New("diagnostic metadata exceeds 4096 bytes")
	}
	return string(b), nil
}

func isEmptyValue(v any) bool {
	if v == nil {
		return true
	}
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t) == ""
	case []any:
		return len(t) == 0
	case []string:
		return len(t) == 0
	}
	return false
}

func stripTags(s string) string {
	return html.UnescapeString(anyTagPattern.ReplaceAllString(s, ""))
}

func toFloat64(v any) (float64, error) {
	switch n := v.(type) {
	case float64:
		return n, nil
	case float32:
		return float64(n), nil
	case int:
		return float64(n), nil
	case int64:
		return float64(n), nil
	case json.Number:
		return n.Float64()
	case string:
		return strconv.ParseFloat(strings.TrimSpace(n), 64)
	default:
		return 0, errors.New("not a number")
	}
}

func toStringSlice(v any) ([]string, error) {
	switch s := v.(type) {
	case []string:
		return s, nil
	case []any:
		out := make([]string, 0, len(s))
		for _, item := range s {
			str, ok := item.(string)
			if !ok {
				return nil, errors.New("element is not a string")
			}
			out = append(out, str)
		}
		return out, nil
	case string:
		trimmed := strings.TrimSpace(s)
		if trimmed == "" {
			return nil, nil
		}
		return []string{trimmed}, nil
	default:
		return nil, errors.New("not a string list")
	}
}

func hasOption(opts []SelectOption, val string) bool {
	for _, o := range opts {
		if o.Value == val {
			return true
		}
	}
	return false
}
