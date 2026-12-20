//go:build linux && (amd64 || arm64)

package offlineupdate

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

type statusQuotaRecorder struct {
	*httptest.ResponseRecorder
	writeCheck func()
}

func (r statusQuotaRecorder) Write(b []byte) (int, error) {
	r.writeCheck()
	return r.ResponseRecorder.Write(b)
}

func TestOfflineStatusSharesQuotaAndReleasesBeforeResponse(t *testing.T) {
	pub, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	seq := uint64(0)
	h, err := NewHTTPHandler(HTTPConfig{Enabled: true, Directory: privateSlot(t),
		TrustedPublicKey: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})),
		BrowserOrigin:    "https://admin.example.test", Deployment: "linux-standalone", CurrentVersion: "1.0.0", LastReleaseSequence: &seq})
	if err != nil {
		t.Fatal(err)
	}
	// An already active verifier holds the sole slot; the status reader returns
	// immediately without waiting or releasing the other operation's lease.
	h.busy <- struct{}{}
	response := httptest.NewRecorder()
	busy, _ := gin.CreateTestContext(response)
	busy.Request = httptest.NewRequest(http.MethodGet, "/test", nil)
	h.Status(busy)
	if !strings.Contains(response.Body.String(), `"code":409`) || len(h.busy) != 1 {
		t.Fatal("did not share the existing verification quota")
	}
	<-h.busy
	result := statusQuotaRecorder{ResponseRecorder: httptest.NewRecorder(), writeCheck: func() {
		if len(h.busy) != 0 {
			t.Fatal("verification lease still held during response write")
		}
	}}
	ready, _ := gin.CreateTestContext(result)
	ready.Request = httptest.NewRequest(http.MethodGet, "/test", nil)
	h.Status(ready)
	if !strings.Contains(result.Body.String(), `"state":"missing"`) {
		t.Fatal("empty private slot did not return missing")
	}
}
