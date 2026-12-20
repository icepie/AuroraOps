package enrollment_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/db"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestDiagnosticIngestHTTPSFixedSummaryRetainsSafeProducerAck(t *testing.T) {
	ctx := context.Background()
	cfg := config.Default()
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = "file:diagnostic_ingest_http?mode=memory&cache=shared"
	g, err := db.Open(cfg.Database)
	require := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	require(err)
	require(ops.AutoMigrate(g))
	require(enrollment.AutoMigrate(g))
	s := enrollment.NewService(g, nil, t.TempDir(), "QA diagnostics")
	tkn, err := s.IssueToken(ctx, enrollment.IssueTokenInput{Label: "synthetic QA", TTLMinutes: 10})
	require(err)
	deviceUUID := uuid.NewString()
	registered, err := s.RegisterDevice(ctx, enrollment.RegisterDeviceInput{EnrollmentToken: tkn.Plaintext, DeviceUUID: deviceUUID, DeviceName: "QA synthetic device"})
	require(err)
	h := gin.New()
	h.POST("/api/v1/client/diagnostics/logs", enrollment.NewHandler(s).ClientIngestDiagnostics)
	srv := httptest.NewTLSServer(h)
	defer srv.Close()
	type event struct {
		ID         string         `json:"eventId"`
		Level      string         `json:"level"`
		Category   string         `json:"category"`
		Message    string         `json:"message"`
		Metadata   map[string]any `json:"metadata,omitempty"`
		OccurredAt string         `json:"occurredAt"`
	}
	id := func() string { return "evt_" + uuid.NewString() }
	now := time.Now().UTC().Truncate(time.Second)
	newEvent := func(category, level, msg string, meta map[string]any) event {
		return event{ID: id(), Level: level, Category: category, Message: msg, Metadata: meta, OccurredAt: now.Format(time.RFC3339)}
	}
	goConnect := newEvent("connect", "warn", "server probe failed: https://qa-private.invalid/example /qa/private/host1", map[string]any{"serverUrl": "https://qa-private.invalid/example"})
	goEnroll := newEvent("enroll", "info", "device enrolled as #1 (QA-private Device Name)", map[string]any{"core": "go", "gui": "mygo"})
	rustEnroll := newEvent("enroll", "info", "device enrolled as #2", nil)
	rustAuth := newEvent("auth", "warn", "local device password change rejected", nil)

	body := func(ev ...event) []byte {
		t.Helper()
		b, err := json.Marshal(map[string]any{"events": ev})
		require(err)
		return b
	}
	type answer struct {
		Code int                               `json:"code"`
		Data enrollment.DiagnosticIngestResult `json:"data"`
	}
	post := func(raw []byte, credential string, chunked bool, wantStatus, wantCode int) answer {
		t.Helper()
		r, err := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+"/api/v1/client/diagnostics/logs", bytes.NewReader(raw))
		require(err)
		if chunked {
			r.ContentLength = -1
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Device-UUID", deviceUUID)
		r.Header.Set("X-Device-Credential", credential)
		resp, err := srv.Client().Do(r)
		require(err)
		defer resp.Body.Close()
		var a answer
		require(json.NewDecoder(resp.Body).Decode(&a))
		if resp.StatusCode != wantStatus || a.Code != wantCode {
			t.Fatalf("status/code = %d/%d, expected %d/%d", resp.StatusCode, a.Code, wantStatus, wantCode)
		}
		return a
	}
	stamp := func() (int64, *time.Time) {
		t.Helper()
		var count int64
		require(g.Model(&enrollment.DiagnosticLogRecord{}).Count(&count).Error)
		var binding enrollment.DeviceEnrollment
		require(g.Where("device_id = ?", registered.DeviceID).First(&binding).Error)
		return count, binding.LastDiagnosticAt
	}
	oldEvent := newEvent("enroll", "info", "historic private message", nil)
	require(g.Create(&enrollment.DiagnosticLogRecord{
		DeviceID: registered.DeviceID, DeviceUUID: deviceUUID, EventID: oldEvent.ID, Category: "enroll", Level: "info",
		Message: "legacy QA record remains unchanged", MetadataJSON: `{"old":"private historical fixture"}`, OccurredAt: now, ReceivedAt: now,
	}).Error)
	credential := registered.DeviceCredential
	first := post(body(goConnect, goEnroll, rustEnroll, rustAuth, oldEvent, goConnect), credential, false, 200, 0).Data
	if first.Accepted != 4 || first.Deduplicated != 2 || first.Rejected != 0 || len(first.AckedIDs) != 6 || first.AckedIDs[0] != goConnect.ID || first.AckedIDs[4] != oldEvent.ID {
		t.Fatalf("unexpected first ACK accounting: %+v", first)
	}
	var rows []enrollment.DiagnosticLogRecord
	require(g.Order("id ASC").Find(&rows).Error)
	if len(rows) != 5 || rows[0].Message != "legacy QA record remains unchanged" || rows[0].MetadataJSON != `{"old":"private historical fixture"}` {
		t.Fatal("historical row changed or idempotency key was not preserved")
	}
	for i, row := range rows[1:] {
		ev := []event{goConnect, goEnroll, rustEnroll, rustAuth}[i]
		if row.EventID != ev.ID || row.Category != ev.Category || row.Level != ev.Level || row.Message != ev.Category+"."+ev.Level {
			t.Fatalf("uncanonical data stored for row %d", i)
		}
		expectedMeta := "{}"
		if i == 1 {
			expectedMeta = `{"core":"go","gui":"mygo"}`
		}
		if row.MetadataJSON != expectedMeta {
			t.Fatalf("unexpected metadata for row %d", i)
		}
	}
	priorCount, priorStamp := stamp()
	if priorStamp == nil {
		t.Fatal("valid diagnostic did not update last received time")
	}
	badID := goEnroll
	badID.ID = "QA-private-path-invalid-id"
	badCategory := newEvent("qa-private-path", "info", "valid placeholder", nil)
	badLevel := newEvent("auth", "qa-private-text", "valid placeholder", nil)
	nested := newEvent("auth", "info", "valid placeholder", map[string]any{"details": map[string]any{"password": "QA-private-nested"}})
	privateKey := newEvent("auth", "info", "valid placeholder", map[string]any{"Device_Password": "QA-private-test"})
	tooLong := newEvent("auth", "info", strings.Repeat("x", 4097), nil)
	overMeta := newEvent("auth", "info", "valid placeholder", map[string]any{"serverUrl": strings.Repeat("x", 1025)})
	faults := post(body(badID, badCategory, badLevel, nested, privateKey, tooLong, overMeta), credential, false, 200, 0).Data
	if faults.Rejected != 7 || faults.Accepted != 0 || faults.Deduplicated != 0 || len(faults.AckedIDs) != 0 {
		t.Fatalf("invalid events were acknowledged: %+v", faults)
	}
	post(body(goEnroll), "synthetic-invalid-credential", false, 401, 401)
	post([]byte(`{"events":null}`), credential, false, 200, 400)
	post(append(body(goEnroll), []byte(" {}")...), credential, false, 200, 400)
	post(append(body(goEnroll), bytes.Repeat([]byte(" "), 512<<10)...), credential, false, 413, 413)
	post(append(body(goEnroll), bytes.Repeat([]byte(" "), 512<<10)...), credential, true, 413, 413)
	bulk := make([]event, 201)
	for i := range bulk {
		bulk[i] = newEvent("inventory", "info", "inventory snapshot sample reported (completeness=complete)", nil)
	}
	post(body(bulk...), credential, false, 400, 400)
	foundCount, foundStamp := stamp()
	if foundCount != priorCount || foundStamp == nil || !foundStamp.Equal(*priorStamp) {
		t.Fatal("rejected request changed database or successful-report timestamp")
	}
	for _, p := range []struct {
		name     string
		ordinary []event
	}{{"Go", []event{goConnect, goEnroll}}, {"Rust", []event{rustEnroll, rustAuth}}} {
		batch := make([]event, 200)
		for i := range batch {
			batch[i] = p.ordinary[i%len(p.ordinary)]
			batch[i].ID = id()
		}
		payload := body(batch...)
		if len(payload) >= 512<<10 {
			t.Fatalf("synthetic 200-event %s producer batch exceeds budget", p.name)
		}
		result := post(payload, credential, false, 200, 0).Data
		if result.Accepted != 200 || result.Deduplicated != 0 || result.Rejected != 0 || len(result.AckedIDs) != 200 {
			t.Fatalf("full %s fixture not accepted", p.name)
		}
		t.Logf("synthetic 200-event %s producer body: %d bytes of 524288, all acknowledged", p.name, len(payload))
	}
}
