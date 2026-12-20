package enrollclient

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestMachineServiceClientDoesNotFollowOrAcceptRedirect(t *testing.T) {
	var redirected atomic.Bool
	target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirected.Store(true)
		_, _ = w.Write([]byte(`{"code":0,"data":{"serverName":"wrong endpoint"}}`))
	}))
	defer target.Close()

	approved := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Location", target.URL)
		w.WriteHeader(http.StatusTemporaryRedirect)
		_, _ = w.Write([]byte(`{"code":0,"data":{"serverName":"not success"}}`))
	}))
	defer approved.Close()
	c, err := NewMachineServiceClient(approved.URL)
	if err != nil {
		t.Fatal(err)
	}
	// Inject the localhost test certificate trust without weakening the
	// production constructor's default TLS checks.
	c.httpClient.Transport = approved.Client().Transport
	if _, err := c.ProbeServer(context.Background()); err == nil {
		t.Fatal("a redirect must not be treated as a successful response")
	}
	if redirected.Load() {
		t.Fatal("a request left the selected origin")
	}
}
