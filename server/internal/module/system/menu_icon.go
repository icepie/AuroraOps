package system

import (
	"bytes"
	"encoding/base64"
	"image"
	_ "image/jpeg"
	"image/png"
	"strings"
)

const maxMenuIconBytes = 64 << 10

var menuIcons = map[string]bool{
	"": true, "DashboardOutlined": true, "AppstoreOutlined": true, "ClusterOutlined": true,
	"SafetyCertificateOutlined": true, "LinkOutlined": true, "FolderOutlined": true,
	"SettingOutlined": true, "UserOutlined": true, "DesktopOutlined": true,
	"FileOutlined": true, "BellOutlined": true, "GlobeOutlined": true,
}

// isValidBuiltinIcon accepts both legacy AntD *Outlined keys and semantic kebab-case
// catalog icon slugs (e.g. "building", "floor-plan", "server", "ai-brain").
func isValidBuiltinIcon(icon string) bool {
	if menuIcons[icon] {
		return true
	}
	if len(icon) == 0 || len(icon) > 64 {
		return false
	}
	if !((icon[0] >= 'a' && icon[0] <= 'z') || (icon[0] >= '0' && icon[0] <= '9')) {
		return false
	}
	for i := 0; i < len(icon); i++ {
		c := icon[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			continue
		}
		return false
	}
	return true
}

func normalizeMenuIcon(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	mime, encoded, ok := strings.Cut(raw, ",")
	if !ok || (mime != "data:image/png;base64" && mime != "data:image/jpeg;base64") ||
		len(encoded) > base64.StdEncoding.EncodedLen(maxMenuIconBytes) {
		return "", adminRuleError("菜单图标仅支持 64 KiB 以内的 PNG 或 JPEG")
	}
	b, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(b) > maxMenuIconBytes {
		return "", adminRuleError("无效的菜单图标")
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || ("data:image/"+format+";base64") != mime ||
		cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 128 || cfg.Height > 128 {
		return "", adminRuleError("图标必须是 128×128 以内的标准图片")
	}
	img, _, err := image.Decode(bytes.NewReader(b))
	if err != nil {
		return "", adminRuleError("无效的菜单图标")
	}
	var clean bytes.Buffer
	if err := png.Encode(&clean, img); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(clean.Bytes()), nil
}
