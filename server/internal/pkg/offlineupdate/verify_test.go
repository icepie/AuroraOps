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
	"hash/crc32"
	"os"
	"strings"
	"testing"
	"time"
)

func elfFixture(machine uint16) []byte {
	b := make([]byte, 64)
	copy(b, []byte{0x7f, 'E', 'L', 'F', 2, 1, 1})
	binary.LittleEndian.PutUint16(b[16:18], 2)
	binary.LittleEndian.PutUint16(b[18:20], machine)
	binary.LittleEndian.PutUint64(b[24:32], 1)
	return b
}

func debFixture() []byte {
	return []byte("!<arch>\ndebian-binary/  0           0     0     100644  4         `\n2.0\n")
}

func testManifest() (Manifest, Options, map[string][]byte) {
	now := time.Date(2026, 12, 20, 13, 0, 0, 0, time.UTC)
	opt := Options{Deployment: "linux-standalone", Architecture: "arm64", CurrentVersion: "1.0.0", LastReleaseSequence: 7, Now: now}
	m := Manifest{FormatVersion: 1, Product: "auroraops", ReleaseID: "release-8", ReleaseSequence: 8,
		ReleasedAt: now.Add(-time.Hour), ExpiresAt: now.Add(time.Hour), Deployment: opt.Deployment,
		MinimumSourceVersion: "1.0.0", TargetVersion: "1.1.0",
		Artifacts: []Artifact{
			{Kind: "server", Platform: "linux", Architecture: "arm64", Format: "elf", Path: "artifacts/auroraops-server", Version: "1.1.0", DatabaseMigration: "required"},
			{Kind: "client", Platform: "linux", Architecture: "amd64", Format: "deb", Path: "artifacts/installer.deb", Version: "1.1.0"},
		},
	}
	files := map[string][]byte{m.Artifacts[0].Path: elfFixture(183), m.Artifacts[1].Path: debFixture()}
	for i, a := range m.Artifacts {
		content := files[a.Path]
		digest := sha256.Sum256(content)
		m.Artifacts[i].Size = uint64(len(content))
		m.Artifacts[i].SHA256 = hex.EncodeToString(digest[:])
	}
	return m, opt, files
}

type testFile struct {
	name string
	raw  []byte
	mode os.FileMode
}

func bundle(t *testing.T, key ed25519.PrivateKey, manifest any, files map[string][]byte, extra ...testFile) []byte {
	t.Helper()
	data, ok := manifest.([]byte)
	if !ok {
		var err error
		data, err = json.Marshal(manifest)
		if err != nil {
			t.Fatal(err)
		}
	}
	var buffer bytes.Buffer
	zipper := zip.NewWriter(&buffer)
	write := func(f testFile) {
		h := &zip.FileHeader{Name: f.name, Method: zip.Deflate}
		if f.mode != 0 {
			h.SetMode(f.mode)
		}
		w, err := zipper.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(f.raw); err != nil {
			t.Fatal(err)
		}
	}
	write(testFile{name: ManifestName, raw: data})
	write(testFile{name: SignatureName, raw: ed25519.Sign(key, data)})
	for n, b := range files {
		write(testFile{name: n, raw: b})
	}
	for _, item := range extra {
		write(item)
	}
	if err := zipper.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func check(t *testing.T, body []byte, key ed25519.PublicKey, opt Options, want string) {
	t.Helper()
	r, err := Verify(bytes.NewReader(body), int64(len(body)), key, opt)
	if want == "" {
		if err != nil || r.Mode != "verify-only" || r.ArtifactCount == 0 || len(r.ManifestSHA256) != 64 {
			t.Fatalf("verification failed: %+v %v", r, err)
		}
	} else if err == nil || !strings.Contains(err.Error(), want) || r.ArtifactCount != 0 {
		t.Fatalf("want error %q; got %+v, %v", want, r, err)
	}
}

func TestVerifiedCombinedAndClientOnly(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	m, opt, files := testManifest()
	body := bundle(t, private, m, files)
	snapshot := bytes.Clone(body)
	check(t, body, public, opt, "")
	if !bytes.Equal(body, snapshot) {
		t.Fatal("verifier mutated input")
	}
	m.Deployment = "linux-container"
	opt.Deployment = m.Deployment
	delete(files, m.Artifacts[0].Path)
	m.Artifacts = m.Artifacts[1:]
	check(t, bundle(t, private, m, files), public, opt, "")
}

func TestRejectsInvalidSignatureAndSignedMetadata(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(nil)
	wrong, _, _ := ed25519.GenerateKey(nil)
	m, opt, files := testManifest()
	check(t, bundle(t, private, m, files), wrong, opt, "signature did not verify")
	for _, tt := range []struct {
		name, want string
		modify     func(*Manifest, *Options)
	}{
		{"expired", "validity", func(m *Manifest, o *Options) { m.ExpiresAt = o.Now }},
		{"future", "validity", func(m *Manifest, o *Options) { m.ReleasedAt = o.Now.Add(time.Minute) }},
		{"replay", "sequence", func(m *Manifest, o *Options) { o.LastReleaseSequence = m.ReleaseSequence }},
		{"wrong product", "product", func(m *Manifest, o *Options) { m.Product = "not-auroraops" }},
		{"wrong target", "deployment", func(m *Manifest, o *Options) { o.Deployment = "linux-container" }},
		{"server under container policy", "not eligible", func(m *Manifest, o *Options) { m.Deployment = "linux-container"; o.Deployment = m.Deployment }},
		{"wrong architecture", "not eligible", func(m *Manifest, o *Options) { o.Architecture = "amd64" }},
		{"downgrade", "not eligible", func(m *Manifest, o *Options) { o.CurrentVersion = "2.0.0" }},
		{"minimum source", "source-version", func(m *Manifest, o *Options) { o.CurrentVersion = "0.9.0" }},
		{"path mismatch", "missing target", func(m *Manifest, o *Options) { m.Artifacts[1].Path = "artifacts/not-there.deb" }},
		{"artifact bound", "size", func(m *Manifest, o *Options) { m.Artifacts[1].Size = maxClientBytes + 1 }},
		{"unrecognized migration", "not eligible", func(m *Manifest, o *Options) { m.Artifacts[0].DatabaseMigration = "arbitrary" }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			m, opt, files := testManifest()
			tt.modify(&m, &opt)
			check(t, bundle(t, private, m, files), public, opt, tt.want)
		})
	}
	raw, _ := json.Marshal(m)
	duplicate := append([]byte(`{"formatVersion":1,`), raw[1:]...)
	check(t, bundle(t, private, duplicate, files), public, opt, "duplicate manifest key")
	unknown := append([]byte(`{"unrecognizedProperty":1,`), raw[1:]...)
	check(t, bundle(t, private, unknown, files), public, opt, "unknown field")
	deep := []byte(`{"artifacts":` + strings.Repeat("[", 10) + "0" + strings.Repeat("]", 10) + "}")
	check(t, bundle(t, private, deep, files), public, opt, "nesting")
}

func TestRejectsUnsafeZIPAndWrongTargetBytes(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(nil)
	for _, tt := range []struct {
		name, want string
		file       testFile
	}{
		{"unlisted", "unlisted", testFile{name: "artifacts/other.deb", raw: debFixture()}},
		{"casefold duplicate", "unsupported ZIP entry", testFile{name: "artifacts/INSTALLER.deb", raw: debFixture()}},
		{"unsafe path", "unsupported ZIP entry", testFile{name: "artifacts/../other.deb", raw: debFixture()}},
		{"symlink", "unsupported ZIP entry", testFile{name: "artifacts/link", raw: []byte("other"), mode: os.ModeSymlink | 0777}},
		{"embedded key", "unsupported ZIP entry", testFile{name: "new-public-key.pem", raw: []byte("untrusted key")}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			m, opt, files := testManifest()
			check(t, bundle(t, private, m, files, tt.file), public, opt, tt.want)
		})
	}
	m, opt, files := testManifest()
	files[m.Artifacts[0].Path][0] = 0
	check(t, bundle(t, private, m, files), public, opt, "SHA-256 mismatch")
	m, opt, files = testManifest()
	files[m.Artifacts[0].Path] = elfFixture(62)
	d := sha256.Sum256(files[m.Artifacts[0].Path])
	m.Artifacts[0].SHA256 = hex.EncodeToString(d[:])
	check(t, bundle(t, private, m, files), public, opt, "file header")
	m, opt, files = testManifest()
	raw := bundle(t, private, m, files)
	binary.LittleEndian.PutUint16(raw[len(raw)-12:], maxEntries+1)
	check(t, raw, public, opt, "oversized ZIP directory")
	m.Notes = strings.Repeat("a", int(maxMetadata)+1)
	check(t, bundle(t, private, m, files), public, opt, "oversized metadata")
}

func TestTrustedKeyPEM(t *testing.T) {
	public, _, _ := ed25519.GenerateKey(nil)
	encoded, err := x509.MarshalPKIXPublicKey(public)
	if err != nil {
		t.Fatal(err)
	}
	blob := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: encoded})
	got, err := PublicKey(blob)
	if err != nil || !bytes.Equal(public, got) {
		t.Fatalf("failed to accept selected public key: %v", err)
	}
	if _, err := PublicKey(bytes.Join([][]byte{blob, blob}, nil)); err == nil {
		t.Fatal("accepted multiple keys")
	}
	if _, err := PublicKey([]byte("not a public key")); err == nil {
		t.Fatal("accepted malformed key")
	}
}

func TestRejectsUnindexedBytesAndLocalPathMismatch(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(nil)
	m, opt, files := testManifest()
	raw := bundle(t, private, m, files)
	changed := bytes.Clone(raw)
	copy(changed[30:30+len(ManifestName)], "manifesx.json")
	check(t, changed, public, opt, "local path mismatch")
	directory := binary.LittleEndian.Uint32(raw[len(raw)-6 : len(raw)-2])
	withPadding := append(bytes.Clone(raw[:directory]), 0)
	withPadding = append(withPadding, raw[directory:]...)
	binary.LittleEndian.PutUint32(withPadding[len(withPadding)-6:len(withPadding)-2], directory+1)
	check(t, withPadding, public, opt, "unindexed local bytes")
	if _, err := Verify(bytes.NewReader(raw), MaxArchiveBytes+1, public, opt); err == nil || !strings.Contains(err.Error(), "ZIP file size") {
		t.Fatalf("over-budget archive was not rejected: %v", err)
	}
}

func TestCanonicalZIPWithHeaderSizesAndNoDataDescriptor(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(nil)
	m, opt, files := testManifest()
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	files[ManifestName] = raw
	files[SignatureName] = ed25519.Sign(private, raw)
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	for name, data := range files {
		h := &zip.FileHeader{Name: name, Method: zip.Store, CRC32: crc32.ChecksumIEEE(data), CompressedSize64: uint64(len(data)), UncompressedSize64: uint64(len(data))}
		h.SetMode(0600)
		w, err := z.CreateRaw(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	check(t, out.Bytes(), public, opt, "")
}

func TestClientEnvelopesAndVariantUniqueness(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(nil)
	m, opt, _ := testManifest()
	rpm := make([]byte, 96)
	copy(rpm, []byte{0xed, 0xab, 0xee, 0xdb})
	exe := make([]byte, 70)
	copy(exe, "MZ")
	binary.LittleEndian.PutUint32(exe[60:64], 64)
	copy(exe[64:], "PE\x00\x00")
	binary.LittleEndian.PutUint16(exe[68:70], 0x014c) // NSIS stub, not installed target.
	m.Artifacts = []Artifact{
		{Kind: "client", Platform: "linux", Architecture: "arm64", Path: "artifacts/test.rpm", Format: "rpm", Version: "1.1.0"},
		{Kind: "client", Platform: "windows", Architecture: "amd64", Path: "artifacts/test.exe", Format: "setup-exe", Version: "1.1.0"},
	}
	files := map[string][]byte{m.Artifacts[0].Path: rpm, m.Artifacts[1].Path: exe}
	for i, a := range m.Artifacts {
		b := files[a.Path]
		m.Artifacts[i].Size = uint64(len(b))
		h := sha256.Sum256(b)
		m.Artifacts[i].SHA256 = hex.EncodeToString(h[:])
	}
	check(t, bundle(t, private, m, files), public, opt, "")
	duplicate := m.Artifacts[0]
	duplicate.Path = "artifacts/test-second.rpm"
	files[duplicate.Path] = rpm
	m.Artifacts = append(m.Artifacts, duplicate)
	check(t, bundle(t, private, m, files), public, opt, "duplicate client version")
}
