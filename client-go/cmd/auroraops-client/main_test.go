package main

import "testing"

func TestProductionCLIDisallowsDemoFixtureAndAutoConnectFlags(t *testing.T) {
	if _, err := parseServiceFlags([]string{"--nearby-fixture", "/tmp/fake.json"}); err == nil {
		t.Fatal("expected --nearby-fixture to be rejected in production service CLI")
	}
	if _, err := parseGUIFlags([]string{"--auto-connect-url", "https://127.0.0.1:8443"}); err == nil {
		t.Fatal("expected --auto-connect-url to be rejected in production gui CLI")
	}
	if _, err := parseGUIFlags([]string{"--auto-token", "etok_demo"}); err == nil {
		t.Fatal("expected --auto-token to be rejected in production gui CLI")
	}

	// Standard production flags continue to parse cleanly.
	if _, err := parseServiceFlags([]string{"--state-dir", t.TempDir(), "--ipc-addr", "/tmp/test.sock"}); err != nil {
		t.Fatalf("expected standard service flags to parse, got %v", err)
	}
	if _, err := parseGUIFlags([]string{"--ipc-addr", "/tmp/test.sock", "--page", "home", "--mode", "manual"}); err != nil {
		t.Fatalf("expected standard gui flags to parse, got %v", err)
	}
}
