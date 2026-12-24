package releases

import (
	"regexp"
	"strings"
)

// Public download presentation: hide internal build flavors (e.g. "-rs" / "-go")
// and expose installer-style filenames such as AuroraOps-Setup-0.2.6-windows-amd64.exe.
// Stored filenames stay untouched because the client update channel relies on them.

var flavorToken = regexp.MustCompile(`(?i)[-_.](rs|go)(?:[-_.]|$)`)

func isLegacyFlavor(r release) bool {
	v := strings.ToLower(r.Version)
	f := strings.ToLower(r.Filename)
	return strings.Contains(v, "-go") || strings.Contains(f, "-go") ||
		f == "auroraops-client.exe" || f == "auroraops-client"
}

// publicVersion turns "0.2.6-rs.2" into "0.2.6.2" and "0.2.5-rs" into "0.2.5".
func publicVersion(version string) string {
	v := strings.TrimSpace(version)
	v = flavorToken.ReplaceAllStringFunc(v, func(m string) string {
		if strings.HasSuffix(m, "-") || strings.HasSuffix(m, ".") || strings.HasSuffix(m, "_") {
			return "."
		}
		return ""
	})
	v = strings.Trim(v, "-._")
	if v == "" {
		return strings.TrimSpace(version)
	}
	return v
}

func artifactExt(filename string) string {
	f := strings.ToLower(filename)
	for _, ext := range []string{".tar.gz", ".tgz", ".deb", ".rpm", ".exe", ".msi", ".dmg", ".pkg", ".zip", ".appimage"} {
		if strings.HasSuffix(f, ext) {
			return ext
		}
	}
	return ""
}

func isInstaller(r release) bool {
	return strings.Contains(strings.ToLower(r.Filename), "setup")
}

func publicFilename(r release) string {
	ver := strings.TrimPrefix(publicVersion(r.Version), "v")
	ext := artifactExt(r.Filename)
	switch {
	case r.Platform == "windows" && (ext == ".exe" || ext == ".msi"):
		return "AuroraOps-Setup-" + ver + "-windows-" + r.Arch + ext
	case r.Platform == "macos":
		return "AuroraOps-Setup-" + ver + "-macos-" + r.Arch + ext
	default:
		return "auroraops-" + ver + "-" + r.Platform + "-" + r.Arch + ext
	}
}

// publicFilter hides legacy flavor packages when a current package exists for
// the same platform and architecture, so visitors see a single product line.
func publicFilter(list []release) []release {
	current := map[string]bool{}
	installer := map[string]bool{}
	for _, r := range list {
		if !isLegacyFlavor(r) {
			current[r.Platform+"/"+r.Arch] = true
		}
		if isInstaller(r) {
			installer[r.Platform+"/"+r.Arch] = true
		}
	}
	out := list[:0:0]
	for _, r := range list {
		key := r.Platform + "/" + r.Arch
		if isLegacyFlavor(r) && current[key] {
			continue
		}
		// Raw Windows executables stay available for in-place client updates
		// but are hidden from visitors once a Setup installer exists.
		if r.Platform == "windows" && installer[key] && !isInstaller(r) {
			continue
		}
		out = append(out, r)
	}
	return out
}
