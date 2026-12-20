package enrollclient

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"auroraops-client/internal/state"
)

type syntheticDiagnosticTransport func(*http.Request) (*http.Response, error)

func (f syntheticDiagnosticTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestDiagnosticResponseSchemaAndNoRedirect(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
		ok         bool
	}{
		{"deduplicated success", `{"code":0,"data":{"ackedIds":["evt_fixture"],"accepted":0,"deduplicated":1,"rejected":0}}`, 200, true},
		{"missing array", `{"code":0,"data":{"accepted":1,"deduplicated":0,"rejected":0}}`, 200, false},
		{"null array", `{"code":0,"data":{"ackedIds":null,"accepted":0,"deduplicated":0,"rejected":1}}`, 200, false},
		{"missing count", `{"code":0,"data":{"ackedIds":["evt_fixture"],"accepted":1,"rejected":0}}`, 200, false},
		{"redirect", `{"code":0,"data":{"ackedIds":["evt_fixture"],"accepted":1,"deduplicated":0,"rejected":0}}`, 307, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			n := 0
			transport := syntheticDiagnosticTransport(func(req *http.Request) (*http.Response, error) {
				n++
				if n != 1 || req.URL.Host != "approved.example.test" || req.Header.Get("X-Device-Credential") != "synthetic" {
					t.Fatal("diagnostic credential sent outside original endpoint")
				}
				return &http.Response{StatusCode: tc.status, Header: http.Header{"Location": []string{"https://unapproved.example.test/"}}, Body: io.NopCloser(strings.NewReader(tc.body)), Request: req}, nil
			})
			cli := &Client{baseURL: "https://approved.example.test", httpClient: &http.Client{Transport: transport}}
			reply, err := cli.UploadDiagnostics(context.Background(), "fixture", "synthetic", []state.DiagnosticEvent{{EventID: "evt_fixture"}})
			if (err == nil) != tc.ok || n != 1 || tc.ok && reply.Deduplicated != 1 {
				t.Fatalf("unexpected result, requests=%d error=%v", n, err)
			}
		})
	}
}
