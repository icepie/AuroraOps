package state

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gofrs/flock"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

const (
	StateSchemaVersion    = 1
	MaxOfflineDiagnostics = 500
	MaxLocalChatMessages  = 200
	MaxPasswordFailures   = 5
	PasswordLockDuration  = 5 * time.Minute
)

type ChatAttachment struct {
	ID        uint64 `json:"id"`
	FileName  string `json:"fileName"`
	MimeType  string `json:"mimeType"`
	SizeBytes int64  `json:"sizeBytes"`
	IsImage   bool   `json:"isImage"`
	ClientURL string `json:"clientUrl,omitempty"`
}

type ChatMessage struct {
	ID            uint64          `json:"id"`
	Direction     string          `json:"direction"`
	MsgType       string          `json:"msgType"`
	SenderType    string          `json:"senderType"`
	SenderName    string          `json:"senderName"`
	Content       string          `json:"content"`
	Level         string          `json:"level"`
	RequireAck    bool            `json:"requireAck"`
	DeliveryState string          `json:"deliveryState"`
	Attachment    *ChatAttachment `json:"attachment,omitempty"`
	SupportStatus string          `json:"supportStatus,omitempty"`
	SupportKind   string          `json:"supportKind,omitempty"`
	HandlerName   string          `json:"handlerName,omitempty"`
	RejectReason  string          `json:"rejectReason,omitempty"`
	CreatedAt     string          `json:"createdAt"`
}

var (
	ErrCorruptState         = errors.New("persisted machine state is corrupt; refusing to generate a temporary identity")
	ErrDevicePasswordNotSet = errors.New("device password is not set")
	ErrDevicePasswordWrong  = errors.New("device password verification failed")
	ErrPasswordRateLimited  = errors.New("too many failed device password attempts; try again later")
)

type DiagnosticEvent struct {
	EventID    string         `json:"eventId"`
	Level      string         `json:"level"`
	Category   string         `json:"category"`
	Message    string         `json:"message"`
	Metadata   map[string]any `json:"metadata,omitempty"`
	OccurredAt string         `json:"occurredAt"`
}

// MachineState is stored strictly in the service-owned state directory (0600).
// Credentials and password hashes are NEVER exposed over local IPC.
type MachineState struct {
	SchemaVersion      int               `json:"schemaVersion"`
	DeviceUUID         string            `json:"deviceUuid"`
	ServerURL          string            `json:"serverUrl,omitempty"`
	CACertPath         string            `json:"caCertPath,omitempty"`
	Enrolled           bool              `json:"enrolled"`
	BindingState       string            `json:"bindingState"` // "unregistered" | "enrolled" | "conflict" | "revoked"
	DeviceID           uint64            `json:"deviceId,omitempty"`
	DeviceName         string            `json:"deviceName,omitempty"`
	Location           string            `json:"location,omitempty"`
	ProfileVersion     int               `json:"profileVersion,omitempty"`
	ProfileValues      map[string]any    `json:"profileValues,omitempty"`
	DeviceCredential   string            `json:"deviceCredential,omitempty"`
	DevicePasswordHash string            `json:"devicePasswordHash,omitempty"`
	LastError          string            `json:"lastError,omitempty"`
	LastDiagUploadAt   string            `json:"lastDiagUploadAt,omitempty"`
	PendingDiagnostics []DiagnosticEvent `json:"pendingDiagnostics,omitempty"`
	ChatMessages       []ChatMessage     `json:"chatMessages,omitempty"`
	ChatUnreadCount    int               `json:"chatUnreadCount,omitempty"`
	UpdatedAt          string            `json:"updatedAt"`
}

// PublicStatus is the safe view returned over IPC to GUI processes.
type PublicStatus struct {
	DeviceUUID          string         `json:"deviceUuid"`
	ServerURL           string         `json:"serverUrl"`
	CACertPath          string         `json:"caCertPath"`
	Enrolled            bool           `json:"enrolled"`
	BindingState        string         `json:"bindingState"`
	Online              bool           `json:"online"`
	ManagementConnected bool           `json:"managementConnected"`
	Transport           string         `json:"transport,omitempty"`
	UDPAvailable        bool           `json:"udpAvailable"`
	DeviceID            uint64         `json:"deviceId"`
	DeviceName          string         `json:"deviceName"`
	Location            string         `json:"location"`
	ProfileVersion      int            `json:"profileVersion"`
	ProfileValues       map[string]any `json:"profileValues"`
	HasDevicePassword   bool           `json:"hasDevicePassword"`
	LastError           string         `json:"lastError"`
	LastDiagUploadAt    string         `json:"lastDiagUploadAt"`
	PendingDiagCount    int            `json:"pendingDiagCount"`
	Core                string         `json:"core"`
	GUI                 string         `json:"gui"`
}

type Store struct {
	chatChanged  chan struct{}
	stateChanged chan struct{}
	dir          string
	statePath    string
	lockPath     string
	mu           sync.Mutex
	state        MachineState
	failCount    int
	lockedTill   time.Time
}

// Open loads or atomically initializes the persistent machine state.
// Concurrent first starts serialize via flock so exactly one UUIDv4 wins.
// Corrupted state files fail loudly instead of silently generating a temporary ID.
func Open(dir string) (*Store, error) {
	if strings.TrimSpace(dir) == "" {
		return nil, errors.New("state directory is required")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create state dir: %w", err)
	}
	s := &Store{
		dir:       dir,
		statePath: filepath.Join(dir, "machine-state.json"),
		lockPath:  filepath.Join(dir, "machine-state.lock"),
	}
	fl := flock.New(s.lockPath)
	if err := fl.Lock(); err != nil {
		return nil, fmt.Errorf("lock machine state: %w", err)
	}
	defer func() { _ = fl.Unlock() }()

	raw, err := os.ReadFile(s.statePath)
	if errors.Is(err, os.ErrNotExist) {
		id, err := newStrictUUIDv4()
		if err != nil {
			return nil, fmt.Errorf("generate RFC 9562 UUIDv4: %w", err)
		}
		s.state = MachineState{
			SchemaVersion: StateSchemaVersion,
			DeviceUUID:    id,
			BindingState:  "unregistered",
			ProfileValues: map[string]any{},
			UpdatedAt:     time.Now().UTC().Format(time.RFC3339),
		}
		if err := s.writeLocked(); err != nil {
			return nil, err
		}
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read machine state: %w", err)
	}
	var loaded MachineState
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrCorruptState, err)
	}
	if err := validateUUIDv4(loaded.DeviceUUID); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrCorruptState, err)
	}
	if loaded.SchemaVersion != StateSchemaVersion {
		return nil, fmt.Errorf("%w: unsupported schema version %d", ErrCorruptState, loaded.SchemaVersion)
	}
	if loaded.BindingState == "" {
		if loaded.Enrolled {
			loaded.BindingState = "enrolled"
		} else {
			loaded.BindingState = "unregistered"
		}
	}
	if loaded.ProfileValues == nil {
		loaded.ProfileValues = map[string]any{}
	}
	s.state = loaded
	return s, nil
}

func newStrictUUIDv4() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40 // RFC 9562 version 4
	b[8] = (b[8] & 0x3f) | 0x80 // RFC 9562 variant 10xx
	u, err := uuid.FromBytes(b[:])
	if err != nil {
		return "", err
	}
	if u.Version() != 4 || u.Variant() != uuid.RFC4122 {
		return "", errors.New("generated UUID failed RFC 9562 v4 invariant")
	}
	return u.String(), nil
}

func validateUUIDv4(raw string) error {
	u, err := uuid.Parse(strings.TrimSpace(raw))
	if err != nil {
		return err
	}
	if u.Version() != 4 || u.Variant() != uuid.RFC4122 {
		return errors.New("not an RFC 9562 UUIDv4")
	}
	return nil
}

func (s *Store) StateChanged() <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stateChanged == nil {
		s.stateChanged = make(chan struct{})
	}
	return s.stateChanged
}

func (s *Store) NotifyStateChanged() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.signalStateLocked()
}

func (s *Store) signalStateLocked() {
	if s.stateChanged != nil {
		close(s.stateChanged)
		s.stateChanged = nil
	}
}

func (s *Store) writeLocked() error {
	if err := s.persistLocked(); err != nil {
		return err
	}
	s.signalStateLocked()
	return nil
}

func (s *Store) persistLocked() error {
	s.state.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(s.dir, ".machine-state-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := f.Name()
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return os.Rename(tmpPath, s.statePath)
}

func (s *Store) Snapshot() MachineState {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := s.state
	cp.ProfileValues = make(map[string]any, len(s.state.ProfileValues))
	for k, v := range s.state.ProfileValues {
		cp.ProfileValues[k] = v
	}
	cp.PendingDiagnostics = append([]DiagnosticEvent(nil), s.state.PendingDiagnostics...)
	return cp
}

func (s *Store) PublicStatus(coreName, guiName string) PublicStatus {
	st := s.Snapshot()
	return PublicStatus{
		DeviceUUID:          st.DeviceUUID,
		ServerURL:           st.ServerURL,
		CACertPath:          st.CACertPath,
		Enrolled:            st.Enrolled,
		BindingState:        st.BindingState,
		Online:              false, // Never forged from enrollment alone
		ManagementConnected: false,
		UDPAvailable:        false,
		DeviceID:            st.DeviceID,
		DeviceName:          st.DeviceName,
		Location:            st.Location,
		ProfileVersion:      st.ProfileVersion,
		ProfileValues:       st.ProfileValues,
		HasDevicePassword:   st.DevicePasswordHash != "",
		LastError:           st.LastError,
		LastDiagUploadAt:    st.LastDiagUploadAt,
		PendingDiagCount:    len(st.PendingDiagnostics),
		Core:                coreName,
		GUI:                 guiName,
	}
}

func (s *Store) SetDevicePassword(plain string) error {
	plain = strings.TrimSpace(plain)
	if len(plain) < 6 {
		return errors.New("device password must be at least 6 characters")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(plain), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.DevicePasswordHash = string(hash)
	s.failCount = 0
	s.lockedTill = time.Time{}
	return s.writeLocked()
}

func (s *Store) VerifyDevicePassword(plain string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.DevicePasswordHash == "" {
		return ErrDevicePasswordNotSet
	}
	now := time.Now()
	if now.Before(s.lockedTill) {
		return ErrPasswordRateLimited
	}
	if err := bcrypt.CompareHashAndPassword([]byte(s.state.DevicePasswordHash), []byte(plain)); err != nil {
		s.failCount++
		if s.failCount >= MaxPasswordFailures {
			s.lockedTill = now.Add(PasswordLockDuration)
		}
		return ErrDevicePasswordWrong
	}
	s.failCount = 0
	s.lockedTill = time.Time{}
	return nil
}

// ChangeDevicePassword verifies oldPlain with rate limiting, validates newPlain
// against confirmPlain, and atomically persists the new bcrypt hash without
// modifying registration state, UUID, or management credentials.
func (s *Store) ChangeDevicePassword(oldPlain, newPlain, confirmPlain string) error {
	if newPlain != confirmPlain {
		return errors.New("new password and confirmation do not match")
	}
	trimmedNew := strings.TrimSpace(newPlain)
	if len(trimmedNew) < 6 {
		return errors.New("new device password must be at least 6 characters")
	}
	if oldPlain == newPlain {
		return errors.New("new device password must differ from current password")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.DevicePasswordHash == "" {
		return ErrDevicePasswordNotSet
	}
	now := time.Now()
	if now.Before(s.lockedTill) {
		return ErrPasswordRateLimited
	}
	if err := bcrypt.CompareHashAndPassword([]byte(s.state.DevicePasswordHash), []byte(oldPlain)); err != nil {
		s.failCount++
		if s.failCount >= MaxPasswordFailures {
			s.lockedTill = now.Add(PasswordLockDuration)
		}
		return ErrDevicePasswordWrong
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPlain), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	s.state.DevicePasswordHash = string(hash)
	s.failCount = 0
	s.lockedTill = time.Time{}
	return s.writeLocked()
}

func (s *Store) SaveEnrollment(serverURL, caCertPath string, deviceID uint64, deviceName, location, bindingState string, profileVersion int, profileValues map[string]any, credential, devicePassword string) error {
	if len(strings.TrimSpace(devicePassword)) < 6 {
		return errors.New("device password must be at least 6 characters")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(devicePassword), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.ServerURL = strings.TrimSpace(serverURL)
	s.state.CACertPath = strings.TrimSpace(caCertPath)
	s.state.Enrolled = true
	s.state.BindingState = bindingState
	s.state.DeviceID = deviceID
	s.state.DeviceName = deviceName
	s.state.Location = location
	s.state.ProfileVersion = profileVersion
	s.state.ProfileValues = profileValues
	s.state.DeviceCredential = credential
	s.state.DevicePasswordHash = string(hash)
	s.state.LastError = ""
	s.failCount = 0
	s.lockedTill = time.Time{}
	return s.writeLocked()
}

func (s *Store) UpdateProfile(deviceName, location, bindingState string, profileVersion int, profileValues map[string]any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.DeviceName = deviceName
	s.state.Location = location
	if bindingState != "" {
		s.state.BindingState = bindingState
	}
	s.state.ProfileVersion = profileVersion
	s.state.ProfileValues = profileValues
	s.state.LastError = ""
	return s.writeLocked()
}

func (s *Store) ResetEnrollment() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.ServerURL = ""
	s.state.CACertPath = ""
	s.state.Enrolled = false
	s.state.BindingState = "unregistered"
	s.state.DeviceID = 0
	s.state.DeviceName = ""
	s.state.Location = ""
	s.state.ProfileVersion = 0
	s.state.ProfileValues = map[string]any{}
	s.state.DeviceCredential = ""
	s.state.DevicePasswordHash = ""
	s.state.LastError = ""
	s.failCount = 0
	s.lockedTill = time.Time{}
	return s.writeLocked()
}

func (s *Store) RecordError(msg string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.LastError = strings.TrimSpace(msg)
	return s.writeLocked()
}

func (s *Store) EnqueueDiagnostic(level, category, message string, metadata map[string]any) (DiagnosticEvent, error) {
	ev := DiagnosticEvent{
		EventID:    "evt_" + uuid.NewString(),
		Level:      strings.ToLower(strings.TrimSpace(level)),
		Category:   strings.TrimSpace(category),
		Message:    strings.TrimSpace(message),
		Metadata:   metadata,
		OccurredAt: time.Now().UTC().Format(time.RFC3339),
	}
	if ev.Level == "" {
		ev.Level = "info"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.PendingDiagnostics = append(s.state.PendingDiagnostics, ev)
	if len(s.state.PendingDiagnostics) > MaxOfflineDiagnostics {
		s.state.PendingDiagnostics = s.state.PendingDiagnostics[len(s.state.PendingDiagnostics)-MaxOfflineDiagnostics:]
	}
	if err := s.writeLocked(); err != nil {
		return DiagnosticEvent{}, err
	}
	return ev, nil
}

func (s *Store) AckDiagnostics(ackedIDs []string) error {
	if len(ackedIDs) == 0 {
		return nil
	}
	acked := make(map[string]struct{}, len(ackedIDs))
	for _, id := range ackedIDs {
		acked[id] = struct{}{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	remaining := make([]DiagnosticEvent, 0, len(s.state.PendingDiagnostics))
	for _, ev := range s.state.PendingDiagnostics {
		if _, ok := acked[ev.EventID]; !ok {
			remaining = append(remaining, ev)
		}
	}
	previousQueue, previousLast, previousUpdated := s.state.PendingDiagnostics, s.state.LastDiagUploadAt, s.state.UpdatedAt
	s.state.PendingDiagnostics = remaining
	s.state.LastDiagUploadAt = time.Now().UTC().Format(time.RFC3339)
	if err := s.writeLocked(); err != nil {
		s.state.PendingDiagnostics, s.state.LastDiagUploadAt, s.state.UpdatedAt = previousQueue, previousLast, previousUpdated
		return err
	}
	return nil
}

// ChatChanged returns a signal that closes after the next persisted chat change.
func (s *Store) ChatChanged() <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.chatChanged == nil {
		s.chatChanged = make(chan struct{})
	}
	return s.chatChanged
}

func (s *Store) writeChatLocked() error {
	if err := s.persistLocked(); err != nil {
		return err
	}
	if s.chatChanged != nil {
		close(s.chatChanged)
		s.chatChanged = nil
	}
	return nil
}

func (s *Store) ChatSnapshot() ([]ChatMessage, int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	msgs := make([]ChatMessage, len(s.state.ChatMessages))
	copy(msgs, s.state.ChatMessages)
	return msgs, s.state.ChatUnreadCount
}

func (s *Store) AppendChatMessage(msg ChatMessage, incrementUnread bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if msg.ID > 0 {
		for i := range s.state.ChatMessages {
			if s.state.ChatMessages[i].ID == msg.ID {
				previous := s.state.ChatMessages[i]
				if previous.DeliveryState == "acked" || previous.DeliveryState == "read" {
					msg.DeliveryState = previous.DeliveryState
				}
				s.state.ChatMessages[i] = msg
				return s.writeChatLocked()
			}
		}
	}
	s.state.ChatMessages = append(s.state.ChatMessages, msg)
	if len(s.state.ChatMessages) > MaxLocalChatMessages {
		s.state.ChatMessages = s.state.ChatMessages[len(s.state.ChatMessages)-MaxLocalChatMessages:]
	}
	if incrementUnread {
		s.state.ChatUnreadCount++
	}
	return s.writeChatLocked()
}

func (s *Store) UpdateSupportStatus(msgID uint64, status, handlerName, rejectReason string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.state.ChatMessages {
		m := &s.state.ChatMessages[i]
		if (msgID > 0 && m.ID == msgID) || (msgID == 0 && m.MsgType == "support_request" && m.SupportStatus == "pending") {
			m.SupportStatus = status
			if handlerName != "" {
				m.HandlerName = handlerName
			}
			if rejectReason != "" {
				m.RejectReason = rejectReason
			}
		}
	}
	return s.writeChatLocked()
}

func (s *Store) MarkChatAcked(msgID uint64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.state.ChatMessages {
		m := &s.state.ChatMessages[i]
		if m.ID == msgID && m.Direction == "s2c" && m.DeliveryState != "acked" && m.DeliveryState != "read" {
			m.DeliveryState = "acked"
			if s.state.ChatUnreadCount > 0 {
				s.state.ChatUnreadCount--
			}
			break
		}
	}
	return s.writeChatLocked()
}

func (s *Store) ClearLocalChat() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.ChatMessages = nil
	s.state.ChatUnreadCount = 0
	return s.writeChatLocked()
}
