package objectstorage

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"auroraops/internal/config"
)

func TestPrivateReleaseObjects(t *testing.T) {
	t.Setenv("AURORA_STORAGE_ACCESS_KEY", "fixture")
	t.Setenv("AURORA_STORAGE_SECRET_KEY", "fixture-secret")
	t.Setenv("AURORA_STORAGE_ACCESS_KEY_FILE", "")
	t.Setenv("AURORA_STORAGE_SECRET_KEY_FILE", "")
	id := strings.Repeat("a", 32)
	var mu sync.Mutex
	var value []byte
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path != "/private-bucket/environment/releases/"+id || !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=fixture/") {
			t.Errorf("invalid private object request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(400)
			return
		}
		if r.Header.Get("x-amz-acl") != "" {
			t.Error("request unexpectedly sets object ACL")
		}
		switch r.Method {
		case "PUT":
			data, err := io.ReadAll(r.Body)
			if err != nil || r.Header.Get("Content-Type") != "application/octet-stream" {
				t.Errorf("incoming upload: %v", err)
			}
			value = data
		case "HEAD", "GET":
			w.Header().Set("Content-Length", fmt.Sprint(len(value)))
			if r.Method == "GET" {
				_, _ = w.Write(value)
			}
		case "DELETE":
			value = nil
			w.WriteHeader(204)
		default:
			w.WriteHeader(405)
		}
	}))
	defer mock.Close()
	store, err := New(config.StorageConfig{Driver: "s3", Endpoint: mock.URL, Bucket: "private-bucket", Region: "us-east-1", KeyPrefix: "environment"})
	if err != nil {
		t.Fatal(err)
	}
	artifact := []byte("harmless artifact")
	if err := store.PutRelease(t.Context(), id, bytes.NewReader(artifact), int64(len(artifact))); err != nil {
		t.Fatal(err)
	}
	if size, err := store.SizeRelease(t.Context(), id); err != nil || size != int64(len(artifact)) {
		t.Fatalf("wrong HEAD: %v %v", size, err)
	}
	reader, size, err := store.GetRelease(t.Context(), id)
	if err != nil || size != int64(len(artifact)) {
		t.Fatalf("wrong GET: %v %v", size, err)
	}
	raw, err := io.ReadAll(reader)
	_ = reader.Close()
	if err != nil || !bytes.Equal(raw, artifact) {
		t.Fatalf("wrong upload: %q %v", raw, err)
	}
	if err := store.DeleteRelease(t.Context(), id); err != nil {
		t.Fatal(err)
	}
	if size, err := store.SizeRelease(t.Context(), id); err != nil || size != 0 {
		t.Fatalf("unused object not removed: %v %v", size, err)
	}
	if _, _, err := store.GetRelease(t.Context(), "../branding/logo/a"); err == nil {
		t.Fatal("object path escaped release namespace")
	}
}
