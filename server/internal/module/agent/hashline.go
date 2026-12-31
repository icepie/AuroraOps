package agentmod

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
)

// lineEdit describes one Hashline anchored range replacement (1-based inclusive).
type lineEdit struct {
	StartLine   int    `json:"start_line"`
	StartHash   string `json:"start_hash"`
	EndLine     int    `json:"end_line"`
	EndHash     string `json:"end_hash"`
	Replacement string `json:"replacement"`
}

// lineHash returns a deterministic 4-hex-char content anchor for one line,
// ignoring trailing CR so CRLF/LF files hash consistently.
func lineHash(line string) string {
	clean := strings.TrimSuffix(line, "\r")
	sum := sha256.Sum256([]byte(clean))
	return hex.EncodeToString(sum[:2])
}

// formatWithLineHashes renders a file with 1-based line numbers and 4-char
// hashes (`42:a7f2 | content`) for Hashline-anchored edit_file operations.
func formatWithLineHashes(content string) string {
	if content == "" {
		return ""
	}
	lines := strings.Split(content, "\n")
	var sb strings.Builder
	for i, line := range lines {
		fmt.Fprintf(&sb, "%d:%s | %s", i+1, lineHash(line), line)
		if i+1 < len(lines) {
			sb.WriteByte('\n')
		}
	}
	return sb.String()
}

// applyLineEdits validates all Hashline anchors against orig and applies
// non-overlapping edits bottom-up, returning the updated text and unified diff.
func applyLineEdits(path, orig string, edits []lineEdit) (string, string, error) {
	if len(edits) == 0 {
		return "", "", fmt.Errorf("line_edits 不能为空")
	}
	lines := strings.Split(orig, "\n")
	total := len(lines)

	normalized := make([]lineEdit, len(edits))
	for i, e := range edits {
		if e.EndLine == 0 {
			e.EndLine = e.StartLine
		}
		if e.EndHash == "" && e.EndLine == e.StartLine {
			e.EndHash = e.StartHash
		}
		if e.StartLine < 1 || e.EndLine < e.StartLine || e.EndLine > total {
			return "", "", fmt.Errorf("行范围 [%d, %d] 超出文件总行数 %d", e.StartLine, e.EndLine, total)
		}
		wantStart := strings.ToLower(strings.TrimSpace(e.StartHash))
		gotStart := lineHash(lines[e.StartLine-1])
		if wantStart == "" || wantStart != gotStart {
			return "", "", fmt.Errorf("第 %d 行哈希不匹配（期望 %q，实际 %s），文件可能已变更，请重新调用 read_file(with_line_hashes=true)", e.StartLine, wantStart, gotStart)
		}
		wantEnd := strings.ToLower(strings.TrimSpace(e.EndHash))
		gotEnd := lineHash(lines[e.EndLine-1])
		if wantEnd == "" || wantEnd != gotEnd {
			return "", "", fmt.Errorf("第 %d 行哈希不匹配（期望 %q，实际 %s），文件可能已变更，请重新调用 read_file(with_line_hashes=true)", e.EndLine, wantEnd, gotEnd)
		}
		normalized[i] = e
	}

	sort.Slice(normalized, func(i, j int) bool {
		return normalized[i].StartLine < normalized[j].StartLine
	})
	for i := 1; i < len(normalized); i++ {
		if normalized[i].StartLine <= normalized[i-1].EndLine {
			return "", "", fmt.Errorf("line_edits 存在重叠行范围 [%d,%d] 与 [%d,%d]",
				normalized[i-1].StartLine, normalized[i-1].EndLine,
				normalized[i].StartLine, normalized[i].EndLine)
		}
	}

	var diffBuf strings.Builder
	fmt.Fprintf(&diffBuf, "--- a/%s\n+++ b/%s\n", path, path)

	// Apply edits bottom-up so earlier line indices remain stable.
	for i := len(normalized) - 1; i >= 0; i-- {
		e := normalized[i]
		oldSlice := lines[e.StartLine-1 : e.EndLine]
		var repSlice []string
		if e.Replacement != "" {
			repSlice = strings.Split(e.Replacement, "\n")
		}
		fmt.Fprintf(&diffBuf, "@@ -%d,%d +%d,%d @@\n", e.StartLine, len(oldSlice), e.StartLine, len(repSlice))
		for _, l := range oldSlice {
			diffBuf.WriteString("-" + l + "\n")
		}
		for _, l := range repSlice {
			diffBuf.WriteString("+" + l + "\n")
		}
		next := make([]string, 0, len(lines)-len(oldSlice)+len(repSlice))
		next = append(next, lines[:e.StartLine-1]...)
		next = append(next, repSlice...)
		next = append(next, lines[e.EndLine:]...)
		lines = next
	}
	return strings.Join(lines, "\n"), diffBuf.String(), nil
}
