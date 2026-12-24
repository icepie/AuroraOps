package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/agentproto"
	"gorm.io/gorm"
)

type DeviceSender interface {
	SendFrame(deviceID uint64, frame agentproto.Frame) error
	IsDeviceOnline(deviceID uint64) bool
}

type subscriber struct {
	id          uint64
	super       bool
	allowedDept map[int64]bool
	ch          chan WSChatEvent
}

type Service struct {
	db      *gorm.DB
	storage *LocalStorage
	sender  DeviceSender

	mu     sync.RWMutex
	nextID uint64
	subs   map[uint64]*subscriber
}

func NewService(db *gorm.DB, storage *LocalStorage, sender DeviceSender) (*Service, error) {
	if err := db.AutoMigrate(&AuroraChatAttachment{}, &AuroraChatMessage{}); err != nil {
		return nil, fmt.Errorf("automigrate chat tables: %w", err)
	}
	return &Service{
		db:      db,
		storage: storage,
		sender:  sender,
		subs:    make(map[uint64]*subscriber),
	}, nil
}

func (s *Service) Subscribe(super bool, allowedDepts []int64) (<-chan WSChatEvent, func()) {
	s.mu.Lock()
	s.nextID++
	id := s.nextID
	deptMap := make(map[int64]bool, len(allowedDepts))
	for _, d := range allowedDepts {
		deptMap[d] = true
	}
	sub := &subscriber{
		id:          id,
		super:       super,
		allowedDept: deptMap,
		ch:          make(chan WSChatEvent, 64),
	}
	s.subs[id] = sub
	s.mu.Unlock()

	unsub := func() {
		s.mu.Lock()
		if cur, ok := s.subs[id]; ok {
			delete(s.subs, id)
			close(cur.ch)
		}
		s.mu.Unlock()
	}
	return sub.ch, unsub
}

func (s *Service) broadcast(ev WSChatEvent) {
	s.mu.RLock()
	targets := make([]*subscriber, 0, len(s.subs))
	for _, sub := range s.subs {
		if sub.super || sub.allowedDept[ev.DepartmentID] {
			targets = append(targets, sub)
		}
	}
	s.mu.RUnlock()

	for _, sub := range targets {
		select {
		case sub.ch <- ev:
		default:
		}
	}
}

func toAttachmentView(att *AuroraChatAttachment) *AttachmentView {
	if att == nil || att.ID == 0 {
		return nil
	}
	return &AttachmentView{
		ID:        att.ID,
		FileName:  att.FileName,
		MimeType:  att.MimeType,
		SizeBytes: att.SizeBytes,
		IsImage:   att.IsImage,
		AdminURL:  fmt.Sprintf("/admin/opsChat/attachment/%d", att.ID),
		ClientURL: fmt.Sprintf("/api/v1/client/chat/attachment/%d", att.ID),
	}
}

func (s *Service) buildMessageView(ctx context.Context, msg AuroraChatMessage) MessageView {
	view := MessageView{AuroraChatMessage: msg}
	if msg.AttachmentID > 0 {
		var att AuroraChatAttachment
		if err := s.db.WithContext(ctx).First(&att, msg.AttachmentID).Error; err == nil {
			view.Attachment = toAttachmentView(&att)
		}
	}
	return view
}

func (s *Service) hydrateMessages(ctx context.Context, msgs []AuroraChatMessage) []MessageView {
	attIDs := make([]uint64, 0)
	for _, m := range msgs {
		if m.AttachmentID > 0 {
			attIDs = append(attIDs, m.AttachmentID)
		}
	}
	attMap := map[uint64]*AuroraChatAttachment{}
	if len(attIDs) > 0 {
		var atts []AuroraChatAttachment
		if err := s.db.WithContext(ctx).Where("id IN ?", attIDs).Find(&atts).Error; err == nil {
			for i := range atts {
				attMap[atts[i].ID] = &atts[i]
			}
		}
	}
	out := make([]MessageView, 0, len(msgs))
	for _, m := range msgs {
		v := MessageView{AuroraChatMessage: m}
		if m.AttachmentID > 0 {
			v.Attachment = toAttachmentView(attMap[m.AttachmentID])
		}
		out = append(out, v)
	}
	return out
}

func (s *Service) SaveAttachment(ctx context.Context, deviceID uint64, uploaderType string, uploaderID int64, r io.Reader, origName, declaredMime string) (*AttachmentView, error) {
	key, cleanName, mimeType, size, isImage, err := s.storage.Save(r, origName, declaredMime)
	if err != nil {
		return nil, err
	}
	att := AuroraChatAttachment{
		DeviceID:     deviceID,
		UploaderType: uploaderType,
		UploaderID:   uploaderID,
		FileName:     cleanName,
		MimeType:     mimeType,
		SizeBytes:    size,
		IsImage:      isImage,
		StorageKey:   key,
	}
	if err := s.db.WithContext(ctx).Create(&att).Error; err != nil {
		s.storage.Delete(key)
		return nil, err
	}
	return toAttachmentView(&att), nil
}

func (s *Service) GetAttachment(ctx context.Context, attachmentID uint64) (*AuroraChatAttachment, string, error) {
	var att AuroraChatAttachment
	if err := s.db.WithContext(ctx).First(&att, attachmentID).Error; err != nil {
		return nil, "", err
	}
	p, err := s.storage.OpenPath(att.StorageKey)
	if err != nil {
		return nil, "", err
	}
	return &att, p, nil
}

func (s *Service) pushMessageToAgent(ctx context.Context, view MessageView) {
	if s.sender == nil {
		return
	}
	raw, err := json.Marshal(view)
	if err != nil {
		return
	}
	// The client confirms delivery after persisting the message locally.
	_ = s.sender.SendFrame(view.DeviceID, agentproto.Frame{
		Type:    agentproto.FrameChatPush,
		Payload: raw,
	})
}

func (s *Service) FlushQueuedForDevice(ctx context.Context, deviceID uint64) {
	var after uint64
	for {
		var queued []AuroraChatMessage
		if err := s.db.WithContext(ctx).
			Where("device_id = ? AND direction = ? AND delivery_state = ? AND id > ?", deviceID, DirectionS2C, DeliveryQueued, after).
			Order("id ASC").Limit(50).Find(&queued).Error; err != nil || len(queued) == 0 {
			return
		}
		for _, view := range s.hydrateMessages(ctx, queued) {
			s.pushMessageToAgent(ctx, view)
		}
		after = queued[len(queued)-1].ID
	}
}

type SendAdminInput struct {
	DeviceIDs    []uint64
	Content      string
	Level        string
	RequireAck   bool
	AttachmentID uint64
	ActorID      int64
	ActorName    string
}

func (s *Service) SendAdminMessages(ctx context.Context, in SendAdminInput) ([]MessageView, error) {
	content := strings.TrimSpace(in.Content)
	if content == "" && in.AttachmentID == 0 {
		return nil, fmt.Errorf("消息内容与附件不能同时为空")
	}
	level := strings.TrimSpace(in.Level)
	if level != LevelWarn && level != LevelUrgent {
		level = LevelInfo
	}

	var srcAtt *AuroraChatAttachment
	if in.AttachmentID > 0 {
		var a AuroraChatAttachment
		if err := s.db.WithContext(ctx).First(&a, in.AttachmentID).Error; err != nil {
			return nil, fmt.Errorf("附件不存在")
		}
		srcAtt = &a
	}

	var devices []ops.OpsDevice
	if err := s.db.WithContext(ctx).Select("id, department_id").Where("id IN ?", in.DeviceIDs).Find(&devices).Error; err != nil {
		return nil, err
	}
	deptByDev := make(map[uint64]int64, len(devices))
	for _, d := range devices {
		deptByDev[d.ID] = d.DepartmentID
	}

	created := make([]MessageView, 0, len(in.DeviceIDs))
	for _, devID := range in.DeviceIDs {
		deptID, exists := deptByDev[devID]
		if !exists {
			continue
		}
		attID := uint64(0)
		msgType := MsgTypeText
		var attView *AttachmentView
		if srcAtt != nil {
			if srcAtt.DeviceID == devID || srcAtt.DeviceID == 0 {
				attID = srcAtt.ID
				attView = toAttachmentView(srcAtt)
			} else {
				// Clone metadata row pointing to same storage key? Better: clone file so clearing one device won't break another.
				if cloned, cloneErr := s.cloneAttachment(ctx, devID, in.ActorID, srcAtt); cloneErr == nil {
					attID = cloned.ID
					attView = cloned
				}
			}
			if attID > 0 {
				if srcAtt.IsImage {
					msgType = MsgTypeImage
				} else {
					msgType = MsgTypeFile
				}
			}
		}

		msg := AuroraChatMessage{
			DeviceID:      devID,
			DepartmentID:  deptID,
			Direction:     DirectionS2C,
			MsgType:       msgType,
			SenderType:    SenderAdmin,
			SenderID:      in.ActorID,
			SenderName:    in.ActorName,
			Content:       content,
			Level:         level,
			RequireAck:    in.RequireAck,
			DeliveryState: DeliveryQueued,
			AttachmentID:  attID,
		}
		if err := s.db.WithContext(ctx).Create(&msg).Error; err != nil {
			return nil, err
		}
		view := MessageView{AuroraChatMessage: msg, Attachment: attView}
		s.pushMessageToAgent(ctx, view)
		s.broadcast(WSChatEvent{
			Type:         "chat_message",
			DeviceID:     devID,
			DepartmentID: deptID,
			Message:      &view,
		})
		created = append(created, view)
	}
	return created, nil
}

func (s *Service) cloneAttachment(ctx context.Context, deviceID uint64, uploaderID int64, src *AuroraChatAttachment) (*AttachmentView, error) {
	f, err := s.storage.OpenFile(src.StorageKey)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return s.SaveAttachment(ctx, deviceID, SenderAdmin, uploaderID, f, src.FileName, src.MimeType)
}

func (s *Service) HandleAgentFrame(ctx context.Context, deviceID uint64, frame agentproto.Frame) {
	var dev ops.OpsDevice
	if err := s.db.WithContext(ctx).Select("id, name, hostname, department_id").First(&dev, deviceID).Error; err != nil {
		return
	}
	senderName := strings.TrimSpace(dev.Name)
	if senderName == "" {
		senderName = dev.Hostname
	}

	switch frame.Type {
	case agentproto.FrameChatSend:
		var p struct {
			Content      string `json:"content"`
			AttachmentID uint64 `json:"attachmentId"`
			Level        string `json:"level"`
		}
		if len(frame.Payload) > 0 {
			_ = json.Unmarshal(frame.Payload, &p)
		}
		content := strings.TrimSpace(p.Content)
		if content == "" && p.AttachmentID == 0 {
			return
		}
		level := strings.TrimSpace(p.Level)
		if level != LevelWarn && level != LevelUrgent {
			level = LevelInfo
		}
		msgType := MsgTypeText
		var attView *AttachmentView
		if p.AttachmentID > 0 {
			var att AuroraChatAttachment
			if err := s.db.WithContext(ctx).Where("id = ? AND device_id = ?", p.AttachmentID, deviceID).First(&att).Error; err == nil {
				attView = toAttachmentView(&att)
				if att.IsImage {
					msgType = MsgTypeImage
				} else {
					msgType = MsgTypeFile
				}
			} else {
				p.AttachmentID = 0
			}
		}
		msg := AuroraChatMessage{
			DeviceID:      deviceID,
			DepartmentID:  dev.DepartmentID,
			Direction:     DirectionC2S,
			MsgType:       msgType,
			SenderType:    SenderClient,
			SenderName:    senderName,
			Content:       content,
			Level:         level,
			DeliveryState: DeliveryDelivered,
			AttachmentID:  p.AttachmentID,
		}
		if err := s.db.WithContext(ctx).Create(&msg).Error; err != nil {
			slog.Warn("save client chat message failed", "deviceId", deviceID, "error", err)
			return
		}
		view := MessageView{AuroraChatMessage: msg, Attachment: attView}
		s.broadcast(WSChatEvent{
			Type:         "chat_message",
			DeviceID:     deviceID,
			DepartmentID: dev.DepartmentID,
			Message:      &view,
		})

	case agentproto.FrameSupportRequest:
		var p struct {
			Kind    string `json:"kind"`
			Urgency string `json:"urgency"`
			Note    string `json:"note"`
		}
		if len(frame.Payload) > 0 {
			_ = json.Unmarshal(frame.Payload, &p)
		}
		kind := SupportKindDesktop
		if strings.TrimSpace(p.Kind) == SupportKindTerminal {
			kind = SupportKindTerminal
		}
		level := LevelInfo
		if strings.TrimSpace(p.Urgency) == LevelUrgent {
			level = LevelUrgent
		}
		msg := AuroraChatMessage{
			DeviceID:      deviceID,
			DepartmentID:  dev.DepartmentID,
			Direction:     DirectionC2S,
			MsgType:       MsgTypeSupportRequest,
			SenderType:    SenderClient,
			SenderName:    senderName,
			Content:       strings.TrimSpace(p.Note),
			Level:         level,
			DeliveryState: DeliveryDelivered,
			SupportStatus: SupportPending,
			SupportKind:   kind,
		}
		if err := s.db.WithContext(ctx).Create(&msg).Error; err != nil {
			slog.Warn("save support request failed", "deviceId", deviceID, "error", err)
			return
		}
		view := MessageView{AuroraChatMessage: msg}
		s.broadcast(WSChatEvent{
			Type:         "chat_message",
			DeviceID:     deviceID,
			DepartmentID: dev.DepartmentID,
			Message:      &view,
		})

	case agentproto.FrameSupportCancel:
		var p struct {
			MessageID uint64 `json:"messageId"`
		}
		if len(frame.Payload) > 0 {
			_ = json.Unmarshal(frame.Payload, &p)
		}
		q := s.db.WithContext(ctx).Model(&AuroraChatMessage{}).
			Where("device_id = ? AND msg_type = ? AND support_status = ?", deviceID, MsgTypeSupportRequest, SupportPending)
		if p.MessageID > 0 {
			q = q.Where("id = ?", p.MessageID)
		}
		now := time.Now()
		if res := q.Updates(map[string]interface{}{
			"support_status": SupportCancelled,
			"handled_at":     &now,
		}); res.Error == nil && res.RowsAffected > 0 {
			s.broadcast(WSChatEvent{
				Type:         "support_status",
				DeviceID:     deviceID,
				DepartmentID: dev.DepartmentID,
				MessageID:    p.MessageID,
				Status:       SupportCancelled,
				ActorName:    senderName,
			})
		}

	case agentproto.FrameChatAck:
		var p struct {
			MessageID uint64 `json:"messageId"`
			State     string `json:"state"` // delivered | acked
		}
		if len(frame.Payload) == 0 || json.Unmarshal(frame.Payload, &p) != nil || p.MessageID == 0 {
			return
		}
		state := DeliveryDelivered
		now := time.Now()
		updates := map[string]interface{}{"delivery_state": DeliveryDelivered, "delivered_at": &now}
		if p.State == DeliveryAcked {
			state = DeliveryAcked
			updates["delivery_state"] = DeliveryAcked
			updates["acked_at"] = &now
		}
		allowed := []string{DeliveryQueued}
		if state == DeliveryAcked {
			allowed = append(allowed, DeliveryDelivered)
		} else if p.State != DeliveryDelivered {
			return
		}
		if res := s.db.WithContext(ctx).Model(&AuroraChatMessage{}).
			Where("id = ? AND device_id = ? AND direction = ? AND delivery_state IN ?", p.MessageID, deviceID, DirectionS2C, allowed).
			Updates(updates); res.Error == nil && res.RowsAffected > 0 {
			s.broadcast(WSChatEvent{
				Type:         "chat_ack",
				DeviceID:     deviceID,
				DepartmentID: dev.DepartmentID,
				MessageID:    p.MessageID,
				Status:       state,
			})
		}
	}
}

func (s *Service) HandleSupportAction(ctx context.Context, deviceID, messageID uint64, action, rejectReason string, actorID int64, actorName string) (*MessageView, error) {
	var msg AuroraChatMessage
	if err := s.db.WithContext(ctx).Where("id = ? AND device_id = ? AND msg_type = ?", messageID, deviceID, MsgTypeSupportRequest).First(&msg).Error; err != nil {
		return nil, fmt.Errorf("未找到该远程协助申请")
	}
	var nextStatus string
	switch strings.TrimSpace(action) {
	case "accept":
		nextStatus = SupportAccepted
	case "reject":
		nextStatus = SupportRejected
	case "complete":
		nextStatus = SupportCompleted
	default:
		return nil, fmt.Errorf("无效的处理动作: %s", action)
	}
	now := time.Now()
	reason := strings.TrimSpace(rejectReason)
	if err := s.db.WithContext(ctx).Model(&AuroraChatMessage{}).Where("id = ?", msg.ID).Updates(map[string]interface{}{
		"support_status":  nextStatus,
		"handler_user_id": actorID,
		"handler_name":    actorName,
		"reject_reason":   reason,
		"handled_at":      &now,
		"delivery_state":  DeliveryRead,
	}).Error; err != nil {
		return nil, err
	}
	msg.SupportStatus = nextStatus
	msg.HandlerUserID = actorID
	msg.HandlerName = actorName
	msg.RejectReason = reason
	msg.HandledAt = &now
	msg.DeliveryState = DeliveryRead

	if s.sender != nil {
		raw, _ := json.Marshal(map[string]interface{}{
			"messageId":   msg.ID,
			"status":      nextStatus,
			"kind":        msg.SupportKind,
			"handlerName": actorName,
			"reason":      reason,
		})
		_ = s.sender.SendFrame(deviceID, agentproto.Frame{
			Type:    agentproto.FrameSupportStatus,
			Payload: raw,
		})
	}
	view := s.buildMessageView(ctx, msg)
	s.broadcast(WSChatEvent{
		Type:         "support_status",
		DeviceID:     deviceID,
		DepartmentID: msg.DepartmentID,
		MessageID:    msg.ID,
		Message:      &view,
		Status:       nextStatus,
		ActorName:    actorName,
		Reason:       reason,
	})
	return &view, nil
}

func (s *Service) ListConversations(ctx context.Context, allowedDeptIDs []int64) ([]ConversationSummary, error) {
	q := s.db.WithContext(ctx).Model(&ops.OpsDevice{}).Select("id, name, hostname, ip, os_name, location_id, department_id")
	if allowedDeptIDs != nil {
		if len(allowedDeptIDs) == 0 {
			return []ConversationSummary{}, nil
		}
		q = q.Where("department_id IN ?", allowedDeptIDs)
	}
	var devs []ops.OpsDevice
	if err := q.Order("sort ASC, id DESC").Find(&devs).Error; err != nil {
		return nil, err
	}
	if len(devs) == 0 {
		return []ConversationSummary{}, nil
	}
	devIDs := make([]uint64, 0, len(devs))
	for _, d := range devs {
		devIDs = append(devIDs, d.ID)
	}

	var allMsgs []AuroraChatMessage
	_ = s.db.WithContext(ctx).Where("device_id IN ?", devIDs).Order("id DESC").Find(&allMsgs).Error

	latestByDev := make(map[uint64]AuroraChatMessage)
	unreadByDev := make(map[uint64]int64)
	pendingSupportByDev := make(map[uint64]int64)
	for _, m := range allMsgs {
		if _, ok := latestByDev[m.DeviceID]; !ok {
			latestByDev[m.DeviceID] = m
		}
		if m.Direction == DirectionC2S && m.DeliveryState != DeliveryRead {
			unreadByDev[m.DeviceID]++
		}
		if m.MsgType == MsgTypeSupportRequest && m.SupportStatus == SupportPending {
			pendingSupportByDev[m.DeviceID]++
		}
	}

	latestSlice := make([]AuroraChatMessage, 0, len(latestByDev))
	for _, m := range latestByDev {
		latestSlice = append(latestSlice, m)
	}
	hydrated := s.hydrateMessages(ctx, latestSlice)
	hydratedMap := make(map[uint64]MessageView, len(hydrated))
	for _, v := range hydrated {
		hydratedMap[v.DeviceID] = v
	}

	out := make([]ConversationSummary, 0, len(devs))
	for _, d := range devs {
		online := s.sender != nil && s.sender.IsDeviceOnline(d.ID)
		var last *MessageView
		if v, ok := hydratedMap[d.ID]; ok {
			vc := v
			last = &vc
		}
		out = append(out, ConversationSummary{
			DeviceID:            d.ID,
			DeviceName:          d.Name,
			Hostname:            d.Hostname,
			IP:                  d.IP,
			OSName:              d.OsName,
			LocationID:          d.LocationID,
			DepartmentID:        d.DepartmentID,
			Online:              online,
			UnreadCount:         unreadByDev[d.ID],
			PendingSupportCount: pendingSupportByDev[d.ID],
			LastMessage:         last,
		})
	}
	return out, nil
}

func (s *Service) ListMessages(ctx context.Context, deviceID, beforeID uint64, limit int) ([]MessageView, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	q := s.db.WithContext(ctx).Where("device_id = ?", deviceID)
	if beforeID > 0 {
		q = q.Where("id < ?", beforeID)
	}
	var msgs []AuroraChatMessage
	if err := q.Order("id DESC").Limit(limit).Find(&msgs).Error; err != nil {
		return nil, err
	}
	// Reverse to chronological ascending order for chat UI.
	for i, j := 0, len(msgs)-1; i < j; i, j = i+1, j-1 {
		msgs[i], msgs[j] = msgs[j], msgs[i]
	}
	return s.hydrateMessages(ctx, msgs), nil
}

func (s *Service) MarkDeviceRead(ctx context.Context, deviceID uint64) error {
	now := time.Now()
	return s.db.WithContext(ctx).Model(&AuroraChatMessage{}).
		Where("device_id = ? AND direction = ? AND delivery_state <> ?", deviceID, DirectionC2S, DeliveryRead).
		Updates(map[string]interface{}{
			"delivery_state": DeliveryRead,
			"acked_at":       &now,
		}).Error
}

func (s *Service) ClearDeviceConversation(ctx context.Context, deviceID uint64, deptID int64, actorName string) error {
	var atts []AuroraChatAttachment
	_ = s.db.WithContext(ctx).Where("device_id = ?", deviceID).Find(&atts).Error
	if err := s.db.WithContext(ctx).Where("device_id = ?", deviceID).Delete(&AuroraChatMessage{}).Error; err != nil {
		return err
	}
	if err := s.db.WithContext(ctx).Where("device_id = ?", deviceID).Delete(&AuroraChatAttachment{}).Error; err != nil {
		return err
	}
	for _, att := range atts {
		s.storage.Delete(att.StorageKey)
	}
	if s.sender != nil {
		raw, _ := json.Marshal(map[string]interface{}{
			"clearedBy": actorName,
			"ts":        time.Now().UnixMilli(),
		})
		_ = s.sender.SendFrame(deviceID, agentproto.Frame{
			Type:    agentproto.FrameChatCleared,
			Payload: raw,
		})
	}
	s.broadcast(WSChatEvent{
		Type:         "chat_cleared",
		DeviceID:     deviceID,
		DepartmentID: deptID,
		ActorName:    actorName,
	})
	return nil
}
