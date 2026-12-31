package agentmod

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"unicode/utf8"

	"auroraops/internal/pkg/agent"
)

const (
	defaultArtifactMaxCount = 32
	defaultArtifactMaxBytes = 16 * 1024 * 1024 // 16 MiB per run
	defaultArtifactReadRows = 120
	maxArtifactReadRows     = 400
)

type storedArtifact struct {
	ID         string
	Label      string
	Content    string
	TotalLines int
	TotalBytes int
}

// RunArtifactStore holds oversized tool outputs produced during one Agent run
// so the model receives a head/tail budgeted preview while still being able to
// inspect arbitrary line ranges or filter by keyword via read_artifact.
type RunArtifactStore struct {
	mu         sync.Mutex
	maxCount   int
	maxBytes   int
	totalBytes int
	seq        int
	order      []string
	items      map[string]storedArtifact
}

func newRunArtifactStore() *RunArtifactStore {
	return &RunArtifactStore{
		maxCount: defaultArtifactMaxCount,
		maxBytes: defaultArtifactMaxBytes,
		items:    make(map[string]storedArtifact),
	}
}

func (s *RunArtifactStore) Put(label, content string) storedArtifact {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	id := fmt.Sprintf("art_%02d", s.seq)
	lines := strings.Count(content, "\n") + 1
	if content == "" {
		lines = 0
	}
	art := storedArtifact{
		ID:         id,
		Label:      label,
		Content:    content,
		TotalLines: lines,
		TotalBytes: len(content),
	}
	s.items[id] = art
	s.order = append(s.order, id)
	s.totalBytes += art.TotalBytes

	for len(s.order) > s.maxCount || (len(s.order) > 1 && s.totalBytes > s.maxBytes) {
		evictID := s.order[0]
		s.order = s.order[1:]
		if old, ok := s.items[evictID]; ok {
			s.totalBytes -= old.TotalBytes
			delete(s.items, evictID)
		}
	}
	return art
}

func (s *RunArtifactStore) Get(id string) (storedArtifact, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	art, ok := s.items[strings.TrimSpace(id)]
	return art, ok
}

// BudgetText enforces a byte budget on a tool output. Outputs within maxBytes
// are returned verbatim; larger outputs are stored as a run artifact and
// replaced with a rune-safe head+tail preview plus a read_artifact hint.
func (s *RunArtifactStore) BudgetText(label, content string, maxBytes int) string {
	if maxBytes <= 0 || len(content) <= maxBytes {
		return content
	}
	art := s.Put(label, content)
	headLimit := maxBytes * 4 / 10
	tailLimit := maxBytes * 45 / 100
	if headLimit < 256 {
		headLimit = maxBytes / 2
	}
	if tailLimit < 256 {
		tailLimit = maxBytes - headLimit
	}
	head := utf8Prefix(content, headLimit)
	tail := utf8Suffix(content, tailLimit)
	omitted := len(content) - len(head) - len(tail)
	if omitted < 0 {
		omitted = 0
	}
	return fmt.Sprintf(
		"%s\n\n... [输出已截断，省略 %d 字节；完整内容 %d 字节 / %d 行已暂存为 %s，可调用 read_artifact(id=%q, offset_line=..., limit=..., keyword=...) 分段查询] ...\n\n%s",
		head, omitted, art.TotalBytes, art.TotalLines, art.ID, art.ID, tail,
	)
}

func utf8Prefix(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	end := maxBytes
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end]
}

func utf8Suffix(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	start := len(s) - maxBytes
	for start < len(s) && !utf8.RuneStart(s[start]) {
		start++
	}
	return s[start:]
}

// --- read_artifact tool ---

type readArtifactTool struct{ deps *toolDeps }

func (t *readArtifactTool) Name() string   { return "read_artifact" }
func (t *readArtifactTool) ReadOnly() bool { return true }
func (t *readArtifactTool) Description() string {
	return "按行范围或关键词分段读取当前会话中因超长被截断并暂存的工具输出（artifact ID 如 art_01）。"
}
func (t *readArtifactTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["id"],"properties":{"id":{"type":"string","description":"暂存输出 ID，例如 art_01"},"offset_line":{"type":"integer","description":"起始行号（从 1 开始，默认 1）"},"limit":{"type":"integer","description":"最多返回行数（默认 120，上限 400）"},"keyword":{"type":"string","description":"可选关键词过滤（不区分大小写）"}},"additionalProperties":false}`)
}
func (t *readArtifactTool) Summary(args json.RawMessage) string {
	var in struct {
		ID      string `json:"id"`
		Keyword string `json:"keyword"`
	}
	_ = json.Unmarshal(args, &in)
	if strings.TrimSpace(in.Keyword) != "" {
		return fmt.Sprintf("检索暂存输出 %s（%s）", strings.TrimSpace(in.ID), strings.TrimSpace(in.Keyword))
	}
	return "读取暂存输出 " + strings.TrimSpace(in.ID)
}
func (t *readArtifactTool) Execute(_ context.Context, args json.RawMessage) (string, error) {
	if t.deps == nil || t.deps.artifacts == nil {
		return "", fmt.Errorf("当前会话暂无暂存输出")
	}
	var in struct {
		ID         string `json:"id"`
		OffsetLine int    `json:"offset_line"`
		Limit      int    `json:"limit"`
		Keyword    string `json:"keyword"`
	}
	if err := json.Unmarshal(args, &in); err != nil {
		return "", err
	}
	art, ok := t.deps.artifacts.Get(in.ID)
	if !ok {
		return "", fmt.Errorf("未找到暂存输出 %q（可能已过期或不存在）", in.ID)
	}
	offset := in.OffsetLine
	if offset <= 0 {
		offset = 1
	}
	limit := in.Limit
	if limit <= 0 {
		limit = defaultArtifactReadRows
	}
	if limit > maxArtifactReadRows {
		limit = maxArtifactReadRows
	}
	lines := strings.Split(art.Content, "\n")
	kw := strings.ToLower(strings.TrimSpace(in.Keyword))

	var sb strings.Builder
	fmt.Fprintf(&sb, "artifact %s (%s) — 共 %d 行 / %d 字节\n", art.ID, art.Label, len(lines), art.TotalBytes)
	emitted := 0
	matched := 0
	for idx := offset - 1; idx < len(lines); idx++ {
		line := lines[idx]
		if kw != "" {
			if !strings.Contains(strings.ToLower(line), kw) {
				continue
			}
			matched++
		}
		if emitted >= limit {
			break
		}
		fmt.Fprintf(&sb, "%d: %s\n", idx+1, line)
		emitted++
	}
	if emitted == 0 {
		sb.WriteString("（当前范围/关键词无匹配内容）\n")
	} else if kw != "" {
		fmt.Fprintf(&sb, "（已返回 %d 条匹配行）", emitted)
	} else if offset-1+emitted < len(lines) {
		fmt.Fprintf(&sb, "（后续还有 %d 行，可继续传入 offset_line=%d）", len(lines)-(offset-1+emitted), offset+emitted)
	}
	return truncateToolText(sb.String(), 12000), nil
}

var (
	_ agent.Tool                = (*readArtifactTool)(nil)
	_ agent.ConcurrencySafeTool = (*readArtifactTool)(nil)
	_ agent.Summarizer          = (*readArtifactTool)(nil)
)
