package agentmod

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// AgentModelInfo is one entry of the provider's model catalog.
type AgentModelInfo struct {
	ID    string `json:"id"`
	Label string `json:"label,omitempty"`
}

// effectiveModel resolves the model used for a thread: a thread-level choice
// overrides the global default; an empty thread model falls back to config.
func effectiveModel(cfg OpsAgentConfig, thread *OpsAgentThread) string {
	if thread != nil {
		if model := strings.TrimSpace(thread.Model); model != "" {
			return model
		}
	}
	return strings.TrimSpace(cfg.Model)
}

// ListModels queries the configured provider's model catalog.
// GET /admin/opsAgent/models
func (h *Handler) ListModels(c *gin.Context) {
	cfg := h.loadConfig(c.Request.Context())
	if strings.TrimSpace(cfg.BaseURL) == "" || strings.TrimSpace(cfg.APIKey) == "" {
		response.Fail(c, response.CodeBadRequest, "请先在系统设置中配置 Base URL 与 API Key")
		return
	}
	models, err := fetchProviderModels(c.Request.Context(), cfg)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "获取模型列表失败: "+err.Error())
		return
	}
	response.OK(c, gin.H{"models": models})
}

func fetchProviderModels(ctx context.Context, cfg OpsAgentConfig) ([]AgentModelInfo, error) {
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if base == "" {
		return nil, fmt.Errorf("Base URL 为空")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/models", nil)
	if err != nil {
		return nil, err
	}
	if cfg.API == "anthropic-messages" {
		req.Header.Set("x-api-key", cfg.APIKey)
		req.Header.Set("anthropic-version", "2023-06-01")
	} else {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}
	req.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		snippet := strings.TrimSpace(string(body))
		if len(snippet) > 200 {
			snippet = snippet[:200]
		}
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, snippet)
	}
	var parsed struct {
		Data []struct {
			ID          string `json:"id"`
			DisplayName string `json:"display_name"`
		} `json:"data"`
		Models []struct {
			Name        string `json:"name"`
			DisplayName string `json:"display_name"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("响应解析失败")
	}
	seen := map[string]bool{}
	out := make([]AgentModelInfo, 0, len(parsed.Data)+len(parsed.Models))
	add := func(id, label string) {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		label = strings.TrimSpace(label)
		if label == "" || label == id {
			label = ""
		}
		out = append(out, AgentModelInfo{ID: id, Label: label})
	}
	for _, m := range parsed.Data {
		add(m.ID, m.DisplayName)
	}
	for _, m := range parsed.Models {
		add(m.Name, m.DisplayName)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}
