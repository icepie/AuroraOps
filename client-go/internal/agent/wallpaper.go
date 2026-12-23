package agent

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"auroraops-client/internal/agentproto"
)

type setWallpaperPayload struct {
	URL string `json:"url"`
	Fit string `json:"fit"`
	Ext string `json:"ext"`
}

func rewriteURLWithServerBase(rawURL, serverBase string) string {
	rawURL = strings.TrimSpace(rawURL)
	serverBase = strings.TrimSpace(serverBase)
	if rawURL == "" || serverBase == "" {
		return ""
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	base, err := url.Parse(serverBase)
	if err != nil || base.Scheme == "" || base.Host == "" {
		return ""
	}
	if strings.EqualFold(u.Scheme, base.Scheme) && strings.EqualFold(u.Host, base.Host) {
		return ""
	}
	u.Scheme = base.Scheme
	u.Host = base.Host
	return u.String()
}

func downloadWallpaperBytes(ctx context.Context, rawURL, serverBase string) ([]byte, error) {
	candidates := []string{}
	// Prefer the agent's own proven-reachable serverBase first if hosts differ (handles NAT / cross-subnet).
	if rewritten := rewriteURLWithServerBase(rawURL, serverBase); rewritten != "" {
		candidates = append(candidates, rewritten)
	}
	if strings.TrimSpace(rawURL) != "" {
		candidates = append(candidates, strings.TrimSpace(rawURL))
	}
	if len(candidates) == 0 {
		return nil, fmt.Errorf("壁纸下载地址为空")
	}

	client := &http.Client{
		Timeout: 12 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec
		},
	}

	var lastErr error
	for _, target := range candidates {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
		if err != nil {
			lastErr = err
			continue
		}
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20+1))
		_ = resp.Body.Close()
		if readErr != nil {
			lastErr = readErr
			continue
		}
		if resp.StatusCode != http.StatusOK {
			lastErr = fmt.Errorf("HTTP %d", resp.StatusCode)
			continue
		}
		if len(data) == 0 || len(data) > 32<<20 {
			lastErr = fmt.Errorf("壁纸文件为空或超过 32 MiB")
			continue
		}
		return data, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("下载壁纸失败")
	}
	return nil, lastErr
}

func (c *Channel) handleSetWallpaper(ctx context.Context, send func(agentproto.Frame) error, req agentproto.Frame) {
	var p setWallpaperPayload
	if err := json.Unmarshal(req.Payload, &p); err != nil {
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameSetWallpaperRes,
			RequestID: req.RequestID,
			Error:     "壁纸参数无效: " + err.Error(),
		})
		return
	}
	if p.Fit == "" {
		p.Fit = "fill"
	}
	if p.Ext == "" {
		p.Ext = ".png"
	}
	serverURL := ""
	if c.cfg.Store != nil {
		serverURL = c.cfg.Store.Snapshot().ServerURL
	}
	data, err := downloadWallpaperBytes(ctx, p.URL, serverURL)
	if err != nil {
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameSetWallpaperRes,
			RequestID: req.RequestID,
			Error:     "下载壁纸失败: " + err.Error(),
		})
		return
	}
	msg, err := applyNativeWallpaper(data, p.Ext, p.Fit)
	if err != nil {
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameSetWallpaperRes,
			RequestID: req.RequestID,
			Error:     err.Error(),
		})
		return
	}
	out, _ := json.Marshal(map[string]any{"ok": true, "message": msg})
	_ = send(agentproto.Frame{
		Type:      agentproto.FrameSetWallpaperRes,
		RequestID: req.RequestID,
		Payload:   out,
	})
}
