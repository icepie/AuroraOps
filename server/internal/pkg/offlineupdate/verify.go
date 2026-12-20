// Package offlineupdate verifies read-only AuroraOps bundle previews.
// It never extracts archive entries, starts a process, or mutates release state.
package offlineupdate

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	MaxArchiveBytes int64  = 1 << 30
	maxExpanded     uint64 = 1 << 30
	maxServerBytes  uint64 = 512 << 20
	maxClientBytes  uint64 = 256 << 20
	maxMetadata     int64  = 128 << 10
	maxDirectory    uint64 = 1 << 20
	maxEntries             = 66 // manifest/signature plus at most 64 targets
	maxHeader              = 4096
	ManifestName           = "manifest.json"
	SignatureName          = "manifest.sig"
)

var safeSegment = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$`)
var stableVersion = regexp.MustCompile(`^(0|[1-9][0-9]{0,9})\.(0|[1-9][0-9]{0,9})\.(0|[1-9][0-9]{0,9})$`)
var lowercaseHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

type Options struct {
	Deployment          string
	Architecture        string
	CurrentVersion      string
	LastReleaseSequence uint64
	Now                 time.Time
}

type Manifest struct {
	FormatVersion        int        `json:"formatVersion"`
	Product              string     `json:"product"`
	ReleaseID            string     `json:"releaseId"`
	ReleaseSequence      uint64     `json:"releaseSequence"`
	ReleasedAt           time.Time  `json:"releasedAt"`
	ExpiresAt            time.Time  `json:"expiresAt"`
	Deployment           string     `json:"deployment"`
	MinimumSourceVersion string     `json:"minimumSourceVersion"`
	TargetVersion        string     `json:"targetVersion"`
	Notes                string     `json:"notes,omitempty"`
	Artifacts            []Artifact `json:"artifacts"`
}

type Artifact struct {
	Kind              string `json:"kind"`
	Platform          string `json:"platform"`
	Architecture      string `json:"architecture"`
	Format            string `json:"format"`
	Path              string `json:"path"`
	Version           string `json:"version"`
	Size              uint64 `json:"size"`
	SHA256            string `json:"sha256"`
	DatabaseMigration string `json:"databaseMigration,omitempty"`
}

type Report struct {
	Mode           string   `json:"mode"`
	Manifest       Manifest `json:"manifest"`
	ArtifactCount  int      `json:"verifiedArtifacts"`
	ArtifactBytes  uint64   `json:"verifiedArtifactBytes"`
	ManifestSHA256 string   `json:"manifestSha256"`
}

// PublicKey accepts one explicitly selected Ed25519 PKIX public key, encoded as
// PEM. No archive member participates in trust configuration.
func PublicKey(data []byte) (ed25519.PublicKey, error) {
	data = bytes.TrimSpace(data)
	if len(data) > 4096 || !bytes.HasPrefix(data, []byte("-----BEGIN PUBLIC KEY-----")) ||
		bytes.Count(data, []byte("-----BEGIN ")) != 1 {
		return nil, errors.New("trusted key must be one Ed25519 PKIX PEM public key")
	}
	block, rest := pem.Decode(data)
	if block == nil || block.Type != "PUBLIC KEY" || len(block.Headers) != 0 || len(bytes.TrimSpace(rest)) != 0 {
		return nil, errors.New("trusted key must be one Ed25519 PKIX PEM public key")
	}
	p, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse trusted public key: %w", err)
	}
	ed, ok := p.(ed25519.PublicKey)
	if !ok || len(ed) != ed25519.PublicKeySize {
		return nil, errors.New("trusted public key is not Ed25519")
	}
	return ed, nil
}

func Verify(reader io.ReaderAt, size int64, key ed25519.PublicKey, opt Options) (Report, error) {
	if len(key) != ed25519.PublicKeySize {
		return Report{}, errors.New("explicit trusted Ed25519 public key required")
	}
	if !validDeployment(opt.Deployment) || !validArch(opt.Architecture) || !stableVersion.MatchString(opt.CurrentVersion) {
		return Report{}, errors.New("explicit valid deployment, architecture and current version required")
	}
	now := opt.Now
	if now.IsZero() {
		now = time.Now()
	}
	entries, err := readArchive(reader, size)
	if err != nil {
		return Report{}, err
	}
	metadata, err := readMetadata(entries[ManifestName], maxMetadata)
	if err != nil {
		return Report{}, fmt.Errorf("manifest: %w", err)
	}
	signature, err := readMetadata(entries[SignatureName], ed25519.SignatureSize)
	if err != nil {
		return Report{}, fmt.Errorf("signature: %w", err)
	}
	if len(signature) != ed25519.SignatureSize || !ed25519.Verify(key, metadata, signature) {
		return Report{}, errors.New("manifest signature did not verify with the supplied trusted key")
	}
	m, err := decodeManifest(metadata)
	if err != nil {
		return Report{}, err
	}
	total, err := validateManifest(m, opt, now, entries)
	if err != nil {
		return Report{}, err
	}
	for _, a := range m.Artifacts {
		if err := verifyTarget(entries[a.Path], a); err != nil {
			return Report{}, fmt.Errorf("artifact %q: %w", a.Path, err)
		}
	}
	manifestDigest := sha256.Sum256(metadata)
	return Report{
		Mode: "verify-only", Manifest: m, ArtifactCount: len(m.Artifacts), ArtifactBytes: total,
		ManifestSHA256: hex.EncodeToString(manifestDigest[:]),
	}, nil
}

// The canonical end record is checked before archive/zip parses the catalog.
// V1 deliberately excludes comments, ZIP64, split ZIP and self-extracting
// prefixes. A bounded central directory prevents allocation from file count.
func readArchive(reader io.ReaderAt, size int64) (map[string]*zip.File, error) {
	const endLen int64 = 22
	if size < endLen || size > MaxArchiveBytes {
		return nil, errors.New("ZIP file size outside verifier limits")
	}
	tail := make([]byte, endLen)
	if _, err := reader.ReadAt(tail, size-endLen); err != nil {
		return nil, fmt.Errorf("read ZIP end record: %w", err)
	}
	u16 := func(i int) uint16 { return binary.LittleEndian.Uint16(tail[i : i+2]) }
	u32 := func(i int) uint32 { return binary.LittleEndian.Uint32(tail[i : i+4]) }
	count := int(u16(10))
	cdSize, cdOffset := uint64(u32(12)), uint64(u32(16))
	if u32(0) != 0x06054b50 || u16(4) != 0 || u16(6) != 0 || int(u16(8)) != count || u16(20) != 0 ||
		count < 3 || count > maxEntries || cdSize == 0 || cdSize > maxDirectory ||
		cdOffset+cdSize != uint64(size-endLen) {
		return nil, errors.New("unsupported or oversized ZIP directory")
	}
	// A normal ZIP starts with its first local entry header, not a stub.
	var head [4]byte
	if _, err := reader.ReadAt(head[:], 0); err != nil || binary.LittleEndian.Uint32(head[:]) != 0x04034b50 {
		return nil, errors.New("ZIP must begin with a local file header")
	}
	z, err := zip.NewReader(reader, size)
	if err != nil {
		return nil, fmt.Errorf("read ZIP: %w", err)
	}
	if len(z.File) != count {
		return nil, errors.New("ZIP directory entry count mismatch")
	}
	entries := make(map[string]*zip.File, count)
	folded := make(map[string]bool, count)
	type located struct {
		file   *zip.File
		offset uint64
	}
	layout := make([]located, 0, count)
	for _, f := range z.File {
		if !allowedArchiveName(f.Name) || folded[strings.ToLower(f.Name)] || f.NonUTF8 ||
			!f.Mode().IsRegular() || (f.Method != zip.Store && f.Method != zip.Deflate) ||
			f.Flags & ^uint16(0x80e) != 0 || (f.Method == zip.Store && f.Flags&0x6 != 0) ||
			f.CompressedSize64 == 0 || f.UncompressedSize64 == 0 || !boundedExtra(f.Extra) ||
			f.Comment != "" {
			return nil, fmt.Errorf("unsupported ZIP entry %q", f.Name[:min(len(f.Name), 240)])
		}
		offset, err := f.DataOffset()
		if err != nil || offset < 30 || uint64(offset) > cdOffset || f.CompressedSize64 > cdOffset-uint64(offset) {
			return nil, fmt.Errorf("invalid ZIP data offset for %q", f.Name)
		}
		layout = append(layout, located{f, uint64(offset)})
		folded[strings.ToLower(f.Name)] = true
		entries[f.Name] = f
	}
	if err := checkDirectoryLayout(reader, z.File, cdOffset, cdOffset+cdSize); err != nil {
		return nil, err
	}
	sort.Slice(layout, func(i, j int) bool { return layout[i].offset < layout[j].offset })
	cursor := uint64(0)
	for _, entry := range layout {
		next, err := checkLocalLayout(reader, entry.file, cursor, entry.offset, cdOffset)
		if err != nil {
			return nil, fmt.Errorf("invalid ZIP layout for %q: %w", entry.file.Name, err)
		}
		cursor = next
	}
	if cursor != cdOffset {
		return nil, errors.New("ZIP contains unindexed local bytes")
	}
	return entries, nil
}

func checkDirectoryLayout(reader io.ReaderAt, entries []*zip.File, cursor, end uint64) error {
	for _, f := range entries {
		var header [46]byte
		if cursor > end || end-cursor < uint64(len(header)) {
			return errors.New("truncated ZIP directory header")
		}
		if _, err := reader.ReadAt(header[:], int64(cursor)); err != nil {
			return err
		}
		if binary.LittleEndian.Uint32(header[:4]) != 0x02014b50 || binary.LittleEndian.Uint16(header[34:36]) != 0 {
			return errors.New("unsupported split or noncanonical ZIP directory")
		}
		names := uint64(binary.LittleEndian.Uint16(header[28:30]))
		extras := uint64(binary.LittleEndian.Uint16(header[30:32]))
		comments := binary.LittleEndian.Uint16(header[32:34])
		if names != uint64(len(f.Name)) || extras != uint64(len(f.Extra)) || comments != 0 {
			return errors.New("ZIP directory metadata mismatch")
		}
		cursor += uint64(len(header)) + names + extras
	}
	if cursor != end {
		return errors.New("ZIP directory contains unindexed records")
	}
	return nil
}

func checkLocalLayout(reader io.ReaderAt, f *zip.File, cursor, offset, cdOffset uint64) (uint64, error) {
	var header [30]byte
	if cursor > offset || offset-cursor < uint64(len(header)) {
		return 0, errors.New("overlapping or incomplete local header")
	}
	if _, err := reader.ReadAt(header[:], int64(cursor)); err != nil {
		return 0, err
	}
	flags := binary.LittleEndian.Uint16(header[6:8])
	names := uint64(binary.LittleEndian.Uint16(header[26:28]))
	extras := uint64(binary.LittleEndian.Uint16(header[28:30]))
	if binary.LittleEndian.Uint32(header[:4]) != 0x04034b50 || flags != f.Flags ||
		binary.LittleEndian.Uint16(header[8:10]) != f.Method ||
		names != uint64(len(f.Name)) || cursor+uint64(len(header))+names+extras != offset {
		return 0, errors.New("local header differs from the central directory")
	}
	// Name and extras are individually limited by local header UInt16 widths.
	local := make([]byte, names+extras)
	if _, err := reader.ReadAt(local, int64(cursor)+int64(len(header))); err != nil {
		return 0, err
	}
	if string(local[:names]) != f.Name || !boundedExtra(local[names:]) {
		return 0, errors.New("local path mismatch or unsupported extra")
	}
	crc := binary.LittleEndian.Uint32(header[14:18])
	compressed := uint64(binary.LittleEndian.Uint32(header[18:22]))
	raw := uint64(binary.LittleEndian.Uint32(header[22:26]))
	end := offset + f.CompressedSize64
	if flags&8 == 0 {
		if crc != f.CRC32 || compressed != f.CompressedSize64 || raw != f.UncompressedSize64 {
			return 0, errors.New("local size or checksum metadata mismatch")
		}
		return end, nil
	}
	if (crc != 0 && crc != f.CRC32) || (compressed != 0 && compressed != f.CompressedSize64) || (raw != 0 && raw != f.UncompressedSize64) {
		return 0, errors.New("local data descriptor hints do not match the catalog")
	}
	var desc [16]byte
	if end > cdOffset || cdOffset-end < 12 {
		return 0, errors.New("missing ZIP data descriptor")
	}
	if _, err := reader.ReadAt(desc[:12], int64(end)); err != nil {
		return 0, err
	}
	data := desc[:12]
	signedDescriptor := binary.LittleEndian.Uint32(data[:4]) == 0x08074b50
	if signedDescriptor {
		if cdOffset-end < 16 {
			return 0, errors.New("truncated ZIP data descriptor")
		}
		if _, err := reader.ReadAt(desc[12:], int64(end)+12); err != nil {
			return 0, err
		}
		data = desc[4:]
	}
	if binary.LittleEndian.Uint32(data[:4]) != f.CRC32 ||
		uint64(binary.LittleEndian.Uint32(data[4:8])) != f.CompressedSize64 ||
		uint64(binary.LittleEndian.Uint32(data[8:12])) != f.UncompressedSize64 {
		return 0, errors.New("ZIP data descriptor does not match the catalog")
	}
	if signedDescriptor {
		return end + 16, nil
	}
	return end + 12, nil
}

func boundedExtra(extra []byte) bool {
	for len(extra) > 0 {
		if len(extra) < 4 {
			return false
		}
		id := binary.LittleEndian.Uint16(extra[:2])
		n := int(binary.LittleEndian.Uint16(extra[2:4]))
		if id == 1 || n > len(extra)-4 {
			return false
		} // no per-entry ZIP64
		extra = extra[4+n:]
	}
	return true
}

func allowedArchiveName(path string) bool {
	if path == ManifestName || path == SignatureName {
		return true
	}
	if len(path) > 240 || !strings.HasPrefix(path, "artifacts/") {
		return false
	}
	for _, part := range strings.Split(path, "/") {
		if !safeSegment.MatchString(part) || strings.HasSuffix(part, ".") {
			return false
		}
	}
	return true
}

func readMetadata(f *zip.File, max int64) ([]byte, error) {
	if f == nil || f.UncompressedSize64 > uint64(max) {
		return nil, errors.New("missing or oversized metadata")
	}
	reader, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > max || len(data) == 0 || uint64(len(data)) != f.UncompressedSize64 {
		return nil, errors.New("invalid metadata length")
	}
	return data, nil
}

func decodeManifest(raw []byte) (Manifest, error) {
	if !utf8.Valid(raw) {
		return Manifest{}, errors.New("manifest is not valid UTF-8")
	}
	tokens := json.NewDecoder(bytes.NewReader(raw))
	tokens.UseNumber()
	if err := consumeUniqueJSON(tokens, 0); err != nil {
		return Manifest{}, fmt.Errorf("manifest: %w", err)
	}
	if _, err := tokens.Token(); err != io.EOF {
		return Manifest{}, errors.New("unexpected trailing manifest content")
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	var m Manifest
	if err := d.Decode(&m); err != nil {
		return Manifest{}, fmt.Errorf("invalid manifest: %w", err)
	}
	return m, nil
}

// Reject ambiguous repeated keys and noncanonical key spelling before
// decoding the typed manifest. The recursive walk itself is bounded.
func consumeUniqueJSON(d *json.Decoder, depth int) error {
	if depth > 8 {
		return errors.New("metadata nesting exceeds limit")
	}
	t, err := d.Token()
	if err != nil {
		return err
	}
	switch t {
	case json.Delim('{'):
		seen := map[string]bool{}
		for d.More() {
			key, err := d.Token()
			if err != nil {
				return err
			}
			s, ok := key.(string)
			if !ok || !exactKey(depth, s) {
				return errors.New("unknown field or wrong key spelling in manifest")
			}
			if seen[s] {
				return errors.New("duplicate manifest key")
			}
			seen[s] = true
			if err := consumeUniqueJSON(d, depth+1); err != nil {
				return err
			}
		}
		end, err := d.Token()
		if err != nil || end != json.Delim('}') {
			return errors.New("invalid object terminator")
		}
	case json.Delim('['):
		for d.More() {
			if err := consumeUniqueJSON(d, depth+1); err != nil {
				return err
			}
		}
		end, err := d.Token()
		if err != nil || end != json.Delim(']') {
			return errors.New("invalid array terminator")
		}
	default:
		if _, isDelim := t.(json.Delim); isDelim {
			return errors.New("unexpected metadata delimiter")
		}
	}
	return nil
}

func exactKey(depth int, key string) bool {
	switch depth {
	case 0:
		switch key {
		case "formatVersion", "product", "releaseId", "releaseSequence", "releasedAt", "expiresAt",
			"deployment", "minimumSourceVersion", "targetVersion", "notes", "artifacts":
			return true
		}
	case 2:
		switch key {
		case "kind", "platform", "architecture", "format", "path", "version", "size", "sha256", "databaseMigration":
			return true
		}
	}
	return false
}

func validArch(s string) bool       { return s == "amd64" || s == "arm64" }
func validDeployment(s string) bool { return s == "linux-standalone" || s == "linux-container" }

func compareVersion(a, b string) int {
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < 3; i++ {
		left, _ := strconv.ParseUint(x[i], 10, 64)
		right, _ := strconv.ParseUint(y[i], 10, 64)
		if left < right {
			return -1
		}
		if left > right {
			return 1
		}
	}
	return 0
}

func validateManifest(m Manifest, opt Options, now time.Time, entries map[string]*zip.File) (uint64, error) {
	if m.FormatVersion != 1 || m.Product != "auroraops" || !safeSegment.MatchString(m.ReleaseID) {
		return 0, errors.New("manifest format, product or release ID rejected")
	}
	if m.ReleaseSequence <= opt.LastReleaseSequence {
		return 0, errors.New("manifest release sequence is not newer than the supplied policy")
	}
	if m.ReleasedAt.IsZero() || m.ExpiresAt.IsZero() || m.ReleasedAt.After(now) ||
		!m.ExpiresAt.After(now) || !m.ExpiresAt.After(m.ReleasedAt) {
		return 0, errors.New("manifest release is not within its validity window")
	}
	if m.Deployment != opt.Deployment {
		return 0, errors.New("manifest deployment does not match local policy")
	}
	if !stableVersion.MatchString(m.MinimumSourceVersion) || !stableVersion.MatchString(m.TargetVersion) ||
		len(m.Notes) > 16000 || len(m.Artifacts) == 0 || len(m.Artifacts) > maxEntries-2 {
		return 0, errors.New("manifest version, notes or target count rejected")
	}

	if compareVersion(opt.CurrentVersion, m.MinimumSourceVersion) < 0 ||
		compareVersion(m.TargetVersion, m.MinimumSourceVersion) < 0 {
		return 0, errors.New("installed version is below the bundle source-version requirement")
	}
	if len(entries) != len(m.Artifacts)+2 {
		return 0, errors.New("missing or unlisted archive entries")
	}
	total := uint64(0)
	paths := map[string]bool{}
	variants := map[string]bool{}
	serverSeen := false
	for _, a := range m.Artifacts {
		if !strings.HasPrefix(a.Path, "artifacts/") || !allowedArchiveName(a.Path) || paths[a.Path] ||
			!validArch(a.Architecture) || !stableVersion.MatchString(a.Version) ||
			!lowercaseHash.MatchString(a.SHA256) {
			return 0, errors.New("invalid artifact metadata or repeated target path")
		}
		paths[a.Path] = true
		var limit uint64
		switch a.Kind {
		case "server":
			limit = maxServerBytes
			if serverSeen || m.Deployment != "linux-standalone" || a.Platform != "linux" ||
				a.Architecture != opt.Architecture || a.Format != "elf" || a.Version != m.TargetVersion ||
				compareVersion(a.Version, opt.CurrentVersion) <= 0 ||
				(a.DatabaseMigration != "none" && a.DatabaseMigration != "required") {
				return 0, errors.New("server artifact not eligible for this deployment, architecture or source version")
			}
			serverSeen = true
		case "client":
			limit = maxClientBytes
			if !clientTarget(a) || a.DatabaseMigration != "" {
				return 0, errors.New("invalid client artifact platform or format")
			}
			// Match the existing release storage uniqueness constraint. DEB and RPM
			// for the same version/platform/arch cannot share this bundle v1.
			id := a.Version + "|" + a.Platform + "|" + a.Architecture
			if variants[id] {
				return 0, errors.New("duplicate client version/platform/architecture")
			}
			variants[id] = true
		default:
			return 0, errors.New("unsupported artifact kind")
		}
		f := entries[a.Path]
		if a.Size == 0 || a.Size > limit || total > maxExpanded-a.Size || f == nil || f.UncompressedSize64 != a.Size {
			return 0, errors.New("missing target or artifact size exceeds verifier policy")
		}
		total += a.Size
	}
	return total, nil
}

func clientTarget(a Artifact) bool {
	switch a.Platform {
	case "linux":
		return (a.Format == "deb" && strings.HasSuffix(a.Path, ".deb")) ||
			(a.Format == "rpm" && strings.HasSuffix(a.Path, ".rpm"))
	case "windows":
		return a.Architecture == "amd64" && a.Format == "setup-exe" && strings.HasSuffix(a.Path, ".exe")
	default:
		return false
	}
}

type prefixWriter struct{ data []byte }

func (p *prefixWriter) Write(data []byte) (int, error) {
	n := len(data)
	if room := maxHeader - len(p.data); room > 0 {
		p.data = append(p.data, data[:min(n, room)]...)
	}
	return n, nil
}

func verifyTarget(f *zip.File, a Artifact) error {
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	h := sha256.New()
	p := &prefixWriter{}
	n, err := io.Copy(io.MultiWriter(h, p), io.LimitReader(r, int64(a.Size)+1))
	if err != nil {
		return err
	}
	if uint64(n) != a.Size {
		return errors.New("target byte length mismatch")
	}
	if hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
		return errors.New("target SHA-256 mismatch")
	}
	if !validHeader(p.data, a) {
		return errors.New("target file header does not match signed type")
	}
	return nil
}

func validHeader(b []byte, a Artifact) bool {
	switch a.Format {
	case "elf":
		if len(b) < 64 || !bytes.Equal(b[:6], []byte{0x7f, 'E', 'L', 'F', 2, 1}) || b[6] != 1 ||
			binary.LittleEndian.Uint64(b[24:32]) == 0 {
			return false
		}
		kind := binary.LittleEndian.Uint16(b[16:18])
		if kind != 2 && kind != 3 {
			return false
		}
		machine := binary.LittleEndian.Uint16(b[18:20])
		return (a.Architecture == "amd64" && machine == 62) || (a.Architecture == "arm64" && machine == 183)
	case "deb":
		return len(b) >= 72 && string(b[:8]) == "!<arch>\n" &&
			strings.TrimSuffix(strings.TrimSpace(string(b[8:24])), "/") == "debian-binary" &&
			strings.TrimSpace(string(b[56:66])) == "4" && string(b[66:72]) == "`\n2.0\n"
	case "rpm":
		return len(b) >= 96 && bytes.Equal(b[:4], []byte{0xed, 0xab, 0xee, 0xdb})
	case "setup-exe":
		if len(b) < 64 || string(b[:2]) != "MZ" {
			return false
		}
		offset := uint64(binary.LittleEndian.Uint32(b[60:64]))
		if offset < 64 || offset+6 > uint64(len(b)) || string(b[offset:offset+4]) != "PE\x00\x00" {
			return false
		}
		machine := binary.LittleEndian.Uint16(b[offset+4 : offset+6])
		// A 32-bit NSIS stub can install a 64-bit payload. Payload architecture
		// is a signed assertion; no nested setup content is opened.
		return machine == 0x014c || machine == 0x8664
	}
	return false
}
