package software

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"debug/pe"
	"encoding/base64"
	"encoding/binary"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf16"
)

// InspectResult holds auto-detected metadata for an uploaded software package.
type InspectResult struct {
	Name          string `json:"name"`
	Version       string `json:"version"`
	Platform      string `json:"platform"`
	Arch          string `json:"arch"`
	InstallPreset string `json:"installPreset"`
	Category      string `json:"category"`
	Description   string `json:"description"`
	IconData      string `json:"iconData,omitempty"`
}

var (
	semverRe = regexp.MustCompile(`(?i)(?:^|[-_.\s])v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9a-zA-Z.]+)?)`)
	pngSig   = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	pngIEND  = []byte{0x00, 0x00, 0x00, 0x00, 'I', 'E', 'N', 'D', 0xae, 0x42, 0x60, 0x82}
)

func normalizeArch(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	switch s {
	case "amd64", "x86_64", "x64", "win64":
		return "amd64"
	case "arm64", "aarch64":
		return "arm64"
	case "loong64", "loongarch64":
		return "loong64"
	case "386", "i386", "i686", "x86", "win32":
		return "386"
	case "all", "noarch", "any", "":
		return "all"
	default:
		return s
	}
}

func normalizePlatform(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	switch {
	case strings.Contains(s, "win"):
		return "windows"
	case strings.Contains(s, "mac") || strings.Contains(s, "darwin"):
		return "macos"
	case strings.Contains(s, "linux") || strings.Contains(s, "kylin") || strings.Contains(s, "uos") || strings.Contains(s, "ubuntu") || strings.Contains(s, "debian") || strings.Contains(s, "centos"):
		return "linux"
	case s == "all" || s == "":
		return "all"
	default:
		return s
	}
}

func inferCategory(name, filename string) string {
	s := strings.ToLower(name + " " + filename)
	switch {
	case strings.Contains(s, "wps") || strings.Contains(s, "office") || strings.Contains(s, "dingtalk") || strings.Contains(s, "wechat") || strings.Contains(s, "feishu"):
		return "办公软件"
	case strings.Contains(s, "chrome") || strings.Contains(s, "firefox") || strings.Contains(s, "edge") || strings.Contains(s, "browser"):
		return "浏览器与插件"
	case strings.Contains(s, "360") || strings.Contains(s, "huorong") || strings.Contains(s, "edr") || strings.Contains(s, "antivirus") || strings.Contains(s, "vpn"):
		return "安全防护"
	case strings.Contains(s, "vscode") || strings.Contains(s, "git") || strings.Contains(s, "node") || strings.Contains(s, "python") || strings.Contains(s, "jdk") || strings.Contains(s, "docker"):
		return "开发工具"
	case strings.Contains(s, "driver") || strings.Contains(s, "runtime") || strings.Contains(s, "vc_redist") || strings.Contains(s, "dotnet"):
		return "驱动与运行库"
	case strings.HasSuffix(strings.ToLower(filename), ".sh") || strings.HasSuffix(strings.ToLower(filename), ".ps1") || strings.HasSuffix(strings.ToLower(filename), ".bat"):
		return "运维脚本"
	default:
		return "系统工具"
	}
}

func inferFromFilename(filename string) InspectResult {
	base := filepath.Base(filename)
	lower := strings.ToLower(base)

	res := InspectResult{
		Name:          strings.TrimSuffix(base, filepath.Ext(base)),
		Platform:      "all",
		Arch:          "all",
		InstallPreset: inferPreset(base, ""),
		Category:      inferCategory(base, base),
	}
	if strings.HasSuffix(lower, ".tar.gz") {
		res.Name = strings.TrimSuffix(base, ".tar.gz")
	}

	switch {
	case strings.HasSuffix(lower, ".exe"), strings.HasSuffix(lower, ".msi"), strings.HasSuffix(lower, ".ps1"), strings.HasSuffix(lower, ".bat"):
		res.Platform = "windows"
	case strings.HasSuffix(lower, ".deb"), strings.HasSuffix(lower, ".rpm"), strings.HasSuffix(lower, ".sh"):
		res.Platform = "linux"
	case strings.HasSuffix(lower, ".dmg"), strings.HasSuffix(lower, ".pkg"):
		res.Platform = "macos"
	}

	switch {
	case strings.Contains(lower, "arm64") || strings.Contains(lower, "aarch64"):
		res.Arch = "arm64"
	case strings.Contains(lower, "loong64") || strings.Contains(lower, "loongarch"):
		res.Arch = "loong64"
	case strings.Contains(lower, "amd64") || strings.Contains(lower, "x86_64") || strings.Contains(lower, "x64") || strings.Contains(lower, "win64"):
		res.Arch = "amd64"
	case strings.Contains(lower, "i386") || strings.Contains(lower, "i686") || strings.Contains(lower, "win32"):
		res.Arch = "386"
	}

	if m := semverRe.FindStringSubmatch(base); len(m) > 1 {
		res.Version = m[1]
	}
	return res
}

// InspectPackageFile inspects an installer file on disk and returns auto-detected metadata + optional PNG icon.
func InspectPackageFile(filename, filePath string) InspectResult {
	res := inferFromFilename(filename)
	lower := strings.ToLower(filename)

	switch {
	case strings.HasSuffix(lower, ".deb"):
		inspectDeb(filePath, &res)
	case strings.HasSuffix(lower, ".rpm"):
		inspectRPM(filePath, &res)
	case strings.HasSuffix(lower, ".exe"):
		inspectPE(filePath, &res)
	}

	res.Platform = normalizePlatform(res.Platform)
	res.Arch = normalizeArch(res.Arch)
	if strings.TrimSpace(res.Category) == "" {
		res.Category = inferCategory(res.Name, filename)
	}
	return res
}

func inspectDeb(filePath string, res *InspectResult) {
	f, err := os.Open(filePath)
	if err != nil {
		return
	}
	defer f.Close()

	var magic [8]byte
	if _, err := io.ReadFull(f, magic[:]); err != nil || string(magic[:]) != "!<arch>\n" {
		return
	}
	for {
		var hdr [60]byte
		if _, err := io.ReadFull(f, hdr[:]); err != nil {
			break
		}
		name := strings.TrimSpace(strings.TrimRight(string(hdr[0:16]), "/ "))
		sizeStr := strings.TrimSpace(string(hdr[48:58]))
		var size int64
		for _, ch := range sizeStr {
			if ch >= '0' && ch <= '9' {
				size = size*10 + int64(ch-'0')
			}
		}
		if strings.HasPrefix(name, "control.tar") && size > 0 && size <= 16<<20 {
			raw := make([]byte, size)
			if _, err := io.ReadFull(f, raw); err == nil {
				parseDebControlTar(name, raw, res)
			}
			return
		}
		skip := size
		if skip%2 == 1 {
			skip++
		}
		if _, err := f.Seek(skip, io.SeekCurrent); err != nil {
			break
		}
	}
}

func parseDebControlTar(memberName string, raw []byte, res *InspectResult) {
	var r io.Reader = bytes.NewReader(raw)
	if strings.HasSuffix(memberName, ".gz") {
		gz, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return
		}
		defer gz.Close()
		r = gz
	} else if !strings.HasSuffix(memberName, ".tar") {
		return
	}
	tr := tar.NewReader(r)
	for {
		hdr, err := tr.Next()
		if err != nil {
			break
		}
		if filepath.Base(hdr.Name) != "control" {
			continue
		}
		body, err := io.ReadAll(io.LimitReader(tr, 256<<10))
		if err != nil {
			return
		}
		for _, line := range strings.Split(string(body), "\n") {
			idx := strings.IndexByte(line, ':')
			if idx <= 0 {
				continue
			}
			k := strings.ToLower(strings.TrimSpace(line[:idx]))
			v := strings.TrimSpace(line[idx+1:])
			switch k {
			case "package":
				if v != "" {
					res.Name = v
				}
			case "version":
				if v != "" {
					res.Version = v
				}
			case "architecture":
				if v != "" {
					res.Arch = normalizeArch(v)
				}
			case "description":
				if v != "" && res.Description == "" {
					res.Description = v
				}
			}
		}
		res.Platform = "linux"
		res.InstallPreset = "deb"
		return
	}
}

func inspectRPM(filePath string, res *InspectResult) {
	res.Platform = "linux"
	res.InstallPreset = "rpm"
	if _, err := exec.LookPath("rpm"); err != nil {
		return
	}
	out, err := exec.Command("rpm", "-qp", "--qf", "%{NAME}\n%{VERSION}\n%{ARCH}\n%{SUMMARY}\n", filePath).Output()
	if err != nil {
		return
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) >= 1 && strings.TrimSpace(lines[0]) != "" {
		res.Name = strings.TrimSpace(lines[0])
	}
	if len(lines) >= 2 && strings.TrimSpace(lines[1]) != "" {
		res.Version = strings.TrimSpace(lines[1])
	}
	if len(lines) >= 3 && strings.TrimSpace(lines[2]) != "" {
		res.Arch = normalizeArch(lines[2])
	}
	if len(lines) >= 4 && strings.TrimSpace(lines[3]) != "" {
		res.Description = strings.TrimSpace(lines[3])
	}
}

func inspectPE(filePath string, res *InspectResult) {
	f, err := pe.Open(filePath)
	if err != nil {
		return
	}
	defer f.Close()

	res.Platform = "windows"
	switch f.Machine {
	case pe.IMAGE_FILE_MACHINE_AMD64:
		res.Arch = "amd64"
	case pe.IMAGE_FILE_MACHINE_ARM64:
		res.Arch = "arm64"
	case pe.IMAGE_FILE_MACHINE_I386:
		res.Arch = "386"
	}

	rsrc := f.Section(".rsrc")
	if rsrc == nil || rsrc.Size == 0 || rsrc.Size > 8<<20 {
		return
	}
	data, err := rsrc.Data()
	if err != nil {
		return
	}

	if prod := extractUTF16VersionField(data, "ProductName"); prod != "" {
		res.Name = prod
	} else if desc := extractUTF16VersionField(data, "FileDescription"); desc != "" {
		res.Name = desc
	}
	if ver := extractUTF16VersionField(data, "ProductVersion"); ver != "" {
		res.Version = ver
	} else if ver := extractUTF16VersionField(data, "FileVersion"); ver != "" {
		res.Version = ver
	}
	if desc := extractUTF16VersionField(data, "FileDescription"); desc != "" && res.Description == "" {
		res.Description = desc
	}

	// Look for an embedded PNG icon inside PE resources (Vista+ ICO PNG entry).
	if idx := bytes.Index(data, pngSig); idx >= 0 {
		rest := data[idx:]
		if end := bytes.Index(rest, pngIEND); end > 0 && end+len(pngIEND) <= 256<<10 {
			pngBytes := rest[:end+len(pngIEND)]
			res.IconData = "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes)
		}
	}
}

func extractUTF16VersionField(rsrc []byte, key string) string {
	needle := encodeUTF16LE(key + "\x00")
	pos := bytes.Index(rsrc, needle)
	if pos < 0 {
		return ""
	}
	start := pos + len(needle)
	// Skip 2-byte zero padding up to 6 bytes to align to UTF-16LE value string.
	for skip := 0; skip < 6 && start+1 < len(rsrc) && rsrc[start] == 0 && rsrc[start+1] == 0; skip += 2 {
		start += 2
	}
	var units []uint16
	for i := start; i+1 < len(rsrc) && len(units) < 120; i += 2 {
		u := binary.LittleEndian.Uint16(rsrc[i : i+2])
		if u == 0 {
			break
		}
		if u < 0x20 || u == 0xFFFF {
			return ""
		}
		units = append(units, u)
	}
	return strings.TrimSpace(string(utf16.Decode(units)))
}

func encodeUTF16LE(s string) []byte {
	runes := utf16.Encode([]rune(s))
	out := make([]byte, len(runes)*2)
	for i, r := range runes {
		binary.LittleEndian.PutUint16(out[i*2:i*2+2], r)
	}
	return out
}
