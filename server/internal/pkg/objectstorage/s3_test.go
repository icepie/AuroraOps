package objectstorage

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"auroraops/internal/config"
)

func TestDefaultAndInvalidSettings(t *testing.T) {
	if store, err := New(config.Default().Storage); err != nil || store != nil {
		t.Fatalf("default mode must not depend on S3: %v", err)
	}
	for _, raw := range []string{
		"", "ftp://s3.test", "https://user:secret@s3.test", "https://s3.test/query",
		"https://s3.test?x=1", "https://s3.test/#", "https://s3.test/a%2fb",
		"https://s3.test:65536", "https://s3.test:", "http://..",
	} {
		if _, err := validateEndpoint(raw); err == nil || strings.Contains(err.Error(), "secret") {
			t.Errorf("accepted invalid endpoint or revealed credentials")
		}
	}
}

func TestReadCredentialsFromFile(t *testing.T) {
	t.Setenv("TEST_S3_CREDENTIAL", "")
	path := filepath.Join(t.TempDir(), "credential")
	if err := os.WriteFile(path, []byte("random-secret\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TEST_S3_CREDENTIAL_FILE", path)
	if val, err := readCredential("TEST_S3_CREDENTIAL"); err != nil || val != "random-secret" {
		t.Fatal("failed to load and trim credential from file")
	}
	t.Setenv("TEST_S3_CREDENTIAL", "override")
	if _, err := readCredential("TEST_S3_CREDENTIAL"); err == nil {
		t.Fatal("accepted ambiguous direct and file credentials")
	}
}

func TestS3SignedPathStyleAndBoundedFetch(t *testing.T) {
	t.Setenv("AURORA_STORAGE_ACCESS_KEY", "test-user")
	t.Setenv("AURORA_STORAGE_SECRET_KEY", "random-test-secret")
	t.Setenv("AURORA_STORAGE_ACCESS_KEY_FILE", "")
	t.Setenv("AURORA_STORAGE_SECRET_KEY_FILE", "")
	validKey := "branding/logo/" + strings.Repeat("a", 64) + ".png"
	var mu sync.Mutex
	var object []byte
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path != "/private-bucket/env/test/"+validKey ||
			!strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=test-user/") {
			t.Errorf("unexpected SDK request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch r.Method {
		case http.MethodPut:
			if r.Header.Get("Content-Type") != "image/png" {
				t.Errorf("unexpected content type %q", r.Header.Get("Content-Type"))
			}
			data, err := io.ReadAll(r.Body)
			if err != nil {
				t.Errorf("read test request: %v", err)
			}
			object = data
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			if _, err := w.Write(object); err != nil && len(object) <= maxImage {
				t.Errorf("write test object: %v", err)
			}
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer mock.Close()
	store, err := New(config.StorageConfig{Driver: "s3", Endpoint: mock.URL, Bucket: "private-bucket", Region: "us-east-1", KeyPrefix: "env/test"})
	if err != nil {
		t.Fatal(err)
	}
	want := []byte("test object")
	if err := store.Put(t.Context(), validKey, want); err != nil {
		t.Fatal(err)
	}
	if got, err := store.Get(t.Context(), validKey); err != nil || !bytes.Equal(got, want) {
		t.Fatalf("wrong object payload: %v", err)
	}
	mu.Lock()
	object = bytes.Repeat([]byte{'a'}, maxImage+1)
	mu.Unlock()
	if _, err := store.Get(context.Background(), validKey); err == nil {
		t.Fatal("oversized chunked S3 response accepted")
	}
	if _, err := store.Get(t.Context(), "../secrets"); err == nil {
		t.Fatal("out-of-scope key accepted")
	}
}
