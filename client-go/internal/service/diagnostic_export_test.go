package service

import (
	"strings"
	"testing"
)

func TestSanitizeDiagnosticBundleRedactsSecrets(t *testing.T) {
	raw, err := BuildSanitizedDiagnosticBundle(
		"0.2.4",
		map[string]string{
			"serverUrl":      "https://ops.internal:8000",
			"devicePassword": "super-secret-password",
			"enrollToken":    "etok_123456",
		},
		[]string{
			"Authorization: Bearer abc.def.ghi",
			"received jwt eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOjF9.signature123456",
			`{"password":"my-secret","status":"ok"}`,
		},
	)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, leaked := range []string{"super-secret-password", "etok_123456", "abc.def.ghi", "signature123456", "my-secret"} {
		if strings.Contains(text, leaked) {
			t.Fatalf("diagnostic bundle leaked secret %q:\n%s", leaked, text)
		}
	}
	if !strings.Contains(text, "https://ops.internal:8000") {
		t.Fatalf("expected non-secret serverUrl to remain intact")
	}
}
