package enrollclient

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"auroraops-client/internal/inventory"
	"auroraops-client/internal/state"
)

type Client struct {
	baseURL      string
	httpClient   *http.Client
	strictStatus bool
}

// New constructs an enrollment HTTP/HTTPS client.
// When https:// is used, TLS certificate verification is strictly enforced (InsecureSkipVerify is never enabled).
func New(serverURL, caCertPath string) (*Client, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(serverURL), "/")
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid server URL: %w", err)
	}
	if (!strings.EqualFold(u.Scheme, "https") && !strings.EqualFold(u.Scheme, "http")) || u.Host == "" {
		return nil, errors.New("server URL must use http:// or https:// with a valid host")
	}

	tlsCfg := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: false, // Hard security invariant: never disable TLS verification
	}
	if strings.TrimSpace(caCertPath) != "" {
		pemData, err := os.ReadFile(strings.TrimSpace(caCertPath))
		if err != nil {
			return nil, fmt.Errorf("read CA certificate %s: %w", caCertPath, err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pemData) {
			return nil, errors.New("failed to parse PEM certificate in CA bundle")
		}
		tlsCfg.RootCAs = pool
	}

	return &Client{
		baseURL: trimmed,
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: tlsCfg,
			},
		},
	}, nil
}

// NewMachineServiceClient uses system trust, requires https://, and refuses redirects,
// so an administrator-approved enrollment origin cannot forward a privileged request.
func NewMachineServiceClient(serverURL string) (*Client, error) {
	u, err := url.Parse(strings.TrimSpace(serverURL))
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.Host == "" {
		return nil, errors.New("machine service server URL must use https:// with a valid host")
	}
	c, err := New(serverURL, "")
	if err != nil {
		return nil, err
	}
	c.strictStatus = true
	c.httpClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return c, nil
}

type apiEnvelope struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

type ServerInfo struct {
	ProtocolVersion        string   `json:"protocolVersion"`
	ServerName             string   `json:"serverName"`
	EnrollmentRequired     bool     `json:"enrollmentRequired"`
	AccessPasswordRequired bool     `json:"accessPasswordRequired"`
	UDPDiscoverySupported  bool     `json:"udpDiscoverySupported"`
	ChannelEndpoints       []string `json:"channelEndpoints,omitempty"`
}

type FieldDefinition struct {
	ID              uint64 `json:"id"`
	FieldKey        string `json:"fieldKey"`
	Label           string `json:"label"`
	Description     string `json:"description"`
	FieldType       string `json:"fieldType"`
	Required        bool   `json:"required"`
	Enabled         bool   `json:"enabled"`
	Sort            int    `json:"sort"`
	TemplateVersion int    `json:"templateVersion"`
	ConfigJSON      string `json:"configJson"`
}

type EnrollmentLocation struct {
	ID    uint64 `json:"id"`
	Label string `json:"label"`
}

type SchemaResponse struct {
	Locations []EnrollmentLocation `json:"locations"`

	ProtocolVersion string            `json:"protocolVersion"`
	ServerName      string            `json:"serverName"`
	TemplateVersion int               `json:"templateVersion"`
	LocationHint    string            `json:"locationHint"`
	Fields          []FieldDefinition `json:"fields"`
}

type RegisterRequest struct {
	LocationID      uint64         `json:"locationId,omitempty"`
	EnrollmentToken string         `json:"enrollmentToken"`
	DeviceUUID      string         `json:"deviceUuid"`
	DeviceName      string         `json:"deviceName"`
	Location        string         `json:"location"`
	Hostname        string         `json:"hostname"`
	IP              string         `json:"ip"`
	MacAddress      string         `json:"macAddress"`
	OsName          string         `json:"osName"`
	Architecture    string         `json:"architecture"`
	KernelVersion   string         `json:"kernelVersion"`
	ClientVersion   string         `json:"clientVersion"`
	ClientCore      string         `json:"clientCore"`
	ClientGUI       string         `json:"clientGui"`
	ProfileValues   map[string]any `json:"profileValues"`
}

type RegisterResponse struct {
	LocationID       uint64         `json:"locationId,omitempty"`
	Location         *string        `json:"location,omitempty"`
	DeviceID         uint64         `json:"deviceId"`
	DeviceUUID       string         `json:"deviceUuid"`
	BindingState     string         `json:"bindingState"`
	Online           bool           `json:"online"`
	ProfileVersion   int            `json:"profileVersion"`
	ProfileValues    map[string]any `json:"profileValues"`
	DeviceCredential string         `json:"deviceCredential"`
	EnrolledAt       string         `json:"enrolledAt"`
}

type ClientLocationNode struct {
	ID   uint64 `json:"id"`
	PID  uint64 `json:"pid"`
	Name string `json:"name"`
	Path string `json:"path"`
}

type ProfileResponse struct {
	DeviceID       uint64               `json:"deviceId"`
	DeviceUUID     string               `json:"deviceUuid"`
	DeviceName     string               `json:"deviceName"`
	LocationID     uint64               `json:"locationId"`
	Location       string               `json:"location"`
	LocationTree   []ClientLocationNode `json:"locationTree,omitempty"`
	BindingState   string               `json:"bindingState"`
	Online         bool                 `json:"online"`
	ProfileVersion int                  `json:"profileVersion"`
	ProfileValues  map[string]any       `json:"profileValues"`
	Fields         []FieldDefinition    `json:"fields"`
}

type UpdateProfileRequest struct {
	DeviceName      string         `json:"deviceName"`
	LocationID      *uint64        `json:"locationId,omitempty"`
	Location        string         `json:"location"`
	ExpectedVersion int            `json:"expectedVersion"`
	ProfileValues   map[string]any `json:"profileValues"`
}

type StageImageResponse struct {
	FileID      string `json:"fileId"`
	ContentType string `json:"contentType"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	SizeBytes   int64  `json:"sizeBytes"`
}

type DiagnosticIngestResponse struct {
	AckedIDs     []string `json:"ackedIds"`
	Accepted     int      `json:"accepted"`
	Deduplicated int      `json:"deduplicated"`
	Rejected     int      `json:"rejected"`
}

func (c *Client) ProbeServer(ctx context.Context) (*ServerInfo, error) {
	var out ServerInfo
	if err := c.doJSON(ctx, http.MethodGet, "/api/v1/client/server-info", nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) FetchSchema(ctx context.Context, enrollmentToken string) (*SchemaResponse, error) {
	var out SchemaResponse
	body := map[string]string{"enrollmentToken": strings.TrimSpace(enrollmentToken)}
	if err := c.doJSON(ctx, http.MethodPost, "/api/v1/client/enrollment/schema", body, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) StageImage(ctx context.Context, enrollmentToken, deviceUUID, deviceCredential, fieldKey, filePath string) (*StageImageResponse, error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("fieldKey", fieldKey); err != nil {
		return nil, err
	}
	part, err := mw.CreateFormFile("file", filepath.Base(filePath))
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(data); err != nil {
		return nil, err
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/api/v1/client/enrollment/images", &buf)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if strings.TrimSpace(enrollmentToken) != "" {
		req.Header.Set("X-Enrollment-Token", strings.TrimSpace(enrollmentToken))
	} else {
		req.Header.Set("X-Device-UUID", deviceUUID)
		req.Header.Set("X-Device-Credential", deviceCredential)
	}
	var out StageImageResponse
	if err := c.execRequest(req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Register(ctx context.Context, req RegisterRequest) (*RegisterResponse, error) {
	var out RegisterResponse
	if err := c.doJSON(ctx, http.MethodPost, "/api/v1/client/enrollment/register", req, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) GetProfile(ctx context.Context, deviceUUID, deviceCredential string) (*ProfileResponse, error) {
	var out ProfileResponse
	headers := map[string]string{
		"X-Device-UUID":       deviceUUID,
		"X-Device-Credential": deviceCredential,
	}
	if err := c.doJSON(ctx, http.MethodGet, "/api/v1/client/profile", nil, headers, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) UpdateProfile(ctx context.Context, deviceUUID, deviceCredential string, req UpdateProfileRequest) (*ProfileResponse, error) {
	var out ProfileResponse
	headers := map[string]string{
		"X-Device-UUID":       deviceUUID,
		"X-Device-Credential": deviceCredential,
	}
	if err := c.doJSON(ctx, http.MethodPut, "/api/v1/client/profile", req, headers, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Unregister(ctx context.Context, deviceUUID, deviceCredential string) error {
	headers := map[string]string{
		"X-Device-UUID":       deviceUUID,
		"X-Device-Credential": deviceCredential,
	}
	var out map[string]any
	return c.doJSON(ctx, http.MethodPost, "/api/v1/client/unregister", map[string]any{}, headers, &out)
}

type InventoryIngestResponse struct {
	SnapshotID    string `json:"snapshotId"`
	Deduplicated  bool   `json:"deduplicated"`
	IsBaseline    bool   `json:"isBaseline"`
	HasChanges    bool   `json:"hasChanges"`
	ChangeSummary string `json:"changeSummary"`
	AddedCount    int    `json:"addedCount"`
	RemovedCount  int    `json:"removedCount"`
	ModifiedCount int    `json:"modifiedCount"`
}

func (c *Client) UploadInventory(ctx context.Context, deviceUUID, deviceCredential string, snap inventory.Snapshot) (*InventoryIngestResponse, error) {
	var out InventoryIngestResponse
	headers := map[string]string{
		"X-Device-UUID":       deviceUUID,
		"X-Device-Credential": deviceCredential,
		"Idempotency-Key":     snap.SnapshotID,
	}
	if err := c.doJSON(ctx, http.MethodPost, "/api/v1/client/inventory/snapshots", snap, headers, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) UploadDiagnostics(ctx context.Context, deviceUUID, deviceCredential string, events []state.DiagnosticEvent) (*DiagnosticIngestResponse, error) {
	var reply struct {
		AckedIDs     *[]string `json:"ackedIds"`
		Accepted     *int      `json:"accepted"`
		Deduplicated *int      `json:"deduplicated"`
		Rejected     *int      `json:"rejected"`
	}
	headers := map[string]string{
		"X-Device-UUID":       deviceUUID,
		"X-Device-Credential": deviceCredential,
	}
	body := map[string]any{"events": events}
	strict := *c
	// Credentials are custom headers; never forward them on a redirect.
	endpoint := *c.httpClient
	endpoint.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	strict.httpClient = &endpoint
	strict.strictStatus = true
	if err := strict.doJSON(ctx, http.MethodPost, "/api/v1/client/diagnostics/logs", body, headers, &reply); err != nil {
		return nil, err
	}
	if reply.AckedIDs == nil || reply.Accepted == nil || reply.Deduplicated == nil || reply.Rejected == nil {
		return nil, fmt.Errorf("diagnostic acknowledgment is incomplete")
	}
	return &DiagnosticIngestResponse{AckedIDs: *reply.AckedIDs, Accepted: *reply.Accepted, Deduplicated: *reply.Deduplicated, Rejected: *reply.Rejected}, nil
}

func (c *Client) doJSON(ctx context.Context, method, path string, body any, headers map[string]string, out any) error {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	return c.execRequest(req, out)
}

func (c *Client) execRequest(req *http.Request, out any) error {
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if c.strictStatus && (resp.StatusCode < 200 || resp.StatusCode >= 300) {
		return fmt.Errorf("machine enrollment server returned HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return err
	}
	var env apiEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("http %d: invalid server response: %w", resp.StatusCode, err)
	}
	if resp.StatusCode >= 400 || env.Code != 0 {
		msg := env.Message
		if msg == "" {
			msg = http.StatusText(resp.StatusCode)
		}
		return fmt.Errorf("server rejected request (http=%d code=%d): %s", resp.StatusCode, env.Code, msg)
	}
	if out != nil && len(env.Data) > 0 {
		if err := json.Unmarshal(env.Data, out); err != nil {
			return fmt.Errorf("decode response payload: %w", err)
		}
	}
	return nil
}

type ChatAttachmentResponse struct {
	ID        uint64 `json:"id"`
	FileName  string `json:"fileName"`
	MimeType  string `json:"mimeType"`
	SizeBytes int64  `json:"sizeBytes"`
	IsImage   bool   `json:"isImage"`
	ClientURL string `json:"clientUrl,omitempty"`
}

func (c *Client) UploadChatBytes(ctx context.Context, deviceUUID, deviceCredential, fileName string, data []byte) (*ChatAttachmentResponse, error) {
	if strings.TrimSpace(fileName) == "" {
		fileName = "attachment.bin"
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("file", filepath.Base(fileName))
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(data); err != nil {
		return nil, err
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/api/v1/client/chat/upload", &buf)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-Device-UUID", deviceUUID)
	req.Header.Set("X-Device-Credential", deviceCredential)
	var out ChatAttachmentResponse
	if err := c.execRequest(req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) DownloadChatAttachment(ctx context.Context, deviceUUID, deviceCredential string, attachmentID uint64, destPath string) (int64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("%s/api/v1/client/chat/attachment/%d", c.baseURL, attachmentID), nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("X-Device-UUID", deviceUUID)
	req.Header.Set("X-Device-Credential", deviceCredential)
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return 0, fmt.Errorf("download failed: HTTP %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
		return 0, err
	}
	f, err := os.Create(destPath)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	n, err := io.Copy(f, io.LimitReader(resp.Body, 25<<20))
	return n, err
}

func (c *Client) DownloadReleaseToFile(ctx context.Context, pathOrURL, destPath string) ([]byte, error) {
	targetURL := strings.TrimSpace(pathOrURL)
	if !strings.HasPrefix(targetURL, "http://") && !strings.HasPrefix(targetURL, "https://") {
		targetURL = strings.TrimRight(c.baseURL, "/") + "/" + strings.TrimLeft(targetURL, "/")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("download failed: HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 256<<20))
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(destPath, data, 0o755); err != nil {
		return nil, err
	}
	return data, nil
}
