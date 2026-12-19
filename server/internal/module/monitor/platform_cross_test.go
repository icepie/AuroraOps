package monitor

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func TestCPUUsagePercentCalculation(t *testing.T) {
	prev := &cpuTicks{total: 600, idle: 450}
	next := &cpuTicks{total: 700, idle: 500}
	if pct := cpuUsagePercent(prev, next); pct == nil || *pct != 50 {
		t.Fatalf("expected 50%% cpu usage, got %v", pct)
	}
	// Counter reset or reversed ticks must return nil
	if pct := cpuUsagePercent(next, prev); pct != nil {
		t.Fatalf("reversed ticks should return nil, got %v", *pct)
	}
	if pct := cpuUsagePercent(nil, next); pct != nil {
		t.Fatalf("nil prev should return nil, got %v", *pct)
	}
}

func TestResolveExistingPathCrossPlatform(t *testing.T) {
	base := t.TempDir()
	nested := filepath.Join(base, "new", "storage", "releases")
	resolved, ok := resolveExistingPath(nested)
	if !ok || resolved != base {
		t.Fatalf("expected fallback to %q, got %q (%v)", base, resolved, ok)
	}
	if _, ok := resolveExistingPath(filepath.Join(base, "invalid\x00")); ok {
		t.Fatal("path with NUL byte must be rejected")
	}
}

func TestServiceMetricsCrossPlatformAndPrivacyBoundaries(t *testing.T) {
	dataPath := t.TempDir()
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	NewHandler(dataPath).Service(c)
	var env response.Envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	payload, ok := env.Data.(map[string]any)
	if !ok || env.Code != response.CodeOK {
		t.Fatalf("bad monitor result: %+v", env)
	}
	disk := payload["disk"].(map[string]any)
	total, ok := disk["totalBytes"].(float64)
	if !ok || total <= 0 || disk["usedBytes"].(float64) > total {
		t.Fatalf("invalid filesystem counters: %+v", disk)
	}
	network := payload["network"].(map[string]any)
	if len(network) != 2 {
		t.Fatalf("unexpected network fields: %+v", network)
	}
	host := payload["host"].(map[string]any)
	if host["cpuCores"].(float64) < 1 {
		t.Fatalf("missing host cpuCores: %+v", host)
	}
	sys := payload["system"].(map[string]any)
	if sys["memoryTotalBytes"] == nil {
		t.Fatalf("expected system memoryTotalBytes: %+v", sys)
	}
	if strings.Contains(rec.Body.String(), dataPath) || strings.Contains(rec.Body.String(), `"interfaces"`) {
		t.Fatal("private path or interface identities are exposed")
	}
	diskUsed, diskTotal, _, _ := platformIO(filepath.Join(dataPath, "new", "storage", "releases"))
	if diskUsed == nil || diskTotal == nil || float64(*diskTotal) != total {
		t.Fatal("new installation should use the filesystem containing the not-yet-created releases directory")
	}
	if diskUsed, diskTotal, _, _ := platformIO(filepath.Join(dataPath, "invalid\x00")); diskUsed != nil || diskTotal != nil {
		t.Fatal("invalid path must not fall back")
	}
}
