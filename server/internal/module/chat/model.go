package chat

import "time"

const (
	DirectionC2S = "c2s"
	DirectionS2C = "s2c"

	MsgTypeText           = "text"
	MsgTypeImage          = "image"
	MsgTypeFile           = "file"
	MsgTypeSupportRequest = "support_request"
	MsgTypeSystem         = "system"

	SenderClient = "client"
	SenderAdmin  = "admin"

	LevelInfo   = "info"
	LevelWarn   = "warning"
	LevelUrgent = "urgent"

	DeliveryQueued    = "queued"
	DeliveryDelivered = "delivered"
	DeliveryAcked     = "acked"
	DeliveryRead      = "read"

	SupportPending   = "pending"
	SupportAccepted  = "accepted"
	SupportRejected  = "rejected"
	SupportCompleted = "completed"
	SupportCancelled = "cancelled"

	SupportKindDesktop  = "desktop"
	SupportKindTerminal = "terminal"

	MaxAttachmentBytes = 20 << 20 // 20 MiB
)

type AuroraChatAttachment struct {
	ID           uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID     uint64    `json:"deviceId" gorm:"index;not null"`
	UploaderType string    `json:"uploaderType" gorm:"size:16;not null"`
	UploaderID   int64     `json:"uploaderId" gorm:"not null;default:0"`
	FileName     string    `json:"fileName" gorm:"size:255;not null"`
	MimeType     string    `json:"mimeType" gorm:"size:128;not null"`
	SizeBytes    int64     `json:"sizeBytes" gorm:"not null;default:0"`
	IsImage      bool      `json:"isImage" gorm:"not null;default:false"`
	StorageKey   string    `json:"-" gorm:"size:255;not null"`
	CreatedAt    time.Time `json:"createdAt"`
}

func (AuroraChatAttachment) TableName() string { return "aurora_chat_attachment" }

type AuroraChatMessage struct {
	ID            uint64     `json:"id" gorm:"primaryKey;autoIncrement"`
	DeviceID      uint64     `json:"deviceId" gorm:"index;not null"`
	DepartmentID  int64      `json:"departmentId" gorm:"index;not null;default:0"`
	Direction     string     `json:"direction" gorm:"size:8;not null"`
	MsgType       string     `json:"msgType" gorm:"size:24;not null"`
	SenderType    string     `json:"senderType" gorm:"size:16;not null"`
	SenderID      int64      `json:"senderId" gorm:"not null;default:0"`
	SenderName    string     `json:"senderName" gorm:"size:128;default:''"`
	Content       string     `json:"content" gorm:"type:text"`
	Level         string     `json:"level" gorm:"size:16;default:'info'"`
	RequireAck    bool       `json:"requireAck" gorm:"not null;default:false"`
	DeliveryState string     `json:"deliveryState" gorm:"size:16;index;default:'queued'"`
	AttachmentID  uint64     `json:"attachmentId" gorm:"index;default:0"`
	SupportStatus string     `json:"supportStatus" gorm:"size:16;default:''"`
	SupportKind   string     `json:"supportKind" gorm:"size:16;default:''"`
	HandlerUserID int64      `json:"handlerUserId" gorm:"default:0"`
	HandlerName   string     `json:"handlerName" gorm:"size:128;default:''"`
	RejectReason  string     `json:"rejectReason" gorm:"size:255;default:''"`
	DeliveredAt   *time.Time `json:"deliveredAt"`
	AckedAt       *time.Time `json:"ackedAt"`
	HandledAt     *time.Time `json:"handledAt"`
	CreatedAt     time.Time  `json:"createdAt"`
}

func (AuroraChatMessage) TableName() string { return "aurora_chat_message" }

type AttachmentView struct {
	ID        uint64 `json:"id"`
	FileName  string `json:"fileName"`
	MimeType  string `json:"mimeType"`
	SizeBytes int64  `json:"sizeBytes"`
	IsImage   bool   `json:"isImage"`
	AdminURL  string `json:"adminUrl"`
	ClientURL string `json:"clientUrl"`
}

type MessageView struct {
	AuroraChatMessage
	Attachment *AttachmentView `json:"attachment,omitempty"`
}

type ConversationSummary struct {
	DeviceID            uint64       `json:"deviceId"`
	DeviceName          string       `json:"deviceName"`
	Hostname            string       `json:"hostname"`
	IP                  string       `json:"ip"`
	OSName              string       `json:"osName"`
	LocationID          uint64       `json:"locationId"`
	DepartmentID        int64        `json:"departmentId"`
	Online              bool         `json:"online"`
	UnreadCount         int64        `json:"unreadCount"`
	PendingSupportCount int64        `json:"pendingSupportCount"`
	LastMessage         *MessageView `json:"lastMessage,omitempty"`
}

type WSChatEvent struct {
	Type         string       `json:"type"` // chat_message | support_status | chat_ack | chat_cleared
	DeviceID     uint64       `json:"deviceId"`
	DepartmentID int64        `json:"departmentId"`
	Message      *MessageView `json:"message,omitempty"`
	MessageID    uint64       `json:"messageId,omitempty"`
	Status       string       `json:"status,omitempty"`
	ActorName    string       `json:"actorName,omitempty"`
	Reason       string       `json:"reason,omitempty"`
}
