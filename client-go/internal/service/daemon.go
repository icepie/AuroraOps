package service

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"auroraops-client/internal/agent"
	"auroraops-client/internal/agentproto"
	"auroraops-client/internal/desktop"
	"auroraops-client/internal/discovery"
	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/inventory"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/state"
	"github.com/shirou/gopsutil/v4/host"
)

type Config struct {
	StateDir              string
	IPCAddr               string
	CACertPath            string
	Version               string
	CoreName              string
	GUIName               string
	AccessPolicy          ipc.AccessPolicy
	linuxSystemMode       bool
	ApprovedMachineOrigin string // nonempty only for an explicitly configured privileged service
	DisableDiscovery      bool   // true only in isolated unit tests
}

type NearbyServer struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ServerURL string `json:"serverUrl"`
	OrgName   string `json:"orgName,omitempty"`
	Verified  bool   `json:"verified"`
}

type NearbyServersResult struct {
	Status     string         `json:"status"` // "ready" | "unavailable" | "error"
	Reason     string         `json:"reason,omitempty"`
	Candidates []NearbyServer `json:"candidates"`
}

type Daemon struct {
	cfg        Config
	store      *state.Store
	ipc        *ipc.Server
	channel    *agent.Channel
	enrollment sync.Mutex
	invCh      chan string
}

func New(cfg Config) (*Daemon, error) {
	if cfg.CoreName == "" {
		cfg.CoreName = "go"
	}
	if cfg.GUIName == "" {
		cfg.GUIName = "mygo"
	}
	if cfg.Version == "" {
		cfg.Version = "0.2.5"
	}
	if cfg.IPCAddr == "" {
		cfg.IPCAddr = ipc.DefaultAddress()
	}
	if cfg.ApprovedMachineOrigin != "" {
		origin, err := MachineHTTPSOrigin(cfg.ApprovedMachineOrigin)
		if err != nil {
			return nil, err
		}
		if cfg.CACertPath != "" {
			return nil, errors.New("machine service uses the operating system trust store")
		}
		cfg.ApprovedMachineOrigin = origin
	}
	store, err := state.Open(cfg.StateDir)
	if err != nil {
		return nil, err
	}
	d := &Daemon{
		cfg:   cfg,
		store: store,
		invCh: make(chan string, 4),
	}
	termMgr := agent.NewTerminalManager()
	deskMgr := agent.NewDesktopManager()
	d.channel = agent.NewChannel(agent.ChannelConfig{
		Store:       store,
		OnConnected: func() { d.scheduleInventoryReport("connect") },
		OnTermFrame: termMgr.HandleFrame,
		OnFileRPC:   agent.HandleFileRPC,
		OnDeskFrame: deskMgr.HandleFrame,
	})
	d.ipc = ipc.NewServer(cfg.IPCAddr, cfg.AccessPolicy, d.handleIPC)
	d.ipc.SetEventSubscription(d.store.ChatChanged, d.store.StateChanged)
	return d, nil
}

func (d *Daemon) Store() *state.Store { return d.store }
func (d *Daemon) IPCAddr() string     { return d.cfg.IPCAddr }

func (d *Daemon) publicStatus() state.PublicStatus {
	st := d.store.PublicStatus(d.cfg.CoreName, d.cfg.GUIName)
	if st.Enrolled && d.channel != nil && d.channel.Connected() {
		st.Online = true
		st.ManagementConnected = true
		st.Transport = d.channel.Transport()
	}
	return st
}

func (d *Daemon) Run(ctx context.Context) error {
	return d.RunReady(ctx, nil)
}

func (d *Daemon) RunReady(ctx context.Context, ready func()) error {
	if d.channel != nil {
		go d.channel.Run(ctx)
		go desktop.RunWeylusX264Tunnel(ctx, d.store)
	}
	if !d.cfg.DisableDiscovery {
		go func() {
			_ = discovery.ServeClientResponder(
				ctx,
				discovery.DefaultClientPort,
				func() discovery.ClientInfo {
					st := d.store.Snapshot()
					return discovery.ClientInfo{
						DeviceUUID:    st.DeviceUUID,
						DeviceName:    st.DeviceName,
						Enrolled:      st.Enrolled,
						ServerURL:     st.ServerURL,
						ClientVersion: d.cfg.Version,
					}
				},
				d.handleAdoptInvite,
			)
		}()
	}
	go d.inventoryLoop(ctx)
	return d.ipc.ServeReady(ctx, ready)
}

func (d *Daemon) handleAdoptInvite(ctx context.Context, req discovery.AdoptRequest) (uint64, error) {
	d.enrollment.Lock()
	defer d.enrollment.Unlock()

	st := d.store.Snapshot()
	if st.Enrolled {
		return st.DeviceID, errors.New("终端已完成登记，无法重复纳管")
	}
	serverURL := strings.TrimSpace(req.ServerURL)
	token := strings.TrimSpace(req.EnrollmentToken)
	if serverURL == "" || token == "" {
		return 0, errors.New("纳管邀请缺少服务端地址或令牌")
	}
	cli, err := d.newEndpointClient(serverURL, "")
	if err != nil {
		return 0, err
	}
	sysInfo := collectHostSummary(d.cfg.linuxSystemMode)
	devName := strings.TrimSpace(req.DeviceName)
	if devName == "" {
		devName = sysInfo.Hostname
	}
	regRes, err := cli.Register(ctx, enrollclient.RegisterRequest{
		EnrollmentToken: token,
		DeviceUUID:      st.DeviceUUID,
		DeviceName:      devName,
		Hostname:        sysInfo.Hostname,
		IP:              sysInfo.IP,
		MacAddress:      sysInfo.MAC,
		OsName:          sysInfo.OSName,
		Architecture:    runtime.GOARCH,
		KernelVersion:   sysInfo.Kernel,
		ClientVersion:   d.cfg.Version,
		ClientCore:      d.cfg.CoreName,
		ClientGUI:       d.cfg.GUIName,
	})
	if err != nil {
		return 0, err
	}
	pwdBytes := make([]byte, 8)
	_, _ = rand.Read(pwdBytes)
	localPwd := "AO-" + hex.EncodeToString(pwdBytes)
	location := ""
	if regRes.Location != nil {
		location = *regRes.Location
	}
	if err := d.store.SaveEnrollment(
		serverURL, d.resolveCA(""),
		regRes.DeviceID, devName, location,
		regRes.BindingState, regRes.ProfileVersion, regRes.ProfileValues,
		regRes.DeviceCredential, localPwd,
	); err != nil {
		return 0, err
	}
	_, _ = d.store.EnqueueDiagnostic("info", "enroll", fmt.Sprintf("device adopted via LAN scan as #%d (%s)", regRes.DeviceID, devName), map[string]any{
		"serverUrl": serverURL,
	})
	if d.channel != nil {
		d.channel.NotifyStateChanged()
	}
	d.scheduleInventoryReport("lan_adopt")
	return regRes.DeviceID, nil
}

func (d *Daemon) scheduleInventoryReport(trigger string) {
	if d.invCh == nil {
		return
	}
	select {
	case d.invCh <- trigger:
	default:
	}
}

func (d *Daemon) inventoryLoop(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Minute)
	defer ticker.Stop()

	for {
		var trigger string
		select {
		case <-ctx.Done():
			return
		case trigger = <-d.invCh:
			// Brief coalesce delay so enrollment/channel startup settles cleanly.
			select {
			case <-ctx.Done():
				return
			case <-time.After(1500 * time.Millisecond):
			}
		case <-ticker.C:
			trigger = "periodic"
		}
		d.reportInventoryBackground(ctx, trigger)
	}
}

func (d *Daemon) reportInventoryBackground(ctx context.Context, trigger string) {
	st := d.store.Snapshot()
	if !st.Enrolled || strings.TrimSpace(st.ServerURL) == "" || strings.TrimSpace(st.DeviceCredential) == "" {
		return
	}
	cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath)
	if err != nil {
		return
	}
	reportCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	snap := inventory.Collect(inventory.CollectOptions{
		Trigger:       trigger,
		ClientCore:    d.cfg.CoreName,
		ClientGUI:     d.cfg.GUIName,
		ClientVersion: d.cfg.Version,
	})
	_, _ = cli.UploadInventory(reportCtx, st.DeviceUUID, st.DeviceCredential, snap)

	// Silently flush pending offline diagnostics while connected.
	if len(st.PendingDiagnostics) > 0 {
		_, _ = flushDiagnosticBatches(st.PendingDiagnostics, func(batch []state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) {
			return cli.UploadDiagnostics(reportCtx, st.DeviceUUID, st.DeviceCredential, batch)
		}, d.store.AckDiagnostics)
	}
}

type ProbeParams struct {
	ServerURL  string `json:"serverUrl"`
	CACertPath string `json:"caCertPath,omitempty"`
}

type FetchSchemaParams struct {
	ServerURL       string `json:"serverUrl"`
	CACertPath      string `json:"caCertPath,omitempty"`
	EnrollmentToken string `json:"enrollmentToken"`
}

type StageImageParams struct {
	ServerURL       string `json:"serverUrl,omitempty"`
	CACertPath      string `json:"caCertPath,omitempty"`
	EnrollmentToken string `json:"enrollmentToken,omitempty"`
	DevicePassword  string `json:"devicePassword,omitempty"`
	FieldKey        string `json:"fieldKey"`
	FilePath        string `json:"filePath"`
}

type EnrollParams struct {
	LocationID      uint64         `json:"locationId,omitempty"`
	ServerURL       string         `json:"serverUrl"`
	CACertPath      string         `json:"caCertPath,omitempty"`
	EnrollmentToken string         `json:"enrollmentToken"`
	DeviceName      string         `json:"deviceName"`
	Location        string         `json:"location"`
	DevicePassword  string         `json:"devicePassword"`
	ProfileValues   map[string]any `json:"profileValues"`
}

type UpdateProfileParams struct {
	DevicePassword  string         `json:"devicePassword"`
	DeviceName      string         `json:"deviceName"`
	LocationID      *uint64        `json:"locationId,omitempty"`
	Location        string         `json:"location"`
	ExpectedVersion int            `json:"expectedVersion"`
	ProfileValues   map[string]any `json:"profileValues"`
}

type UnregisterParams struct {
	DevicePassword string `json:"devicePassword"`
}

type ChangeDevicePasswordParams struct {
	OldPassword     string `json:"oldPassword"`
	NewPassword     string `json:"newPassword"`
	ConfirmPassword string `json:"confirmPassword"`
}

type DiagnosticsSnapshot struct {
	LastError        string                  `json:"lastError"`
	LastDiagUploadAt string                  `json:"lastDiagUploadAt"`
	PendingCount     int                     `json:"pendingCount"`
	PendingEvents    []state.DiagnosticEvent `json:"pendingEvents"`
}

func (d *Daemon) handleIPC(ctx context.Context, _ ipc.CallerIdentity, req ipc.Request) ipc.Response {
	switch req.Method {
	case ipc.MethodGetCapabilities:
		writes := []string{
			ipc.MethodProbeServer, ipc.MethodFetchSchema,
			ipc.MethodEnroll, ipc.MethodFetchProfile, ipc.MethodUpdateProfile,
			ipc.MethodChangeDevicePassword, ipc.MethodUnregister, ipc.MethodFlushDiagnostics, ipc.MethodReportInventory,
			ipc.MethodChatHistory, ipc.MethodChatSend, ipc.MethodChatUpload, ipc.MethodChatDownload, ipc.MethodChatAck,
			ipc.MethodChatClearLocal, ipc.MethodSupportRequest, ipc.MethodSupportCancel,
		}
		if d.cfg.ApprovedMachineOrigin == "" && !d.cfg.linuxSystemMode {
			writes = append(writes, ipc.MethodStageImage)
		}
		return ipc.OKResult(ipc.Capabilities{
			ProtocolVersion: ipc.ProtocolVersion,
			Core:            d.cfg.CoreName,
			GUI:             d.cfg.GUIName,
			Version:         d.cfg.Version,
			Transport:       ipc.TransportName,
			ReadMethods:     []string{ipc.MethodGetCapabilities, ipc.MethodGetStatus, ipc.MethodGetDiagnostics, ipc.MethodListNearbyServers, ipc.MethodSubscribeEvents},
			WriteMethods:    writes,
		})

	case ipc.MethodGetStatus:
		return ipc.OKResult(d.publicStatus())

	case ipc.MethodGetDiagnostics:
		st := d.store.Snapshot()
		return ipc.OKResult(DiagnosticsSnapshot{
			LastError:        st.LastError,
			LastDiagUploadAt: st.LastDiagUploadAt,
			PendingCount:     len(st.PendingDiagnostics),
			PendingEvents:    st.PendingDiagnostics,
		})

	case ipc.MethodListNearbyServers:
		return d.handleListNearbyServers(ctx)

	case ipc.MethodProbeServer:
		var p ProbeParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ipc.ErrResponse("bad_params", err.Error())
		}
		cli, err := d.newEndpointClient(p.ServerURL, p.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		info, err := cli.ProbeServer(ctx)
		if err != nil {
			_ = d.store.RecordError(err.Error())
			_, _ = d.store.EnqueueDiagnostic("warn", "connect", "server probe failed: "+err.Error(), map[string]any{"serverUrl": p.ServerURL})
			return ipc.ErrResponse(classifyConnectError(err), err.Error())
		}
		return ipc.OKResult(info)

	case ipc.MethodFetchSchema:
		var p FetchSchemaParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ipc.ErrResponse("bad_params", err.Error())
		}
		cli, err := d.newEndpointClient(p.ServerURL, p.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		schema, err := cli.FetchSchema(ctx, p.EnrollmentToken)
		if err != nil {
			_ = d.store.RecordError(err.Error())
			return ipc.ErrResponse(classifySchemaError(err), err.Error())
		}
		return ipc.OKResult(schema)

	case ipc.MethodStageImage:
		if d.cfg.ApprovedMachineOrigin != "" || d.cfg.linuxSystemMode {
			return ipc.ErrResponse("image_staging_unavailable", "machine service cannot open image paths supplied by the desktop client")
		}
		var p StageImageParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ipc.ErrResponse("bad_params", err.Error())
		}
		st := d.store.Snapshot()
		serverURL := strings.TrimSpace(p.ServerURL)
		if serverURL == "" {
			serverURL = st.ServerURL
		}
		caPath := d.resolveCA(p.CACertPath)
		if caPath == "" {
			caPath = st.CACertPath
		}
		cli, err := enrollclient.New(serverURL, caPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		deviceUUID := ""
		deviceCred := ""
		if strings.TrimSpace(p.EnrollmentToken) == "" && st.Enrolled {
			if err := d.store.VerifyDevicePassword(p.DevicePassword); err != nil {
				return ipc.ErrResponse("device_password_invalid", err.Error())
			}
			deviceUUID = st.DeviceUUID
			deviceCred = st.DeviceCredential
		}
		res, err := cli.StageImage(ctx, p.EnrollmentToken, deviceUUID, deviceCred, p.FieldKey, p.FilePath)
		if err != nil {
			_ = d.store.RecordError(err.Error())
			return ipc.ErrResponse("image_stage_failed", err.Error())
		}
		return ipc.OKResult(res)

	case ipc.MethodEnroll:
		d.enrollment.Lock()
		defer d.enrollment.Unlock()
		if d.cfg.ApprovedMachineOrigin != "" || d.cfg.linuxSystemMode {
			if d.store.Snapshot().Enrolled {
				return ipc.ErrResponse("already_enrolled", "machine service must be reprovisioned by its administrator")
			}
		}
		var p EnrollParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ipc.ErrResponse("bad_params", err.Error())
		}
		if len(strings.TrimSpace(p.DevicePassword)) < 6 {
			return ipc.ErrResponse("weak_password", "device password must be at least 6 characters")
		}
		caPath := d.resolveCA(p.CACertPath)
		cli, err := d.newEndpointClient(p.ServerURL, p.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		st := d.store.Snapshot()
		sysInfo := collectHostSummary(d.cfg.linuxSystemMode)
		regRes, err := cli.Register(ctx, enrollclient.RegisterRequest{
			EnrollmentToken: p.EnrollmentToken,
			DeviceUUID:      st.DeviceUUID,
			DeviceName:      strings.TrimSpace(p.DeviceName),
			Location:        strings.TrimSpace(p.Location),
			LocationID:      p.LocationID,
			Hostname:        sysInfo.Hostname,
			IP:              sysInfo.IP,
			MacAddress:      sysInfo.MAC,
			OsName:          sysInfo.OSName,
			Architecture:    runtime.GOARCH,
			KernelVersion:   sysInfo.Kernel,
			ClientVersion:   d.cfg.Version,
			ClientCore:      d.cfg.CoreName,
			ClientGUI:       d.cfg.GUIName,
			ProfileValues:   p.ProfileValues,
		})
		if err != nil {
			_ = d.store.RecordError(err.Error())
			_, _ = d.store.EnqueueDiagnostic("error", "enroll", "device enrollment failed: "+err.Error(), map[string]any{"core": d.cfg.CoreName})
			return ipc.ErrResponse("enroll_failed", err.Error())
		}
		location := strings.TrimSpace(p.Location)
		if regRes.Location != nil {
			location = *regRes.Location
		}
		if err := d.store.SaveEnrollment(
			p.ServerURL, caPath,
			regRes.DeviceID, strings.TrimSpace(p.DeviceName), location,
			regRes.BindingState, regRes.ProfileVersion, regRes.ProfileValues,
			regRes.DeviceCredential, p.DevicePassword,
		); err != nil {
			return ipc.ErrResponse("state_save_failed", err.Error())
		}
		_, _ = d.store.EnqueueDiagnostic("info", "enroll", fmt.Sprintf("device enrolled as #%d (%s)", regRes.DeviceID, strings.TrimSpace(p.DeviceName)), map[string]any{
			"core": d.cfg.CoreName,
			"gui":  d.cfg.GUIName,
		})
		if d.channel != nil {
			d.channel.NotifyStateChanged()
		}
		d.scheduleInventoryReport("enroll")
		// Never return raw DeviceCredential over IPC!
		return ipc.OKResult(d.publicStatus())

	case ipc.MethodFetchProfile:
		st := d.store.Snapshot()
		if !st.Enrolled {
			return ipc.ErrResponse("not_enrolled", "device is not enrolled")
		}
		cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		prof, err := cli.GetProfile(ctx, st.DeviceUUID, st.DeviceCredential)
		if err != nil {
			_ = d.store.RecordError(err.Error())
			return ipc.ErrResponse("profile_fetch_failed", err.Error())
		}
		_ = d.store.UpdateProfile(prof.DeviceName, prof.Location, prof.BindingState, prof.ProfileVersion, prof.ProfileValues)
		return ipc.OKResult(prof)

	case ipc.MethodUpdateProfile:
		var p UpdateProfileParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ipc.ErrResponse("bad_params", err.Error())
		}
		st := d.store.Snapshot()
		if !st.Enrolled {
			return ipc.ErrResponse("not_enrolled", "device is not enrolled")
		}
		if err := d.store.VerifyDevicePassword(p.DevicePassword); err != nil {
			_, _ = d.store.EnqueueDiagnostic("warn", "auth", "local device password verification failed", nil)
			return ipc.ErrResponse("device_password_invalid", err.Error())
		}
		cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		prof, err := cli.UpdateProfile(ctx, st.DeviceUUID, st.DeviceCredential, enrollclient.UpdateProfileRequest{
			DeviceName:      strings.TrimSpace(p.DeviceName),
			LocationID:      p.LocationID,
			Location:        strings.TrimSpace(p.Location),
			ExpectedVersion: p.ExpectedVersion,
			ProfileValues:   p.ProfileValues,
		})
		if err != nil {
			_ = d.store.RecordError(err.Error())
			return ipc.ErrResponse("profile_update_failed", err.Error())
		}
		_ = d.store.UpdateProfile(prof.DeviceName, prof.Location, prof.BindingState, prof.ProfileVersion, prof.ProfileValues)
		_, _ = d.store.EnqueueDiagnostic("info", "profile", fmt.Sprintf("profile updated to v%d", prof.ProfileVersion), nil)
		return ipc.OKResult(prof)

	case ipc.MethodUnregister:
		var p UnregisterParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ipc.ErrResponse("bad_params", err.Error())
		}
		st := d.store.Snapshot()
		if !st.Enrolled {
			return ipc.ErrResponse("not_enrolled", "device is not enrolled")
		}
		if err := d.store.VerifyDevicePassword(p.DevicePassword); err != nil {
			return ipc.ErrResponse("device_password_invalid", err.Error())
		}
		if cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath); err == nil {
			_ = cli.Unregister(ctx, st.DeviceUUID, st.DeviceCredential)
		}
		if err := d.store.ResetEnrollment(); err != nil {
			return ipc.ErrResponse("state_save_failed", err.Error())
		}
		if d.channel != nil {
			d.channel.Disconnect()
		}
		return ipc.OKResult(d.publicStatus())

	case ipc.MethodChangeDevicePassword:
		var p ChangeDevicePasswordParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ipc.ErrResponse("bad_params", err.Error())
		}
		st := d.store.Snapshot()
		if !st.Enrolled {
			return ipc.ErrResponse("not_enrolled", "device is not enrolled")
		}
		if err := d.store.ChangeDevicePassword(p.OldPassword, p.NewPassword, p.ConfirmPassword); err != nil {
			_, _ = d.store.EnqueueDiagnostic("warn", "auth", "local device password change rejected", nil)
			return ipc.ErrResponse("password_change_failed", err.Error())
		}
		_, _ = d.store.EnqueueDiagnostic("info", "auth", "local device password changed", nil)
		return ipc.OKResult(map[string]any{"changed": true})

	case ipc.MethodFlushDiagnostics:
		d.enrollment.Lock()
		defer d.enrollment.Unlock()
		st := d.store.Snapshot()
		if !st.Enrolled {
			return ipc.ErrResponse("not_enrolled", "device is not enrolled")
		}
		if len(st.PendingDiagnostics) == 0 {
			return ipc.OKResult(enrollclient.DiagnosticIngestResponse{AckedIDs: []string{}})
		}
		cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", "diagnostic server settings are invalid")
		}
		res, err := flushDiagnosticBatches(st.PendingDiagnostics, func(events []state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) {
			return cli.UploadDiagnostics(ctx, st.DeviceUUID, st.DeviceCredential, events)
		}, d.store.AckDiagnostics)
		if err != nil {
			return ipc.ErrResponse("diagnostics_upload_failed", err.Error())
		}
		return ipc.OKResult(res)

	case ipc.MethodReportInventory:
		var p struct {
			Trigger        string `json:"trigger,omitempty"`
			SnapshotID     string `json:"snapshotId,omitempty"`
			IncludeSerials bool   `json:"includeSerials,omitempty"`
		}
		if len(req.Params) > 0 {
			_ = json.Unmarshal(req.Params, &p)
		}
		st := d.store.Snapshot()
		if !st.Enrolled {
			return ipc.ErrResponse("not_enrolled", "device is not enrolled")
		}
		cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		snap := inventory.Collect(inventory.CollectOptions{
			SnapshotID:     p.SnapshotID,
			Trigger:        p.Trigger,
			ClientCore:     d.cfg.CoreName,
			ClientGUI:      d.cfg.GUIName,
			ClientVersion:  d.cfg.Version,
			IncludeSerials: p.IncludeSerials,
		})
		res, err := cli.UploadInventory(ctx, st.DeviceUUID, st.DeviceCredential, snap)
		if err != nil {
			_ = d.store.RecordError(err.Error())
			_, _ = d.store.EnqueueDiagnostic("warn", "inventory", "inventory report failed: "+err.Error(), nil)
			return ipc.ErrResponse("inventory_upload_failed", err.Error())
		}
		_, _ = d.store.EnqueueDiagnostic("info", "inventory", fmt.Sprintf("inventory snapshot %s reported (completeness=%s)", snap.SnapshotID, snap.Completeness), nil)
		return ipc.OKResult(res)

	case ipc.MethodChatHistory:
		msgs, unread := d.store.ChatSnapshot()
		return ipc.OKResult(map[string]any{
			"messages":    msgs,
			"unreadCount": unread,
		})

	case ipc.MethodChatClearLocal:
		_ = d.store.ClearLocalChat()
		return ipc.OKResult(map[string]any{"cleared": true})

	case ipc.MethodChatAck:
		var p struct {
			MessageID uint64 `json:"messageId"`
		}
		_ = json.Unmarshal(req.Params, &p)
		_ = d.store.MarkChatAcked(p.MessageID)
		if p.MessageID > 0 && d.channel != nil {
			raw, _ := json.Marshal(map[string]any{"messageId": p.MessageID, "state": "acked"})
			_ = d.channel.SendFrame(agentproto.Frame{
				Type:    agentproto.FrameChatAck,
				Payload: raw,
			})
		}
		return ipc.OKResult(map[string]any{"acked": true})

	case ipc.MethodChatUpload:
		var p struct {
			FilePath    string `json:"filePath"`
			FileName    string `json:"fileName"`
			BytesBase64 string `json:"bytesBase64"`
		}
		_ = json.Unmarshal(req.Params, &p)
		st := d.store.Snapshot()
		if !st.Enrolled {
			return ipc.ErrResponse("not_enrolled", "device is not enrolled")
		}
		var fileName string
		var rawBytes []byte
		if strings.TrimSpace(p.BytesBase64) != "" {
			decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(p.BytesBase64))
			if err != nil {
				return ipc.ErrResponse("invalid_params", err.Error())
			}
			rawBytes = decoded
			fileName = strings.TrimSpace(p.FileName)
			if fileName == "" {
				fileName = "clipboard.png"
			}
		} else {
			fp := strings.TrimSpace(p.FilePath)
			b, err := os.ReadFile(fp)
			if err != nil {
				return ipc.ErrResponse("read_failed", err.Error())
			}
			rawBytes = b
			fileName = filepath.Base(fp)
		}
		cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		att, err := cli.UploadChatBytes(ctx, st.DeviceUUID, st.DeviceCredential, fileName, rawBytes)
		if err != nil {
			return ipc.ErrResponse("upload_failed", err.Error())
		}
		return ipc.OKResult(att)

	case ipc.MethodChatDownload:
		var p struct {
			AttachmentID uint64 `json:"attachmentId"`
			FileName     string `json:"fileName"`
		}
		_ = json.Unmarshal(req.Params, &p)
		st := d.store.Snapshot()
		if !st.Enrolled || p.AttachmentID == 0 {
			return ipc.ErrResponse("invalid_params", "attachmentId required")
		}
		cli, err := d.newEndpointClient(st.ServerURL, st.CACertPath)
		if err != nil {
			return ipc.ErrResponse("invalid_server", err.Error())
		}
		safeName := filepath.Base(strings.TrimSpace(p.FileName))
		if safeName == "" || safeName == "." {
			safeName = "attachment.bin"
		}
		dest := filepath.Join(d.cfg.StateDir, "chat-downloads", fmt.Sprintf("%d-%s", p.AttachmentID, safeName))
		n, err := cli.DownloadChatAttachment(ctx, st.DeviceUUID, st.DeviceCredential, p.AttachmentID, dest)
		if err != nil {
			return ipc.ErrResponse("download_failed", err.Error())
		}
		return ipc.OKResult(map[string]any{
			"path":      dest,
			"sizeBytes": n,
		})

	case ipc.MethodChatSend:
		var p struct {
			Content      string                `json:"content"`
			AttachmentID uint64                `json:"attachmentId"`
			Attachment   *state.ChatAttachment `json:"attachment"`
			Level        string                `json:"level"`
		}
		_ = json.Unmarshal(req.Params, &p)
		content := strings.TrimSpace(p.Content)
		if content == "" && p.AttachmentID == 0 {
			return ipc.ErrResponse("invalid_params", "内容与附件不能同时为空")
		}
		if d.channel == nil {
			return ipc.ErrResponse("channel_offline", "agent channel unavailable")
		}
		lvl := p.Level
		if lvl == "" {
			lvl = "info"
		}
		payload, _ := json.Marshal(map[string]any{
			"content":      content,
			"attachmentId": p.AttachmentID,
			"level":        lvl,
		})
		if err := d.channel.SendFrame(agentproto.Frame{
			Type:    agentproto.FrameChatSend,
			Payload: payload,
		}); err != nil {
			return ipc.ErrResponse("channel_offline", err.Error())
		}
		msgType := "text"
		if p.AttachmentID > 0 {
			if p.Attachment != nil && p.Attachment.IsImage {
				msgType = "image"
			} else {
				msgType = "file"
			}
		}
		msg := state.ChatMessage{
			Direction:     "c2s",
			MsgType:       msgType,
			SenderType:    "client",
			SenderName:    d.store.Snapshot().DeviceName,
			Content:       content,
			Level:         lvl,
			DeliveryState: "delivered",
			Attachment:    p.Attachment,
			CreatedAt:     time.Now().UTC().Format(time.RFC3339),
		}
		_ = d.store.AppendChatMessage(msg, false)
		return ipc.OKResult(msg)

	case ipc.MethodSupportRequest:
		var p struct {
			Kind    string `json:"kind"`
			Urgency string `json:"urgency"`
			Note    string `json:"note"`
		}
		_ = json.Unmarshal(req.Params, &p)
		kind := "desktop"
		if p.Kind == "terminal" {
			kind = "terminal"
		}
		urgency := "normal"
		if p.Urgency == "urgent" {
			urgency = "urgent"
		}
		if d.channel == nil {
			return ipc.ErrResponse("channel_offline", "agent channel unavailable")
		}
		payload, _ := json.Marshal(map[string]any{
			"kind":    kind,
			"urgency": urgency,
			"note":    strings.TrimSpace(p.Note),
		})
		if err := d.channel.SendFrame(agentproto.Frame{
			Type:    agentproto.FrameSupportRequest,
			Payload: payload,
		}); err != nil {
			return ipc.ErrResponse("channel_offline", err.Error())
		}
		lvl := "info"
		if urgency == "urgent" {
			lvl = "urgent"
		}
		msg := state.ChatMessage{
			Direction:     "c2s",
			MsgType:       "support_request",
			SenderType:    "client",
			SenderName:    d.store.Snapshot().DeviceName,
			Content:       strings.TrimSpace(p.Note),
			Level:         lvl,
			DeliveryState: "delivered",
			SupportStatus: "pending",
			SupportKind:   kind,
			CreatedAt:     time.Now().UTC().Format(time.RFC3339),
		}
		_ = d.store.AppendChatMessage(msg, false)
		return ipc.OKResult(msg)

	case ipc.MethodSupportCancel:
		var p struct {
			MessageID uint64 `json:"messageId"`
		}
		_ = json.Unmarshal(req.Params, &p)
		if d.channel != nil {
			payload, _ := json.Marshal(map[string]any{"messageId": p.MessageID})
			_ = d.channel.SendFrame(agentproto.Frame{
				Type:    agentproto.FrameSupportCancel,
				Payload: payload,
			})
		}
		_ = d.store.UpdateSupportStatus(p.MessageID, "cancelled", "", "")
		return ipc.OKResult(map[string]any{"cancelled": true})

	default:
		return ipc.ErrResponse("unknown_method", fmt.Sprintf("unknown IPC method %q", req.Method))
	}
}

func (d *Daemon) resolveCA(override string) string {
	if strings.TrimSpace(override) != "" {
		return strings.TrimSpace(override)
	}
	return strings.TrimSpace(d.cfg.CACertPath)
}

func (d *Daemon) handleListNearbyServers(ctx context.Context) ipc.Response {
	if d.cfg.DisableDiscovery {
		return ipc.OKResult(NearbyServersResult{
			Status:     "unavailable",
			Reason:     "当前环境已禁用局域网发现，可直接手动输入服务端地址。",
			Candidates: []NearbyServer{},
		})
	}
	found, err := discovery.DiscoverServers(ctx, discovery.DefaultServerPort, discovery.DefaultProbeWindow)
	if err != nil {
		return ipc.OKResult(NearbyServersResult{
			Status:     "error",
			Reason:     "局域网发现探测失败：" + err.Error(),
			Candidates: []NearbyServer{},
		})
	}
	candidates := make([]NearbyServer, 0, len(found))
	for _, item := range found {
		candidates = append(candidates, NearbyServer{
			ID:        item.ID,
			Name:      item.Name,
			ServerURL: item.ServerURL,
			OrgName:   "局域网发现",
			Verified:  true,
		})
	}
	reason := ""
	if len(candidates) == 0 {
		reason = "暂未在当前局域网发现 AuroraOps 服务端，请确认同网段服务端已运行或手动输入地址。"
	}
	return ipc.OKResult(NearbyServersResult{
		Status:     "ready",
		Reason:     reason,
		Candidates: candidates,
	})
}

func classifyConnectError(err error) string {
	if err == nil {
		return "connect_failed"
	}
	lower := strings.ToLower(err.Error())
	if strings.Contains(lower, "x509:") ||
		strings.Contains(lower, "certificate") ||
		strings.Contains(lower, "unknown authority") ||
		strings.Contains(lower, "tls:") {
		return "cert_untrusted"
	}
	return "connect_failed"
}

func classifySchemaError(err error) string {
	if err == nil {
		return "token_invalid"
	}
	lower := strings.ToLower(err.Error())
	if strings.Contains(lower, "x509:") ||
		strings.Contains(lower, "certificate") ||
		strings.Contains(lower, "unknown authority") ||
		strings.Contains(lower, "tls:") {
		return "cert_untrusted"
	}
	if strings.Contains(lower, "token") || strings.Contains(lower, "http=401") || strings.Contains(lower, "http=409") {
		return "token_invalid"
	}
	return "connect_failed"
}

type hostSummary struct {
	Hostname string
	OSName   string
	Kernel   string
	IP       string
	MAC      string
}

func collectHostSummary(useNativeOnly bool) hostSummary {
	out := hostSummary{
		OSName: runtime.GOOS,
	}
	if h, err := os.Hostname(); err == nil {
		out.Hostname = h
	}
	if useNativeOnly {
		result := inventory.Collect(inventory.CollectOptions{})
		if info := result.Sections.OS.Value; info != nil {
			if info.OSName != "" {
				out.OSName = info.OSName
			}
			out.Kernel = info.KernelVersion
		}
	} else if info, err := host.Info(); err == nil && info != nil {
		if info.Platform != "" {
			out.OSName = strings.TrimSpace(info.Platform + " " + info.PlatformVersion)
		}
		out.Kernel = info.KernelVersion
	}
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			addrs, _ := iface.Addrs()
			for _, a := range addrs {
				if ipNet, ok := a.(*net.IPNet); ok && ipNet.IP.To4() != nil {
					out.IP = ipNet.IP.String()
					out.MAC = iface.HardwareAddr.String()
					return out
				}
			}
		}
	}
	return out
}
