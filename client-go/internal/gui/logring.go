package gui

// Adapted from icepie/rdev@02b1eda (internal/clientui/types.go LogRing).

import (
	"bytes"
	"strings"
	"sync"
	"time"
)

type LogEntry struct {
	Time  time.Time
	Level string
	Text  string
}

type LogRing struct {
	mu       sync.Mutex
	maxLines int
	entries  []LogEntry
	partial  bytes.Buffer
	onAppend func()
}

func NewLogRing(maxLines int, onAppend func()) *LogRing {
	if maxLines <= 0 {
		maxLines = 500
	}
	return &LogRing{
		maxLines: maxLines,
		entries:  make([]LogEntry, 0, min(maxLines, 128)),
		onAppend: onAppend,
	}
}

func (r *LogRing) Append(level, text string) {
	r.mu.Lock()
	r.entries = append(r.entries, LogEntry{
		Time:  time.Now(),
		Level: strings.ToUpper(strings.TrimSpace(level)),
		Text:  strings.TrimSpace(text),
	})
	if len(r.entries) > r.maxLines {
		r.entries = r.entries[len(r.entries)-r.maxLines:]
	}
	cb := r.onAppend
	r.mu.Unlock()
	if cb != nil {
		cb()
	}
}

func (r *LogRing) Write(p []byte) (int, error) {
	r.mu.Lock()
	r.partial.Write(p)
	appended := false
	for {
		line, err := r.partial.ReadString('\n')
		if err != nil {
			r.partial.WriteString(line)
			break
		}
		text := strings.TrimRight(line, "\r\n")
		if text == "" {
			continue
		}
		r.entries = append(r.entries, LogEntry{
			Time:  time.Now(),
			Level: inferLogLevel(text),
			Text:  text,
		})
		if len(r.entries) > r.maxLines {
			r.entries = r.entries[len(r.entries)-r.maxLines:]
		}
		appended = true
	}
	cb := r.onAppend
	r.mu.Unlock()
	if appended && cb != nil {
		cb()
	}
	return len(p), nil
}

func (r *LogRing) Snapshot() []LogEntry {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]LogEntry, len(r.entries))
	copy(out, r.entries)
	return out
}

func inferLogLevel(line string) string {
	lower := strings.ToLower(line)
	switch {
	case strings.Contains(lower, "error") || strings.Contains(lower, "failed") || strings.Contains(lower, "fatal"):
		return "ERROR"
	case strings.Contains(lower, "warn") || strings.Contains(lower, "conflict") || strings.Contains(lower, "offline"):
		return "WARN"
	default:
		return "INFO"
	}
}
