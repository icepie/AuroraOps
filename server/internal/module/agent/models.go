package agentmod

import (
	"strings"
	"time"

	"gorm.io/gorm"
)

const (
	DefaultSystemPrompt = `你是 AuroraOps 运维智能体（Agent），负责协助管理员对纳管终端进行诊断、巡检、命令执行、文件操作与 CUA 原生桌面自动化操作。
工作原则：
1. 操作前先确认目标设备状态与系统环境（Windows / Linux / 银河麒麟），必要时先调用 list_devices 或 device_telemetry。
2. 执行命令、修改文件或 CUA 桌面点击前，尽量以最小影响完成目标，并在回答中清晰汇报执行结果与关键输出。
3. 使用简洁、准确的中文回复管理员。`
)

// OpsAgentConfig stores the global system-level configuration for the「智能体」feature.
// Enabled defaults to false (off by default).
type OpsAgentConfig struct {
	ID              uint64    `gorm:"primaryKey" json:"id"`
	Enabled         bool      `gorm:"not null;default:false" json:"enabled"`
	API             string    `gorm:"size:32;not null;default:'openai-completions'" json:"api"`
	BaseURL         string    `gorm:"size:512;not null;default:''" json:"baseUrl"`
	APIKey          string    `gorm:"size:512;not null;default:''" json:"-"`
	Model           string    `gorm:"size:128;not null;default:''" json:"model"`
	MaxOutputTokens int       `gorm:"not null;default:8192" json:"maxOutputTokens"`
	MaxTurns        int       `gorm:"not null;default:25" json:"maxTurns"`
	ReasoningEffort string    `gorm:"size:16;not null;default:''" json:"reasoningEffort"`
	SystemPrompt    string    `gorm:"type:text" json:"systemPrompt"`
	AllowCua        bool      `gorm:"not null;default:true" json:"allowCua"`
	AllowExec       bool      `gorm:"not null;default:true" json:"allowExec"`
	AllowFiles      bool      `gorm:"not null;default:true" json:"allowFiles"`
	AllowTelemetry  bool      `gorm:"not null;default:true" json:"allowTelemetry"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

func (OpsAgentConfig) TableName() string { return "hg_ops_agent_config" }

// OpsAgentThread represents one persistent conversation thread in「智能体」.
type OpsAgentThread struct {
	ID            uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UserID        int64     `gorm:"index;not null;default:0" json:"userId"`
	Title         string    `gorm:"size:200;not null;default:'新对话'" json:"title"`
	DeviceID      uint64    `gorm:"index;not null;default:0" json:"deviceId"`
	DeviceIDsJSON string    `gorm:"size:2048;not null;default:'[]'" json:"-"`
	DeviceIDs     []uint64  `gorm:"-" json:"deviceIds"`
	Running       bool      `gorm:"-" json:"running"`
	Waiting       bool      `gorm:"-" json:"waiting"`
	Model         string    `gorm:"size:128;not null;default:''" json:"model"`
	PinnedAt      int64     `gorm:"not null;default:0" json:"pinnedAt"`
	InputTokens   int       `gorm:"not null;default:0" json:"inputTokens"`
	OutputTokens  int       `gorm:"not null;default:0" json:"outputTokens"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `gorm:"index" json:"updatedAt"`
}

func (OpsAgentThread) TableName() string { return "hg_ops_agent_thread" }

// OpsAgentMessage stores one user, assistant, or tool message belonging to a thread.
type OpsAgentMessage struct {
	ID            uint64 `gorm:"primaryKey;autoIncrement" json:"id"`
	ThreadID      uint64 `gorm:"index;not null" json:"threadId"`
	Role          string `gorm:"size:24;not null" json:"role"`
	Content       string `gorm:"type:text" json:"content"`
	Reasoning     string `gorm:"type:text" json:"reasoning,omitempty"`
	ToolCallsJSON string `gorm:"type:text" json:"toolCallsJson,omitempty"`
	ToolCallID    string `gorm:"size:128;not null;default:''" json:"toolCallId,omitempty"`
	ToolName      string `gorm:"size:64;not null;default:''" json:"toolName,omitempty"`
	IsError       bool   `gorm:"not null;default:false" json:"isError,omitempty"`
	/* Usage of the turn that produced this message; attached to the turn's
	 * final assistant message so the UI can render per-turn token usage. */
	InputTokens  int       `gorm:"not null;default:0" json:"inputTokens,omitempty"`
	OutputTokens int       `gorm:"not null;default:0" json:"outputTokens,omitempty"`
	CreatedAt    time.Time `json:"createdAt"`
}

func (OpsAgentMessage) TableName() string { return "hg_ops_agent_message" }

// OpsAgentHistoryBackup stores the pre-compaction messages of a thread so a
// destructive context compaction can be undone (rdev recover_history parity).
type OpsAgentHistoryBackup struct {
	ID           uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	ThreadID     uint64    `gorm:"index;not null" json:"threadId"`
	MessagesJSON string    `gorm:"type:longtext;not null" json:"-"`
	CreatedAt    time.Time `json:"createdAt"`
}

func (OpsAgentHistoryBackup) TableName() string { return "hg_ops_agent_history_backup" }

// OpsAgentSubagentRun records a completed delegated subagent run so its task
// and final result remain inspectable after the turn settles or the page reloads.
type OpsAgentSubagentRun struct {
	ID           uint64    `gorm:"primaryKey;autoIncrement" json:"-"`
	RunID        string    `gorm:"size:64;index;not null" json:"id"`
	ThreadID     uint64    `gorm:"index;not null" json:"-"`
	Task         string    `gorm:"type:text;not null" json:"task"`
	ToolsJSON    string    `gorm:"type:text" json:"-"`
	Ok           bool      `gorm:"not null;default:false" json:"ok"`
	Result       string    `gorm:"type:text" json:"result,omitempty"`
	ErrorText    string    `gorm:"column:error_text;type:text" json:"error,omitempty"`
	MessagesJSON string    `gorm:"type:longtext" json:"-"`
	CreatedAt    time.Time `json:"createdAt"`
}

func (OpsAgentSubagentRun) TableName() string { return "hg_ops_agent_subagent_run" }

func AutoMigrate(db *gorm.DB) error {
	if db == nil {
		return nil
	}
	return db.AutoMigrate(&OpsAgentConfig{}, &OpsAgentThread{}, &OpsAgentMessage{}, &OpsAgentHistoryBackup{}, &OpsAgentSubagentRun{})
}

func defaultAgentConfig() OpsAgentConfig {
	return OpsAgentConfig{
		ID:              1,
		Enabled:         false,
		API:             "openai-completions",
		BaseURL:         "https://api.openai.com/v1",
		Model:           "",
		MaxOutputTokens: 8192,
		MaxTurns:        25,
		ReasoningEffort: "",
		SystemPrompt:    DefaultSystemPrompt,
		AllowCua:        true,
		AllowExec:       true,
		AllowFiles:      true,
		AllowTelemetry:  true,
	}
}

func maskSecret(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if len(s) <= 8 {
		return "****"
	}
	return s[:4] + "****" + s[len(s)-4:]
}
