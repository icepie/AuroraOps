package agentmod

import "testing"

func TestFormatSearchResultNoMatches(t *testing.T) {
	out, err := formatSearchResult(&shellResult{ExitCode: 1})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if out != "未找到匹配项" {
		t.Fatalf("got %q, want no-match message", out)
	}
}

func TestFormatSearchResultFailure(t *testing.T) {
	if _, err := formatSearchResult(&shellResult{ExitCode: 2, Stderr: "grep: bad pattern"}); err == nil {
		t.Fatal("expected error for non-zero search exit")
	}
}

func TestShellQuote(t *testing.T) {
	if got, want := shellQuote("it's ok"), `'it'\''s ok'`; got != want {
		t.Fatalf("shellQuote = %q, want %q", got, want)
	}
}
