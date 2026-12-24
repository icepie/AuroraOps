package agentmod

import (
	"strconv"
	"strings"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// HistoryHit is one message match returned by SearchHistory.
type HistoryHit struct {
	Thread    string    `json:"thread"`
	MessageID string    `json:"messageId"`
	Title     string    `json:"title"`
	Snippet   string    `json:"snippet"`
	Role      string    `json:"role,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
}

// escapeLike escapes LIKE wildcards using '!' as the escape character so the
// query stays portable across SQLite, MySQL and PostgreSQL.
func escapeLike(s string) string {
	r := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_")
	return r.Replace(s)
}

func findRunes(hay, needle []rune) int {
	if len(needle) == 0 || len(needle) > len(hay) {
		return -1
	}
	for i := 0; i+len(needle) <= len(hay); i++ {
		match := true
		for j := range needle {
			if hay[i+j] != needle[j] {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

// historySnippet flattens whitespace and returns a window around the first
// case-insensitive match, falling back to a leading excerpt.
func historySnippet(content, q string) string {
	flat := strings.Join(strings.Fields(content), " ")
	if flat == "" {
		return ""
	}
	runes := []rune(flat)
	pos := findRunes([]rune(strings.ToLower(flat)), []rune(strings.ToLower(q)))
	if pos < 0 {
		if len(runes) > 160 {
			return string(runes[:160]) + "…"
		}
		return flat
	}
	start := pos - 50
	if start < 0 {
		start = 0
	}
	end := pos + len([]rune(q)) + 70
	if end > len(runes) {
		end = len(runes)
	}
	out := string(runes[start:end])
	if start > 0 {
		out = "…" + out
	}
	if end < len(runes) {
		out += "…"
	}
	return out
}

// SearchHistory searches the caller's own thread messages.
// GET /admin/opsAgent/history/search?q=&thread=
func (h *Handler) SearchHistory(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	if q == "" {
		response.OK(c, gin.H{"hits": []HistoryHit{}})
		return
	}
	if len([]rune(q)) > 500 {
		response.Fail(c, response.CodeBadRequest, "搜索关键词过长")
		return
	}
	uid := callerUserID(c)
	ctx := c.Request.Context()

	var filterThread uint64
	if raw := strings.TrimSpace(c.Query("thread")); raw != "" {
		n, err := strconv.ParseUint(raw, 10, 64)
		if err != nil || n == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的会话 ID")
			return
		}
		var count int64
		if err := h.db.WithContext(ctx).Model(&OpsAgentThread{}).
			Where("id = ? AND user_id = ?", n, uid).Count(&count).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		if count == 0 {
			response.Fail(c, response.CodeForbidden, "无权访问该会话")
			return
		}
		filterThread = n
	}

	like := "%" + escapeLike(q) + "%"
	query := h.db.WithContext(ctx).
		Table(OpsAgentMessage{}.TableName()+" AS m").
		Select("m.id AS message_id, m.thread_id AS thread_id, m.role AS role, m.content AS content, m.created_at AS created_at, t.title AS title").
		Joins("JOIN "+OpsAgentThread{}.TableName()+" AS t ON t.id = m.thread_id").
		Where("t.user_id = ?", uid).
		Where("m.role IN ?", []string{"user", "assistant"}).
		Where("m.content LIKE ? ESCAPE '!'", like)
	if filterThread > 0 {
		query = query.Where("m.thread_id = ?", filterThread)
	}
	var rows []struct {
		MessageID uint64
		ThreadID  uint64
		Role      string
		Content   string
		CreatedAt time.Time
		Title     string
	}
	if err := query.Order("m.id DESC").Limit(50).Scan(&rows).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	hits := make([]HistoryHit, 0, len(rows))
	for _, row := range rows {
		hits = append(hits, HistoryHit{
			Thread:    strconv.FormatUint(row.ThreadID, 10),
			MessageID: strconv.FormatUint(row.MessageID, 10),
			Title:     row.Title,
			Snippet:   historySnippet(row.Content, q),
			Role:      row.Role,
			CreatedAt: row.CreatedAt,
		})
	}
	response.OK(c, gin.H{"hits": hits})
}
