package agentmod

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFetchProviderModelsOpenAI(t *testing.T) {
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		auth = r.Header.Get("Authorization")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{
				{"id": "gpt-b", "display_name": "GPT B"},
				{"id": "gpt-a"},
			},
		})
	}))
	defer srv.Close()

	models, err := fetchProviderModels(context.Background(), OpsAgentConfig{
		API:     "openai-completions",
		BaseURL: srv.URL + "/v1",
		APIKey:  "sk-test",
	})
	if err != nil {
		t.Fatalf("fetchProviderModels: %v", err)
	}
	if auth != "Bearer sk-test" {
		t.Fatalf("authorization header = %q", auth)
	}
	if len(models) != 2 || models[0].ID != "gpt-a" || models[1].ID != "gpt-b" || models[1].Label != "GPT B" {
		t.Fatalf("unexpected models: %+v", models)
	}
}

func TestFetchProviderModelsAnthropic(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") != "key-1" || r.Header.Get("anthropic-version") == "" {
			t.Fatalf("missing anthropic headers: %v", r.Header)
		}
		if r.Header.Get("Authorization") != "" {
			t.Fatalf("anthropic request must not send Authorization")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{{"id": "claude-x", "display_name": "Claude X"}},
		})
	}))
	defer srv.Close()

	models, err := fetchProviderModels(context.Background(), OpsAgentConfig{
		API:     "anthropic-messages",
		BaseURL: srv.URL + "/v1/",
		APIKey:  "key-1",
	})
	if err != nil {
		t.Fatalf("fetchProviderModels: %v", err)
	}
	if len(models) != 1 || models[0].ID != "claude-x" {
		t.Fatalf("unexpected models: %+v", models)
	}
}

func TestFetchProviderModelsHTTPError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "denied", http.StatusUnauthorized)
	}))
	defer srv.Close()
	if _, err := fetchProviderModels(context.Background(), OpsAgentConfig{
		API:     "openai-completions",
		BaseURL: srv.URL,
		APIKey:  "bad",
	}); err == nil {
		t.Fatal("expected error for HTTP 401")
	}
}

func TestEffectiveModel(t *testing.T) {
	cfg := OpsAgentConfig{Model: "global-model"}
	if got := effectiveModel(cfg, nil); got != "global-model" {
		t.Fatalf("nil thread = %q", got)
	}
	if got := effectiveModel(cfg, &OpsAgentThread{}); got != "global-model" {
		t.Fatalf("empty thread model = %q", got)
	}
	if got := effectiveModel(cfg, &OpsAgentThread{Model: " thread-model "}); got != "thread-model" {
		t.Fatalf("thread override = %q", got)
	}
}
