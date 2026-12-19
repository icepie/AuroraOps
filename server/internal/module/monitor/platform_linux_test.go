//go:build linux

package monitor

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func TestNetworkCountersAggregateOnly(t *testing.T) {
	header := "Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast| bytes packets errs drop fifo colls carrier compressed\n"
	fields := " 1 0 0 0 0 0 0 "
	input := header + " loopback: 10" + fields + "30" + fields + "\n eth:1: 200" + fields + "400" + fields + "\n"
	rx, tx := parseNetworkCounters(input)
	if rx == nil || tx == nil || *rx != 210 || *tx != 430 {
		t.Fatalf("bad aggregate sample: %v %v", rx, tx)
	}
	for _, invalid := range []string{"invalid", header, header + "broken: 4 5", input + " bad: 18446744073709551615" + fields + "400" + fields + "\n"} {
		if rx, tx := parseNetworkCounters(invalid); rx != nil || tx != nil {
			t.Fatal("invalid network data should be unavailable")
		}
	}
}

func TestServiceMetricsDoNotExposePathOrNetworkIdentity(t *testing.T) {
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
	if strings.Contains(rec.Body.String(), dataPath) || strings.Contains(rec.Body.String(), "\"interfaces\"") {
		t.Fatal("private path or interface identities are exposed")
	}
	if diskUsed, diskTotal, _, _ := platformIO(dataPath + "/new/storage/releases"); diskUsed == nil || diskTotal == nil || float64(*diskTotal) != total {
		t.Fatal("new installation should use the filesystem containing the not-yet-created releases directory")
	}
	if diskUsed, diskTotal, _, _ := platformIO(dataPath + "/invalid\x00"); diskUsed != nil || diskTotal != nil {
		t.Fatal("non-ENOENT error must not fall back")
	}
}
