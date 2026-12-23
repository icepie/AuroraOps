package service

import (
	"encoding/json"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var secretRedactionPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)(bearer\s+)[A-Za-z0-9\-._~+/]+=*`),
	regexp.MustCompile(`(?i)("?(?:token|password|secret|authorization|device_?password|enroll_?token|api_?key)"?\s*[:=]\s*"?)([^"\s,&;]+)`),
	regexp.MustCompile(`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`),
}

// SanitizeDiagnosticText strips bearer tokens, JWTs, passwords, and API keys
// from log lines or diagnostic output before exporting a support bundle.
func SanitizeDiagnosticText(input string) string {
	out := input
	out = secretRedactionPatterns[0].ReplaceAllString(out, "${1}[REDACTED]")
	out = secretRedactionPatterns[1].ReplaceAllString(out, "${1}[REDACTED]")
	out = secretRedactionPatterns[2].ReplaceAllString(out, "[REDACTED_JWT]")
	return out
}

// DiagnosticBundle is a self-contained, redacted diagnostic snapshot suitable
// for offline / air-gapped troubleshooting.
type DiagnosticBundle struct {
	GeneratedAt string            `json:"generatedAt"`
	Version     string            `json:"version"`
	OS          string            `json:"os"`
	Arch        string            `json:"arch"`
	Metadata    map[string]string `json:"metadata,omitempty"`
	LogLines    []string          `json:"logLines,omitempty"`
}

// BuildSanitizedDiagnosticBundle builds and redacts a JSON diagnostic bundle.
func BuildSanitizedDiagnosticBundle(
	version string,
	metadata map[string]string,
	logLines []string,
) ([]byte, error) {
	cleanMeta := make(map[string]string, len(metadata))
	for k, v := range metadata {
		lk := strings.ToLower(k)
		if strings.Contains(lk, "token") || strings.Contains(lk, "password") || strings.Contains(lk, "secret") {
			cleanMeta[k] = "[REDACTED]"
		} else {
			cleanMeta[k] = SanitizeDiagnosticText(v)
		}
	}
	cleanLogs := make([]string, 0, len(logLines))
	for _, line := range logLines {
		cleanLogs = append(cleanLogs, SanitizeDiagnosticText(line))
	}
	bundle := DiagnosticBundle{
		GeneratedAt: time.Now().UTC().Format(time.RFC3339),
		Version:     version,
		OS:          runtime.GOOS,
		Arch:        runtime.GOARCH,
		Metadata:    cleanMeta,
		LogLines:    cleanLogs,
	}
	return json.MarshalIndent(bundle, "", "  ")
}
