package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"sync"
	"testing"

	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/agentproto"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

type fakeSender struct {
	mu     sync.Mutex
	online map[uint64]bool
	sent   []struct {
		deviceID uint64
		frame    agentproto.Frame
	}
}

func (f *fakeSender) SendFrame(deviceID uint64, frame agentproto.Frame) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.online[deviceID] {
		return os.ErrClosed
	}
	f.sent = append(f.sent, struct {
		deviceID uint64
		frame    agentproto.Frame
	}{deviceID: deviceID, frame: frame})
	return nil
}

func (f *fakeSender) IsDeviceOnline(deviceID uint64) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.online[deviceID]
}

func TestChatLifecycleOfflineFlushSupportAndClear(t *testing.T) {
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{TablePrefix: "hg_", SingularTable: true},
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := gdb.AutoMigrate(&ops.OpsDevice{}); err != nil {
		t.Fatalf("automigrate ops_device: %v", err)
	}
	dev := ops.OpsDevice{Name: "Dev-1", Hostname: "host-1", DepartmentID: 10, LocationID: 25}
	if err := gdb.Create(&dev).Error; err != nil {
		t.Fatalf("create device: %v", err)
	}

	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("storage: %v", err)
	}
	sender := &fakeSender{online: map[uint64]bool{}}
	svc, err := NewService(gdb, store, sender)
	if err != nil {
		t.Fatalf("new service: %v", err)
	}

	ctx := context.Background()
	// 1. Offline send queues message, then online flush delivers it.
	att, err := svc.SaveAttachment(ctx, dev.ID, SenderAdmin, 1, bytes.NewBufferString("pngbytes"), "shot.png", "image/png")
	if err != nil {
		t.Fatalf("save attachment: %v", err)
	}
	sent, err := svc.SendAdminMessages(ctx, SendAdminInput{
		DeviceIDs:    []uint64{dev.ID},
		Content:      "请查看截图",
		Level:        LevelUrgent,
		RequireAck:   true,
		AttachmentID: att.ID,
		ActorID:      1,
		ActorName:    "admin",
	})
	if err != nil || len(sent) != 1 || sent[0].DeliveryState != DeliveryQueued {
		t.Fatalf("expected 1 queued message, got %+v err=%v", sent, err)
	}

	sender.online[dev.ID] = true
	svc.FlushQueuedForDevice(ctx, dev.ID)
	if len(sender.sent) != 1 || sender.sent[0].frame.Type != agentproto.FrameChatPush {
		t.Fatalf("expected queued message flushed on connect, got %+v", sender.sent)
	}

	// A successful transport write must leave the message queued until the
	// client confirms that it has been persisted.
	queued, err := svc.ListMessages(ctx, dev.ID, 0, 50)
	if err != nil || len(queued) != 1 || queued[0].DeliveryState != DeliveryQueued {
		t.Fatalf("message marked delivered before client acknowledgement: %+v, %v", queued, err)
	}

	// 2. Client acks message.
	ackPayload, _ := json.Marshal(map[string]interface{}{"messageId": sent[0].ID, "state": DeliveryAcked})
	svc.HandleAgentFrame(ctx, dev.ID, agentproto.Frame{Type: agentproto.FrameChatAck, Payload: ackPayload})

	// A delayed duplicate delivery receipt cannot revert an explicit acknowledgement.
	deliveredPayload, _ := json.Marshal(map[string]interface{}{"messageId": sent[0].ID, "state": DeliveryDelivered})
	svc.HandleAgentFrame(ctx, dev.ID, agentproto.Frame{Type: agentproto.FrameChatAck, Payload: deliveredPayload})

	// 3. Client sends support request -> admin accepts -> client receives status.
	reqPayload, _ := json.Marshal(map[string]string{"kind": SupportKindDesktop, "urgency": LevelUrgent, "note": "无法打印"})
	svc.HandleAgentFrame(ctx, dev.ID, agentproto.Frame{Type: agentproto.FrameSupportRequest, Payload: reqPayload})

	convs, err := svc.ListConversations(ctx, []int64{10})
	if err != nil || len(convs) != 1 || convs[0].PendingSupportCount != 1 || convs[0].UnreadCount != 1 || convs[0].LocationID != dev.LocationID {
		t.Fatalf("unexpected conversation summary: %+v err=%v", convs, err)
	}
	msgs, err := svc.ListMessages(ctx, dev.ID, 0, 50)
	if err != nil || len(msgs) != 2 || msgs[0].DeliveryState != DeliveryAcked || msgs[1].SupportStatus != SupportPending {
		t.Fatalf("unexpected messages: %+v err=%v", msgs, err)
	}

	handled, err := svc.HandleSupportAction(ctx, dev.ID, msgs[1].ID, "accept", "", 1, "admin")
	if err != nil || handled.SupportStatus != SupportAccepted {
		t.Fatalf("expected accepted support request, got %+v err=%v", handled, err)
	}

	// 4. Clear conversation deletes messages & attachment files and notifies client.
	if err := svc.ClearDeviceConversation(ctx, dev.ID, 10, "admin"); err != nil {
		t.Fatalf("clear conversation: %v", err)
	}
	after, _ := svc.ListMessages(ctx, dev.ID, 0, 50)
	if len(after) != 0 {
		t.Fatalf("expected 0 messages after clear, got %d", len(after))
	}
	if _, _, err := svc.GetAttachment(ctx, att.ID); err == nil {
		t.Fatalf("expected attachment to be deleted on clear")
	}
}
