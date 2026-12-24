//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

// Native MyGo + CrychicUI desktop client for AuroraOps (稳定版).
// Reuses CrychicUI buttons, icons, popovers, and tokens with strict IPC v1
// isolation from the background service process.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/service"
	"auroraops-client/internal/state"
	cryButton "github.com/ELY-Open-Source/CrychicUI/button"
	cryCode "github.com/ELY-Open-Source/CrychicUI/code"
	cryDisplay "github.com/ELY-Open-Source/CrychicUI/display"
	cryFeedback "github.com/ELY-Open-Source/CrychicUI/feedback"
	cryIcon "github.com/ELY-Open-Source/CrychicUI/icon"
	cryOverlay "github.com/ELY-Open-Source/CrychicUI/overlay"
	crySound "github.com/ELY-Open-Source/CrychicUI/sound"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

const (
	productEditionLabel     = "稳定版"
	workspaceTitleBarHeight = 48
)

func workspaceHeaderHeight(bar ui.TitleBar) float32 {
	return max(workspaceTitleBarHeight, bar.Height, bar.Bottom)
}

func mainWindowOptions() mygo.WindowOptions {
	return mainWindowOptionsForOS(runtime.GOOS)
}

func mainWindowOptionsForOS(goos string) mygo.WindowOptions {
	opts := mygo.WindowOptions{
		Title:          "AuroraOps",
		Width:          920,
		Height:         640,
		MinWidth:       540,
		MinHeight:      480,
		TitleBarStyle:  mygo.TitleBarHidden,
		TitleBarHeight: workspaceTitleBarHeight,
	}
	if goos == "darwin" {
		opts.TitleBarStyle = mygo.TitleBarHiddenInset
		opts.TrafficLightPosition = &mygo.Point{X: 14, Y: 17}
	}
	return opts
}

type Options struct {
	IPCAddr     string
	Version     string
	InitialPage string
	InitialMode string // "" (nearby default) | "manual"
	StartHidden bool
}

type onboardingFailure struct {
	Kind      string // "discovery_error" | "cert_untrusted" | "connect_failed" | "token_invalid"
	Title     string
	Summary   string
	Detail    string
	TargetURL string
}

type fieldConfig struct {
	MinValue      *float64       `json:"minValue,omitempty"`
	MaxValue      *float64       `json:"maxValue,omitempty"`
	Options       []selectOption `json:"options,omitempty"`
	MaxImages     int            `json:"maxImages,omitempty"`
	MaxImageBytes int64          `json:"maxImageBytes,omitempty"`
	AllowMultiple bool           `json:"allowMultiple,omitempty"`
}

type selectOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type regionInput struct {
	ProvinceCode string
	ProvinceName string
	CityCode     string
	CityName     string
}

type auroraApp struct {
	opts      Options
	ipcClient *ipc.Client
	window    *mygo.Window
	tray      *mygo.Tray
	trayItems struct {
		status     *mygo.MenuItem
		styleColor *mygo.MenuItem
		styleMono  *mygo.MenuItem
		styleSys   *mygo.MenuItem
	}
	brandLogo *ui.Bitmap
	logs      *LogRing

	mu             sync.Mutex
	quitting       bool
	serviceOnline  bool
	serviceErr     string
	status         state.PublicStatus
	diag           service.DiagnosticsSnapshot
	serverInfo     *enrollclient.ServerInfo
	schema         *enrollclient.SchemaResponse
	profileFields  []enrollclient.FieldDefinition
	profileVersion int

	// Nearby discovery state (AirDrop-style UI; never fakes results)
	nearbyLoading    bool
	nearbyStatus     string // "unavailable" | "ready" | "error"
	nearbyReason     string
	nearbyCandidates []service.NearbyServer
	selectedNearbyID string

	// Onboarding navigation: step 1 ("nearby" | "token" | "manual"), step 2 (设备资料), step 3 (完成)
	onboardingMode     string
	wizardStep         int
	failure            *onboardingFailure
	showAdvanced       bool
	showOnboardingDiag bool

	// Post-enrollment pages: "home" | "profile" | "diagnostics" | "about"
	page          string
	themeMode     string // "system" | "light" | "dark"
	themeMenuOpen bool
	trayStyle     TrayIconStyle
	busy          bool
	pendingToasts []ui.Toast

	// Form inputs (preserved safely across retries/failures)
	serverInput         string
	caCertInput         string
	tokenInput          string
	deviceNameInput     string
	locationInput       string
	locationChoice      uint64
	locationMenuOpen    bool
	profileLocations    []enrollclient.ClientLocationNode
	profileLocationID   uint64
	profileLocTreeOpen  bool
	profileLocCollapsed map[uint64]bool
	passwordModalOpen   bool
	passwordModalMode   string // "save_profile" | "unregister"
	passwordInput       string
	passwordConfirm     string
	editPassword        string
	oldPwdInput         string
	newPwdInput         string
	confirmNewPwd       string
	textFieldInputs     map[string]*string
	multiFieldInputs    map[string]map[string]bool
	regionInputs        map[string]*regionInput
	imageFieldIDs       map[string][]string
	// Chat & Remote Assistance state
	chatMessages        []state.ChatMessage
	chatUnread          int
	lastNotifiedMsgID   uint64
	chatRefreshMu       sync.Mutex
	chatNotify          chan struct{}
	chatStagedPath      string
	chatStagedBytes     []byte
	chatStagedName      string
	supportKind         string
	supportUrgency      string
	showSupportBar      bool
	chatDownloadedPaths map[uint64]string
	chatThumbCache      map[uint64]*ui.Bitmap
	chatStagedThumb     *ui.Bitmap
	chatDraft           string
	supportNote         string
}

func Supported() bool { return true }

func Run(opts Options) error {
	if ok, reason := HasGUIEnvironment(); !ok {
		return fmt.Errorf("cannot launch GUI in non-interactive session: %s", reason)
	}
	detachConsoleIfStandalone()
	crySound.SetEnabled(false)

	mygo.App.SetName("AuroraOps")
	if !mygo.App.RequestSingleInstanceLock() {
		return nil
	}
	if opts.IPCAddr == "" {
		opts.IPCAddr = ipc.DefaultAddress()
	}
	if opts.Version == "" {
		opts.Version = "0.2.5"
	}
	initialPage := "home"
	switch strings.ToLower(strings.TrimSpace(opts.InitialPage)) {
	case "chat", "profile", "diagnostics", "about":
		initialPage = strings.ToLower(strings.TrimSpace(opts.InitialPage))
	}
	initialMode := "nearby"
	if strings.EqualFold(strings.TrimSpace(opts.InitialMode), "manual") {
		initialMode = "manual"
	}

	logoBmp, _ := ui.DecodeBitmap(BrandMarkPNG(128))
	app := &auroraApp{
		chatNotify:          make(chan struct{}, 1),
		opts:                opts,
		ipcClient:           ipc.NewClient(opts.IPCAddr),
		brandLogo:           logoBmp,
		page:                initialPage,
		onboardingMode:      initialMode,
		wizardStep:          1,
		themeMode:           "system",
		trayStyle:           TrayStyleColor,
		profileLocCollapsed: map[uint64]bool{},
		textFieldInputs:     map[string]*string{},
		multiFieldInputs:    map[string]map[string]bool{},
		regionInputs:        map[string]*regionInput{},
		imageFieldIDs:       map[string][]string{},
	}
	app.logs = NewLogRing(500, func() {
		app.notifyUI()
	})

	mygo.Theme.SetSource(mygo.ThemeSystem)

	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		app.showWindow()
	})

	serviceCtx, cancelService := context.WithCancel(context.Background())
	defer cancelService()
	mygo.App.WhenReady(func() {
		winOpts := mainWindowOptions()
		winOpts.Hidden = opts.StartHidden
		winOpts.Content = ui.View(app.view)
		win := mygo.NewWindow(winOpts)
		app.window = win
		_ = win.SetIcon(BrandMarkPNG(64))
		win.OnFileDrop(func(e *mygo.FileDropEvent) {
			if e != nil && len(e.Paths) > 0 {
				app.handleDroppedFiles(e.Paths)
			}
		})
		app.setupTray()
		if opts.StartHidden && app.tray == nil {
			win.Show()
		}

		win.OnClose(func(e *mygo.CloseEvent) {
			app.mu.Lock()
			hasTray := app.tray != nil
			quitting := app.quitting
			app.mu.Unlock()
			if hasTray && !quitting {
				e.PreventDefault()
				win.Hide()
			}
		})
		win.OnClosed(func() {
			mygo.App.Quit()
		})

		go app.runChatNotifications(serviceCtx)
		go app.subscribeEvents(serviceCtx)
	})

	return mygo.App.Run()
}

func (a *auroraApp) setupTray() {
	if !HasTrayHost() {
		a.logs.Append("INFO", "当前桌面无系统托盘宿主，保留普通窗口入口")
		return
	}
	isDark := mygo.Theme.IsDark()
	iconBytes, isTmpl := ResolveTrayIcon(a.trayStyle, 32, isDark)

	statusItem := &mygo.MenuItem{ID: "tray-status", Label: "连接中…", Disabled: true}
	styleColor := &mygo.MenuItem{
		ID: "tray-style-color", Label: "彩色", Type: mygo.MenuItemRadio, Checked: a.trayStyle == TrayStyleColor,
		Click: func(_ *mygo.MenuItem, _ *mygo.Window) { a.setTrayStyle(TrayStyleColor) },
	}
	styleMono := &mygo.MenuItem{
		ID: "tray-style-mono", Label: "黑白", Type: mygo.MenuItemRadio, Checked: a.trayStyle == TrayStyleMono,
		Click: func(_ *mygo.MenuItem, _ *mygo.Window) { a.setTrayStyle(TrayStyleMono) },
	}
	styleSys := &mygo.MenuItem{
		ID: "tray-style-system", Label: "跟随系统", Type: mygo.MenuItemRadio, Checked: a.trayStyle == TrayStyleSystem,
		Click: func(_ *mygo.MenuItem, _ *mygo.Window) { a.setTrayStyle(TrayStyleSystem) },
	}

	menu := mygo.NewMenu([]*mygo.MenuItem{
		{ID: "tray-open", Label: "打开", Click: func(_ *mygo.MenuItem, _ *mygo.Window) { a.showWindow() }},
		{ID: "tray-chat", Label: "协助与消息", Click: func(_ *mygo.MenuItem, _ *mygo.Window) { a.openChat() }},
		statusItem,
		{Type: mygo.MenuItemSeparator},
		{ID: "tray-icon-style", Label: "图标", Type: mygo.MenuItemSubmenu, Submenu: []*mygo.MenuItem{styleColor, styleMono, styleSys}},
		{Type: mygo.MenuItemSeparator},
		{
			ID: "tray-quit", Label: "退出",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				a.mu.Lock()
				a.quitting = true
				a.mu.Unlock()
				mygo.App.Quit()
			},
		},
	})

	tray, err := mygo.NewTray(mygo.TrayOptions{
		ID: "auroraops-client", Icon: iconBytes, IconIsTemplate: isTmpl, ToolTip: "AuroraOps", Menu: menu,
	})
	if err != nil {
		a.logs.Append("INFO", "当前桌面无系统托盘宿主，保留普通窗口入口")
		return
	}
	a.tray = tray
	a.trayItems.status = statusItem
	a.trayItems.styleColor = styleColor
	a.trayItems.styleMono = styleMono
	a.trayItems.styleSys = styleSys

	tray.OnClick(func() { a.showWindow() })
	tray.OnAppearanceChange(func() {
		a.mu.Lock()
		style := a.trayStyle
		a.mu.Unlock()
		a.applyTrayIcon(style)
	})
}

func (a *auroraApp) setTrayStyle(style TrayIconStyle) {
	a.mu.Lock()
	a.trayStyle = style
	a.mu.Unlock()
	a.applyTrayIcon(style)
	if a.trayItems.styleColor != nil {
		a.trayItems.styleColor.SetChecked(style == TrayStyleColor)
		a.trayItems.styleMono.SetChecked(style == TrayStyleMono)
		a.trayItems.styleSys.SetChecked(style == TrayStyleSystem)
	}
	a.notifyUI()
}

func (a *auroraApp) applyTrayIcon(style TrayIconStyle) {
	if a.tray == nil {
		return
	}
	isDark := a.tray.Dark() || mygo.Theme.IsDark()
	iconBytes, isTmpl := ResolveTrayIcon(style, 32, isDark)
	_ = a.tray.SetIcon(iconBytes, isTmpl)
}

func (a *auroraApp) updateTrayStatus(svcOnline bool, st state.PublicStatus) {
	if a.tray == nil || a.trayItems.status == nil {
		return
	}
	label := "未登记"
	if !svcOnline {
		label = "服务离线"
	} else if st.Online {
		label = "在线 · " + nonEmpty(st.DeviceName, fmt.Sprintf("#%d", st.DeviceID))
	} else if st.Enrolled {
		label = "待连接 · " + nonEmpty(st.DeviceName, fmt.Sprintf("#%d", st.DeviceID))
	}
	a.trayItems.status.SetLabel(label)
	a.tray.SetToolTip("AuroraOps · " + label)
}

func (a *auroraApp) showWindow() {
	if a.window == nil {
		return
	}
	a.window.Show()
	a.window.Focus()
}

func (a *auroraApp) notifyUI() {
	if a.window != nil {
		a.window.Update(func() {})
	}
}

func (a *auroraApp) enqueueToast(kind, title string) {
	if kind == "" {
		kind = "info"
	}
	a.mu.Lock()
	a.pendingToasts = append(a.pendingToasts, ui.Toast{
		Type:  kind,
		Title: title,
	})
	a.mu.Unlock()
	a.logs.Append("INFO", title)
	a.notifyUI()
}

func (a *auroraApp) toast(msg string) {
	kind := "info"
	if strings.Contains(msg, "失败") || strings.Contains(msg, "错误") || strings.Contains(msg, "无效") {
		kind = "error"
	} else if strings.Contains(msg, "已保存") || strings.Contains(msg, "成功") || strings.Contains(msg, "已加载") || strings.Contains(msg, "已修改") || strings.Contains(msg, "已取消注册") || strings.Contains(msg, "通过") {
		kind = "success"
	} else if strings.Contains(msg, "请先") || strings.Contains(msg, "请输入") || strings.Contains(msg, "至少") {
		kind = "warning"
	}
	a.enqueueToast(kind, msg)
}

func (a *auroraApp) setThemeMode(mode string) {
	a.mu.Lock()
	a.themeMode = mode
	a.themeMenuOpen = false
	style := a.trayStyle
	a.mu.Unlock()

	switch mode {
	case "light":
		mygo.Theme.SetSource(mygo.ThemeLight)
	case "dark":
		mygo.Theme.SetSource(mygo.ThemeDark)
	default:
		mygo.Theme.SetSource(mygo.ThemeSystem)
	}
	a.applyTrayIcon(style)
	a.notifyUI()
}

func (a *auroraApp) refreshFromService() {
	a.syncServiceStatus(true)
}

func (a *auroraApp) syncServiceStatus(refreshProfile bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	var st state.PublicStatus
	if err := a.ipcClient.Call(ctx, ipc.MethodGetStatus, nil, &st); err != nil {
		a.mu.Lock()
		a.serviceOnline = false
		a.serviceErr = err.Error()
		a.mu.Unlock()
		a.updateTrayStatus(false, state.PublicStatus{})
		a.logs.Append("WARN", "后台服务未连接: "+err.Error())
		a.notifyUI()
		return
	}
	var diag service.DiagnosticsSnapshot
	_ = a.ipcClient.Call(ctx, ipc.MethodGetDiagnostics, nil, &diag)

	a.mu.Lock()
	a.serviceOnline = true
	a.serviceErr = ""
	a.status = st
	a.diag = diag
	if st.ServerURL != "" && a.serverInput == "" {
		a.serverInput = st.ServerURL
	}
	if st.CACertPath != "" && a.caCertInput == "" {
		a.caCertInput = st.CACertPath
	}
	if st.DeviceName != "" && a.deviceNameInput == "" {
		a.deviceNameInput = st.DeviceName
	}
	if st.Location != "" && a.locationInput == "" {
		a.locationInput = st.Location
	}
	a.profileVersion = st.ProfileVersion
	enrolled := st.Enrolled
	initialPage := a.page
	a.mu.Unlock()

	a.updateTrayStatus(true, st)
	if refreshProfile && enrolled && initialPage == "profile" {
		a.loadServerProfile()
	}
	a.notifyUI()
}

func (a *auroraApp) refreshNearbyServers() {
	a.mu.Lock()
	a.nearbyLoading = true
	if a.failure != nil && a.failure.Kind == "discovery_error" {
		a.failure = nil
	}
	a.mu.Unlock()
	a.notifyUI()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var res service.NearbyServersResult
	err := a.ipcClient.Call(ctx, ipc.MethodListNearbyServers, nil, &res)

	a.mu.Lock()
	a.nearbyLoading = false
	if err != nil {
		a.nearbyStatus = "error"
		a.nearbyCandidates = nil
		a.failure = &onboardingFailure{
			Kind:    "discovery_error",
			Title:   "无法查找附近的服务端",
			Summary: "局域网发现未能完成，你可以重新查找，或直接手动输入服务端地址。",
			Detail:  err.Error(),
		}
		a.mu.Unlock()
		a.notifyUI()
		return
	}
	a.nearbyStatus = res.Status
	a.nearbyReason = res.Reason
	a.nearbyCandidates = res.Candidates
	// Highlight single verified candidate by default without auto-connecting or enrolling.
	if len(res.Candidates) == 1 {
		a.selectedNearbyID = res.Candidates[0].ID
	} else {
		stillValid := false
		for _, c := range res.Candidates {
			if c.ID == a.selectedNearbyID {
				stillValid = true
				break
			}
		}
		if !stillValid {
			a.selectedNearbyID = ""
		}
	}
	a.mu.Unlock()
	a.notifyUI()
}

func (a *auroraApp) selectedNearby() *service.NearbyServer {
	for i := range a.nearbyCandidates {
		if a.nearbyCandidates[i].ID == a.selectedNearbyID {
			return &a.nearbyCandidates[i]
		}
	}
	return nil
}

func (a *auroraApp) probeAndFetchSchema() {
	a.mu.Lock()
	if a.busy {
		a.mu.Unlock()
		return
	}
	serverURL := strings.TrimSpace(a.serverInput)
	caPath := strings.TrimSpace(a.caCertInput)
	token := strings.TrimSpace(a.tokenInput)
	if serverURL == "" {
		a.mu.Unlock()
		a.toast("请输入服务端地址")
		return
	}
	a.busy = true
	a.failure = nil
	a.mu.Unlock()
	a.notifyUI()

	go func() {
		defer func() {
			a.mu.Lock()
			a.busy = false
			a.mu.Unlock()
			a.notifyUI()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()

		var info enrollclient.ServerInfo
		if err := a.ipcClient.Call(ctx, ipc.MethodProbeServer, service.ProbeParams{
			ServerURL:  serverURL,
			CACertPath: caPath,
		}, &info); err != nil {
			a.logs.Append("ERROR", "连接校验失败: "+err.Error())
			a.mu.Lock()
			a.failure = makeFailureFromIPCError(err, serverURL, false)
			a.mu.Unlock()
			a.notifyUI()
			return
		}
		if info.AccessPasswordRequired && token == "" {
			a.mu.Lock()
			a.serverInfo = &info
			a.mu.Unlock()
			a.toast("该服务端已开启设备接入密码，请输入 6 至 20 位接入密码")
			return
		}
		var schema enrollclient.SchemaResponse
		if err := a.ipcClient.Call(ctx, ipc.MethodFetchSchema, service.FetchSchemaParams{
			ServerURL:       serverURL,
			CACertPath:      caPath,
			EnrollmentToken: token,
		}, &schema); err != nil {
			a.logs.Append("ERROR", "接入密码校验失败: "+err.Error())
			a.mu.Lock()
			a.serverInfo = &info
			a.failure = makeFailureFromIPCError(err, serverURL, true)
			a.mu.Unlock()
			a.notifyUI()
			return
		}

		a.mu.Lock()
		a.serverInfo = &info
		a.schema = &schema
		a.locationChoice = 0
		a.locationMenuOpen = false
		a.profileFields = schema.Fields
		if a.locationInput == "" && schema.LocationHint != "" {
			a.locationInput = schema.LocationHint
		}
		a.ensureFieldInputsLocked(schema.Fields, nil)
		a.failure = nil
		a.wizardStep = 2
		a.mu.Unlock()
		if !info.AccessPasswordRequired && token == "" {
			a.toast("连接成功（免密接入），请完善设备资料")
		} else {
			a.toast("接入密码校验通过，请完善设备资料")
		}
	}()
}

func makeFailureFromIPCError(err error, serverURL string, duringSchema bool) *onboardingFailure {
	msg := err.Error()
	lower := strings.ToLower(msg)
	switch {
	case strings.HasPrefix(lower, "cert_untrusted:") || strings.Contains(lower, "certificate") || strings.Contains(lower, "x509"):
		return &onboardingFailure{
			Kind:      "cert_untrusted",
			Title:     "服务端证书不受信任",
			Summary:   "无法验证该服务端的 HTTPS 证书链。出于安全策略不会关闭证书校验，请导入组织根 CA 证书或核对服务端地址。",
			Detail:    msg,
			TargetURL: serverURL,
		}
	case strings.HasPrefix(lower, "token_invalid:") || (duringSchema && (strings.Contains(lower, "token") || strings.Contains(lower, "401") || strings.Contains(lower, "409"))):
		return &onboardingFailure{
			Kind:      "token_invalid",
			Title:     "接入密码不正确或未启用",
			Summary:   "已连接到目标服务端，但接入密码不正确。请核对 6–20 位设备接入密码后重试，当前服务端地址已保留。",
			Detail:    msg,
			TargetURL: serverURL,
		}
	default:
		return &onboardingFailure{
			Kind:      "connect_failed",
			Title:     "无法连接到服务端",
			Summary:   "请检查网络连通性、服务端地址（http:// 或 https://）及端口是否正确。已保留当前输入内容，可直接重试。",
			Detail:    msg,
			TargetURL: serverURL,
		}
	}
}

func (a *auroraApp) submitEnrollment() {
	a.mu.Lock()
	if a.busy {
		a.mu.Unlock()
		return
	}
	if a.passwordInput != a.passwordConfirm {
		a.mu.Unlock()
		a.toast("两次输入的设备密码不一致")
		return
	}
	if len(strings.TrimSpace(a.passwordInput)) < 6 {
		a.mu.Unlock()
		a.toast("设备密码长度至少为 6 位")
		return
	}
	values, err := a.collectProfileValuesLocked(a.profileFields)
	if err != nil {
		a.mu.Unlock()
		a.toast(err.Error())
		return
	}
	params := service.EnrollParams{
		ServerURL:       strings.TrimSpace(a.serverInput),
		CACertPath:      strings.TrimSpace(a.caCertInput),
		EnrollmentToken: strings.TrimSpace(a.tokenInput),
		DeviceName:      strings.TrimSpace(a.deviceNameInput),
		Location:        strings.TrimSpace(a.locationInput),
		LocationID:      a.locationChoice,
		DevicePassword:  a.passwordInput,
		ProfileValues:   values,
	}
	a.busy = true
	a.mu.Unlock()
	a.notifyUI()

	go func() {
		defer func() {
			a.mu.Lock()
			a.busy = false
			a.mu.Unlock()
			a.notifyUI()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		var st state.PublicStatus
		if err := a.ipcClient.Call(ctx, ipc.MethodEnroll, params, &st); err != nil {
			a.logs.Append("ERROR", "设备登记失败: "+err.Error())
			if params.LocationID != 0 && strings.Contains(err.Error(), "selected enrollment location is unavailable") {
				a.toast("所选位置已不可用。可选“不绑定位置”，或返回上一步重新读取位置。")
			} else {
				a.toast("登记失败: " + err.Error())
			}
			return
		}
		a.mu.Lock()
		a.status = st
		a.profileVersion = st.ProfileVersion
		a.locationInput = st.Location
		a.locationChoice = 0
		a.locationMenuOpen = false
		a.tokenInput = ""
		a.passwordInput = ""
		a.passwordConfirm = ""
		a.wizardStep = 3
		a.mu.Unlock()
		a.toast("设备注册完成，正在建立远程管理连接")
		a.refreshFromService()
	}()
}

func (a *auroraApp) loadServerProfile() {
	a.mu.Lock()
	if a.busy {
		a.mu.Unlock()
		return
	}
	a.busy = true
	a.mu.Unlock()
	a.notifyUI()

	go func() {
		defer func() {
			a.mu.Lock()
			a.busy = false
			a.mu.Unlock()
			a.notifyUI()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		var prof enrollclient.ProfileResponse
		if err := a.ipcClient.Call(ctx, ipc.MethodFetchProfile, nil, &prof); err != nil {
			a.logs.Append("ERROR", "同步服务端资料失败: "+err.Error())
			a.toast("同步资料失败: " + err.Error())
			return
		}
		a.mu.Lock()
		a.deviceNameInput = prof.DeviceName
		a.locationInput = prof.Location
		a.profileLocationID = prof.LocationID
		a.profileLocations = prof.LocationTree
		a.profileVersion = prof.ProfileVersion
		a.profileFields = prof.Fields
		a.ensureFieldInputsLocked(prof.Fields, prof.ProfileValues)
		a.mu.Unlock()
		a.toast(fmt.Sprintf("已加载服务端最新资料（v%d）", prof.ProfileVersion))
	}()
}

func (a *auroraApp) openPasswordModal(mode string) {
	a.mu.Lock()
	a.editPassword = ""
	a.passwordModalMode = mode
	a.passwordModalOpen = true
	a.mu.Unlock()
	a.notifyUI()
}

func (a *auroraApp) saveProfileChanges() {
	a.mu.Lock()
	if a.busy {
		a.mu.Unlock()
		return
	}
	if strings.TrimSpace(a.editPassword) == "" {
		a.mu.Unlock()
		a.toast("请输入本机设备密码")
		return
	}
	values, err := a.collectProfileValuesLocked(a.profileFields)
	if err != nil {
		a.mu.Unlock()
		a.toast(err.Error())
		return
	}
	locID := a.profileLocationID
	locText := strings.TrimSpace(a.locationInput)
	var locIDPtr *uint64
	if len(a.profileLocations) > 0 {
		locIDPtr = &locID
		if locID == 0 {
			locText = ""
		} else {
			for _, node := range a.profileLocations {
				if node.ID == locID {
					locText = node.Path
					break
				}
			}
		}
	}
	params := service.UpdateProfileParams{
		DevicePassword:  a.editPassword,
		DeviceName:      strings.TrimSpace(a.deviceNameInput),
		LocationID:      locIDPtr,
		Location:        locText,
		ExpectedVersion: a.profileVersion,
		ProfileValues:   values,
	}
	a.busy = true
	a.passwordModalOpen = false
	a.mu.Unlock()
	a.notifyUI()

	go func() {
		defer func() {
			a.mu.Lock()
			a.busy = false
			a.mu.Unlock()
			a.notifyUI()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		var prof enrollclient.ProfileResponse
		if err := a.ipcClient.Call(ctx, ipc.MethodUpdateProfile, params, &prof); err != nil {
			a.logs.Append("ERROR", "保存设备资料失败: "+err.Error())
			a.toast("保存失败: " + err.Error())
			return
		}
		a.mu.Lock()
		a.profileVersion = prof.ProfileVersion
		a.profileLocationID = prof.LocationID
		a.locationInput = prof.Location
		if len(prof.LocationTree) > 0 {
			a.profileLocations = prof.LocationTree
		}
		a.editPassword = ""
		a.mu.Unlock()
		a.toast(fmt.Sprintf("设备资料已保存（v%d）", prof.ProfileVersion))
		a.refreshFromService()
	}()
}

func (a *auroraApp) unregisterDevice() {
	a.mu.Lock()
	if a.busy {
		a.mu.Unlock()
		return
	}
	pwd := a.editPassword
	if strings.TrimSpace(pwd) == "" {
		a.mu.Unlock()
		a.toast("请输入本机设备密码以确认取消注册")
		return
	}
	a.busy = true
	a.passwordModalOpen = false
	a.mu.Unlock()
	a.notifyUI()

	go func() {
		defer func() {
			a.mu.Lock()
			a.busy = false
			a.editPassword = ""
			a.mu.Unlock()
			a.notifyUI()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		var st state.PublicStatus
		if err := a.ipcClient.Call(ctx, ipc.MethodUnregister, service.UnregisterParams{DevicePassword: pwd}, &st); err != nil {
			a.logs.Append("ERROR", "取消注册失败: "+err.Error())
			a.toast("取消注册失败: " + err.Error())
			return
		}
		a.mu.Lock()
		a.status = st
		a.page = "home"
		a.wizardStep = 1
		a.onboardingMode = "nearby"
		a.profileLocations = nil
		a.profileLocationID = 0
		a.locationInput = ""
		a.mu.Unlock()
		a.toast("已取消注册并解除本机绑定")
		a.refreshFromService()
	}()
}

func (a *auroraApp) changeDevicePassword() {
	a.mu.Lock()
	if a.busy {
		a.mu.Unlock()
		return
	}
	params := service.ChangeDevicePasswordParams{
		OldPassword:     a.oldPwdInput,
		NewPassword:     a.newPwdInput,
		ConfirmPassword: a.confirmNewPwd,
	}
	if strings.TrimSpace(params.OldPassword) == "" {
		a.mu.Unlock()
		a.toast("请输入当前设备密码")
		return
	}
	if params.NewPassword != params.ConfirmPassword {
		a.mu.Unlock()
		a.toast("两次输入的新设备密码不一致")
		return
	}
	if len(strings.TrimSpace(params.NewPassword)) < 6 {
		a.mu.Unlock()
		a.toast("新设备密码长度至少 6 位")
		return
	}
	a.busy = true
	a.mu.Unlock()
	a.notifyUI()

	go func() {
		defer func() {
			a.mu.Lock()
			a.busy = false
			a.mu.Unlock()
			a.notifyUI()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		var out map[string]any
		if err := a.ipcClient.Call(ctx, ipc.MethodChangeDevicePassword, params, &out); err != nil {
			a.logs.Append("WARN", "修改设备密码失败: "+err.Error())
			a.toast("修改设备密码失败: " + err.Error())
			return
		}
		a.mu.Lock()
		a.oldPwdInput = ""
		a.newPwdInput = ""
		a.confirmNewPwd = ""
		a.mu.Unlock()
		a.toast("设备密码已修改，旧密码已立即失效（不影响注册与连接凭据）")
		a.refreshFromService()
	}()
}

func (a *auroraApp) flushDiagnostics() {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		var res enrollclient.DiagnosticIngestResponse
		if err := a.ipcClient.Call(ctx, ipc.MethodFlushDiagnostics, nil, &res); err != nil {
			a.logs.Append("ERROR", "诊断日志上报失败: "+err.Error())
			a.toast("日志上报失败: " + err.Error())
			return
		}
		a.toast(fmt.Sprintf("已确认上报 %d 条（新增 %d，去重 %d）", len(res.AckedIDs), res.Accepted, res.Deduplicated))
		a.refreshFromService()
	}()
}

func (a *auroraApp) pickAndStageImage(fieldKey string, multiple bool) {
	go func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent:   a.window,
			Title:    "选择 PNG/JPEG 图片",
			Multiple: multiple,
			Filters:  []mygo.FileFilter{{Name: "Images", Extensions: []string{"png", "jpg", "jpeg"}}},
		})
		if err != nil || len(paths) == 0 {
			return
		}
		a.mu.Lock()
		enrolled := a.status.Enrolled
		serverURL := strings.TrimSpace(a.serverInput)
		caPath := strings.TrimSpace(a.caCertInput)
		token := strings.TrimSpace(a.tokenInput)
		editPwd := a.editPassword
		a.mu.Unlock()

		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		for _, p := range paths {
			var res enrollclient.StageImageResponse
			params := service.StageImageParams{
				ServerURL:  serverURL,
				CACertPath: caPath,
				FieldKey:   fieldKey,
				FilePath:   p,
			}
			if enrolled {
				params.DevicePassword = editPwd
			} else {
				params.EnrollmentToken = token
			}
			if err := a.ipcClient.Call(ctx, ipc.MethodStageImage, params, &res); err != nil {
				a.toast("图片上传失败: " + err.Error())
				return
			}
			a.mu.Lock()
			if multiple {
				a.imageFieldIDs[fieldKey] = append(a.imageFieldIDs[fieldKey], res.FileID)
			} else {
				a.imageFieldIDs[fieldKey] = []string{res.FileID}
			}
			a.mu.Unlock()
			a.toast("已上传图片: " + res.FileID)
		}
	}()
}

func (a *auroraApp) ensureFieldInputsLocked(fields []enrollclient.FieldDefinition, values map[string]any) {
	for _, f := range fields {
		switch f.FieldType {
		case "multi_select":
			if a.multiFieldInputs[f.FieldKey] == nil {
				a.multiFieldInputs[f.FieldKey] = map[string]bool{}
			}
			if raw, ok := values[f.FieldKey]; ok {
				a.multiFieldInputs[f.FieldKey] = map[string]bool{}
				if arr, ok := raw.([]any); ok {
					for _, item := range arr {
						if s, ok := item.(string); ok {
							a.multiFieldInputs[f.FieldKey][s] = true
						}
					}
				}
			}
		case "region":
			if a.regionInputs[f.FieldKey] == nil {
				a.regionInputs[f.FieldKey] = &regionInput{}
			}
			if raw, ok := values[f.FieldKey]; ok {
				b, _ := json.Marshal(raw)
				var rv regionInput
				if json.Unmarshal(b, &rv) == nil {
					*a.regionInputs[f.FieldKey] = rv
				}
			}
		case "image":
			if raw, ok := values[f.FieldKey]; ok {
				if arr, ok := raw.([]any); ok {
					ids := make([]string, 0, len(arr))
					for _, item := range arr {
						if s, ok := item.(string); ok {
							ids = append(ids, s)
						}
					}
					a.imageFieldIDs[f.FieldKey] = ids
				}
			}
		default:
			if a.textFieldInputs[f.FieldKey] == nil {
				s := ""
				a.textFieldInputs[f.FieldKey] = &s
			}
			if raw, ok := values[f.FieldKey]; ok && raw != nil {
				*a.textFieldInputs[f.FieldKey] = fmt.Sprint(raw)
			}
		}
	}
}

func (a *auroraApp) collectProfileValuesLocked(fields []enrollclient.FieldDefinition) (map[string]any, error) {
	out := make(map[string]any, len(fields))
	for _, f := range fields {
		switch f.FieldType {
		case "integer":
			ptr := a.textFieldInputs[f.FieldKey]
			if ptr == nil || strings.TrimSpace(*ptr) == "" {
				continue
			}
			v, err := strconv.ParseInt(strings.TrimSpace(*ptr), 10, 64)
			if err != nil {
				return nil, fmt.Errorf("字段「%s」必须为整数", f.Label)
			}
			out[f.FieldKey] = v
		case "decimal":
			ptr := a.textFieldInputs[f.FieldKey]
			if ptr == nil || strings.TrimSpace(*ptr) == "" {
				continue
			}
			v, err := strconv.ParseFloat(strings.TrimSpace(*ptr), 64)
			if err != nil {
				return nil, fmt.Errorf("字段「%s」必须为数字", f.Label)
			}
			out[f.FieldKey] = v
		case "multi_select":
			selected := []string{}
			for k, on := range a.multiFieldInputs[f.FieldKey] {
				if on {
					selected = append(selected, k)
				}
			}
			if len(selected) > 0 {
				out[f.FieldKey] = selected
			}
		case "region":
			ri := a.regionInputs[f.FieldKey]
			if ri != nil && (ri.ProvinceCode != "" || ri.CityCode != "") {
				out[f.FieldKey] = map[string]string{
					"provinceCode": strings.TrimSpace(ri.ProvinceCode),
					"provinceName": strings.TrimSpace(ri.ProvinceName),
					"cityCode":     strings.TrimSpace(ri.CityCode),
					"cityName":     strings.TrimSpace(ri.CityName),
				}
			}
		case "image":
			if ids := a.imageFieldIDs[f.FieldKey]; len(ids) > 0 {
				out[f.FieldKey] = ids
			}
		default:
			ptr := a.textFieldInputs[f.FieldKey]
			if ptr != nil && strings.TrimSpace(*ptr) != "" {
				out[f.FieldKey] = strings.TrimSpace(*ptr)
			}
		}
	}
	return out, nil
}

func (a *auroraApp) view(c *ui.Context) {
	applyModernTheme(c, a.themeMode)
	t := c.Theme()

	a.mu.Lock()
	if len(a.pendingToasts) > 0 {
		batch := append([]ui.Toast(nil), a.pendingToasts...)
		a.pendingToasts = nil
		a.mu.Unlock()
		for _, toast := range batch {
			c.AddToast(toast)
		}
		a.mu.Lock()
	}
	svcOnline := a.serviceOnline
	svcErr := a.serviceErr
	st := a.status
	diag := a.diag
	page := a.page
	chatUnread := a.chatUnread
	step := a.wizardStep
	mode := a.onboardingMode
	showAdv := a.showAdvanced
	showOnbDiag := a.showOnboardingDiag
	busy := a.busy
	nearbyLoading := a.nearbyLoading
	nearbyReason := a.nearbyReason
	candidates := append([]service.NearbyServer(nil), a.nearbyCandidates...)
	selectedID := a.selectedNearbyID
	var failCopy *onboardingFailure
	if a.failure != nil {
		cp := *a.failure
		failCopy = &cp
	}
	fields := append([]enrollclient.FieldDefinition(nil), a.profileFields...)
	var locations []enrollclient.EnrollmentLocation
	if a.schema != nil {
		locations = append(locations, a.schema.Locations...)
	}
	a.mu.Unlock()

	if !st.Enrolled {
		a.renderUnregisteredShell(
			c, t, svcOnline, svcErr, st, diag,
			step, mode, showAdv, showOnbDiag, busy,
			nearbyLoading, nearbyReason, candidates, selectedID, failCopy, fields, locations,
		)
		cryFeedback.Toaster(c, cryFeedback.ToasterOptions{Close: "关闭"}).AlignItems(ui.Center)
		return
	}

	width, _ := c.Size()
	compact := width < 720

	ui.Column(c).Fill().Background(t.Background).AlignItems(ui.Stretch).Justify(ui.Start).Children(func() {
		a.renderRegisteredHeader(c, t, svcOnline, st)
		if compact {
			a.renderTopNav(c, t, page, chatUnread)
		}
		ui.Row(c).FillWidth().Grow(1).MinHeight(0).AlignItems(ui.Stretch).Children(func() {
			if !compact {
				a.renderSidebar(c, t, diag.PendingCount, page, chatUnread)
			}
			if page == "chat" {
				ui.Column(c).Grow(1).MinWidth(0).MinHeight(0).AlignItems(ui.Stretch).Children(func() {
					if !svcOnline {
						a.renderServiceOfflineCard(c, t, svcErr)
					}
					a.renderChatPage(c, t)
				})
				return
			}
			ui.Scroll(c).FillWidth().Grow(1).MinHeight(0).AlignItems(ui.Start).Justify(ui.Start).Children(func() {
				ui.Column(c).FillWidth().MaxWidth(840).Padding(24, 28).Gap(16).AlignItems(ui.Stretch).Justify(ui.Start).Children(func() {
					if !svcOnline {
						a.renderServiceOfflineCard(c, t, svcErr)
					}
					switch page {
					case "profile":
						a.renderProfilePage(c, t, st, fields, busy)
					case "diagnostics":
						a.renderDiagnosticsPage(c, t, st, diag, busy)
					case "about":
						a.renderAboutPage(c, t)
					default:
						a.renderEnrolledHome(c, t, st, diag)
					}
				})
			})
		})
	})

	a.renderPasswordConfirmModal(c, t, busy)
	cryFeedback.Toaster(c, cryFeedback.ToasterOptions{Close: "关闭"}).AlignItems(ui.Center)
}

func (a *auroraApp) renderBrandMark(c *ui.Context, size float32) {
	if a.brandLogo != nil {
		ui.Image(c, a.brandLogo).Size(size, size).Shrink(0)
	}
}

// renderThemeIconPicker uses CrychicUI's IconButton (with tooltip & keyboard
// focus) plus an anchored PopoverBase selecting system / light / dark.
func (a *auroraApp) renderThemeIconPicker(c *ui.Context, t *ui.Theme) {
	iconName := "monitor"
	tip := "主题：跟随系统"
	switch a.themeMode {
	case "light":
		iconName = "sun"
		tip = "主题：浅色"
	case "dark":
		iconName = "moon"
		tip = "主题：深色"
	}

	ui.Box(c).Shrink(0).Children(func() {
		trigger := ui.ButtonBase(c.Key("theme-icon-trigger")).Label(tip).Tooltip(tip).
			Size(34, 34).MinWidth(34).MinHeight(34).Radius(8).
			AlignItems(ui.Center).Justify(ui.Center)
		bg := ui.Transparent
		if trigger.Pressed() {
			bg = t.SurfacePressed
		} else if trigger.Hovered() || a.themeMenuOpen {
			bg = t.SurfaceHover
		}
		trigger.Background(bg).Children(func() {
			ui.Icon(c, cryIcon.Must(iconName)).Size(16, 16).TextColor(t.TextMuted)
		})
		a.mu.Lock()
		menuOpen := a.themeMenuOpen
		a.mu.Unlock()
		if trigger.Clicked() {
			menuOpen = !menuOpen
			a.mu.Lock()
			a.themeMenuOpen = menuOpen
			a.mu.Unlock()
		}
		ui.PopoverBase(c, trigger, &menuOpen, func(panel ui.Element) {
			panel.Margin(6, 0, 0, 0).Padding(6).Width(148).Radius(10).
				Background(t.Surface).Border(1, t.Border).Shadow(0, 8, 24, 0, ui.RGBA(0, 0, 0, 0.14)).
				Children(func() {
					ui.Column(c).FillWidth().Gap(2).AlignItems(ui.Stretch).Children(func() {
						for _, opt := range []struct {
							mode  string
							icon  string
							label string
						}{
							{"system", "monitor", "跟随系统"},
							{"light", "sun", "浅色"},
							{"dark", "moon", "深色"},
						} {
							selected := a.themeMode == opt.mode
							bg := ui.Color{}
							if selected {
								bg = t.Accent.Alpha(0.12)
							}
							item := ui.ButtonBase(c.Key("theme-opt-"+opt.mode)).Label(opt.label).
								FillWidth().Height(32).Padding(0, 10).Gap(8).Radius(7).
								AlignItems(ui.Center).Background(bg)
							item.Children(func() {
								ui.Icon(c, cryIcon.Must(opt.icon)).Size(14, 14).TextColor(t.Text)
								ui.Text(c, opt.label).FontSize(12).TextColor(t.Text).Grow(1)
								if selected {
									ui.Icon(c, cryIcon.Must("check")).Size(14, 14).TextColor(t.Accent)
								}
							})
							if item.Clicked() {
								a.setThemeMode(opt.mode)
								menuOpen = false
							}
						}
					})
				})
		})
		a.mu.Lock()
		a.themeMenuOpen = menuOpen
		a.mu.Unlock()
	})
}

// renderWindowHeader draws a single native-integrated title bar under the OS
// window controls, reserving c.TitleBar() insets (handles Windows, macOS,
// GTK/UKUI left or right button layouts, and fullscreen). Interactive buttons
// such as the theme switcher sit right next to the window controls while empty
// space retains native drag and double-click maximize behavior.
func (a *auroraApp) renderWindowHeader(c *ui.Context, t *ui.Theme, extraActions func()) {
	bar := c.TitleBar()
	width, _ := c.Size()
	left, right := bar.Left+8, bar.Right+8
	available := width - left - right
	showBrand := available >= 220

	ui.Row(c).Label("窗口顶部栏").FillWidth().Height(workspaceHeaderHeight(bar)).Shrink(0).
		Gap(8).Padding(0, right, 0, left).AlignItems(ui.Center).DragWindow().
		Background(t.Surface).Children(func() {
		if showBrand {
			ui.Row(c).Label("窗口标题").Gap(8).AlignItems(ui.Center).Shrink(0).Children(func() {
				a.renderBrandMark(c, 24)
				if available >= 320 {
					ui.Text(c, "AuroraOps").FontSize(13).Bold().TextColor(t.Text).SingleLine().Shrink(0)
				}
			})
		}
		ui.Box(c).Label("窗口拖动区域").Grow(1).MinWidth(24).Height(34)
		ui.Row(c).Label("顶部操作").Gap(4).Shrink(0).AlignItems(ui.Center).Children(func() {
			if extraActions != nil {
				extraActions()
			}
			a.renderThemeIconPicker(c, t)
		})
	})
}

func (a *auroraApp) renderUnregisteredShell(
	c *ui.Context,
	t *ui.Theme,
	svcOnline bool,
	svcErr string,
	st state.PublicStatus,
	diag service.DiagnosticsSnapshot,
	step int,
	mode string,
	showAdv bool,
	showOnbDiag bool,
	busy bool,
	nearbyLoading bool,
	nearbyReason string,
	candidates []service.NearbyServer,
	selectedID string,
	failure *onboardingFailure,
	fields []enrollclient.FieldDefinition,
	locations []enrollclient.EnrollmentLocation,
) {
	ui.Column(c).Fill().Background(t.Background).AlignItems(ui.Stretch).Justify(ui.Start).Children(func() {
		a.renderWindowHeader(c, t, func() {
			if showOnbDiag {
				if cryButton.TextButton(c.Key("onb-back-connect"), "返回连接").FontSize(12).Clicked() {
					a.mu.Lock()
					a.showOnboardingDiag = false
					a.mu.Unlock()
				}
			}
		})

		// Centered single-column workspace (no sidebar, no bottom UUID/IPC card, no duplicate logo)
		ui.Scroll(c).FillWidth().Grow(1).MinHeight(0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(500).Padding(28, 24).Gap(16).AlignItems(ui.Stretch).Justify(ui.Center).Children(func() {
				if !svcOnline {
					a.renderServiceOfflineCard(c, t, svcErr)
				}
				if showOnbDiag {
					a.renderDiagnosticsPage(c, t, st, diag, busy)
					return
				}

				ui.Column(c).FillWidth().Padding(30, 32).Gap(18).Radius(14).
					Background(t.Surface).Border(1, t.Border).AlignItems(ui.Stretch).Children(func() {
					// Step bar with generous breathing room, unified left baseline
					a.renderStepBar(c, t, step)

					if failure != nil && step == 1 {
						a.renderFailureScreen(c, t, failure, mode)
						return
					}

					if step == 1 {
						switch mode {
						case "manual":
							a.renderManualConnectView(c, t, showAdv, busy)
						case "token":
							a.renderSelectedServerTokenView(c, t, showAdv, busy)
						default:
							a.renderNearbyAirDropView(c, t, nearbyLoading, nearbyReason, candidates, selectedID)
						}
					} else if step == 2 {
						ui.Column(c).FillWidth().Gap(4).Children(func() {
							ui.Text(c, "填写设备资料").FontSize(18).Bold().TextColor(t.Text)
							ui.Text(c, "完成本机标识与设备密码设置后提交登记。").FontSize(12).TextColor(t.TextMuted)
						})
						a.inputField(c, t, "设备名称（必填）", "例如：研发楼-终端-01", &a.deviceNameInput, false)
						a.renderEnrollmentLocation(c, t, locations, busy)
						a.renderDynamicFields(c, t, fields)
						a.inputField(c, t, "设置设备密码（至少 6 位，仅用于本机编辑资料）", "请输入设备密码", &a.passwordInput, true)
						a.inputField(c, t, "确认设备密码", "请再次输入设备密码", &a.passwordConfirm, true)

						ui.Row(c).FillWidth().Gap(10).Children(func() {
							if cryButton.Outline(c.Key("btn-step2-back"), "上一步").Height(38).Padding(0, 16).Clicked() {
								a.mu.Lock()
								a.wizardStep = 1
								a.locationMenuOpen = false
								a.mu.Unlock()
							}
							submitLabel := "提交登记"
							if busy {
								submitLabel = "正在提交…"
							}
							if cryButton.Solid(c.Key("btn-step2-submit"), submitLabel).Grow(1).Height(38).Clicked() && !busy {
								a.submitEnrollment()
							}
						})
					} else {
						ui.Column(c).FillWidth().Gap(10).AlignItems(ui.Start).Children(func() {
							ui.Box(c).Size(44, 44).Radius(999).Center().Background(ui.Hex("#16a34a").Alpha(0.12)).Children(func() {
								ui.Icon(c, cryIcon.Must("check")).Size(22, 22).TextColor(ui.Hex("#16a34a"))
							})
							ui.Text(c, "设备已完成登记").FontSize(18).Bold().TextColor(t.Text)
							ui.Text(c, "设备已成功接入服务端，正在自动建立远程运维连接。").FontSize(13).TextColor(t.TextMuted)
						})
					}
				})
			})
		})
	})
}

func (a *auroraApp) renderStepBar(c *ui.Context, t *ui.Theme, step int) {
	items := []struct {
		num   int
		label string
	}{
		{1, "1 连接"},
		{2, "2 设备资料"},
		{3, "3 完成"},
	}
	ui.Row(c).FillWidth().Gap(12).Padding(0, 0, 4, 0).AlignItems(ui.Center).Justify(ui.Start).Children(func() {
		for i, item := range items {
			fg := t.TextMuted
			if step == item.num {
				fg = t.Accent
			} else if step > item.num {
				fg = t.Text
			}
			txt := ui.Text(c, item.label).FontSize(12).TextColor(fg)
			if step == item.num {
				txt.Bold()
			}
			if i < len(items)-1 {
				ui.Text(c, "/").FontSize(12).TextColor(t.Border)
			}
		}
	})
}

// renderNearbyAirDropView renders the AirDrop-inspired nearby server picker:
// circular icons + names side-by-side (never a table), or a dedicated empty state.
func (a *auroraApp) renderNearbyAirDropView(
	c *ui.Context,
	t *ui.Theme,
	loading bool,
	reason string,
	candidates []service.NearbyServer,
	selectedID string,
) {
	ui.Column(c).FillWidth().Gap(6).AlignItems(ui.Stretch).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Text(c, "附近的服务端").FontSize(18).Bold().TextColor(t.Text).Grow(1)
			statusHint := "局域网查找"
			if loading {
				statusHint = "正在查找…"
			} else if len(candidates) > 0 {
				statusHint = fmt.Sprintf("已发现 %d 个可信服务端", len(candidates))
			}
			ui.Text(c, statusHint).FontSize(12).TextColor(t.TextMuted)
		})
		ui.Text(c, "选择附近的服务端，点击「连接」继续完成设备注册。").
			FontSize(12).TextColor(t.TextMuted)
	})

	if len(candidates) == 0 {
		// Dedicated Empty State (never fakes discovery candidates)
		ui.Column(c).FillWidth().Padding(22, 16).Gap(10).Radius(12).
			Background(t.Background).Border(1, t.Border).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(52, 52).Radius(999).Center().Background(t.Accent.Alpha(0.10)).Children(func() {
				ui.Icon(c, cryIcon.Must("radar")).Size(24, 24).TextColor(t.Accent)
			})
			ui.Text(c, "未找到附近的服务端").FontSize(14).Bold().TextColor(t.Text)
			desc := nonEmpty(reason, "未在当前局域网发现 AuroraOps 服务端，请确认同网段服务端已运行，或点击「手动输入地址」。")
			ui.Text(c, desc).FontSize(12).TextColor(t.TextMuted).TextAlign(ui.Center)
			ui.Row(c).Gap(10).Padding(6, 0, 0, 0).AlignItems(ui.Center).Children(func() {
				if cryButton.Outline(c.Key("empty-rescan"), "重新查找").Height(36).Padding(0, 16).Clicked() {
					go a.refreshNearbyServers()
				}
				if cryButton.Solid(c.Key("empty-manual"), "手动输入地址").Height(36).Padding(0, 18).Clicked() {
					a.mu.Lock()
					a.onboardingMode = "manual"
					a.failure = nil
					a.mu.Unlock()
				}
			})
		})
	} else {
		// AirDrop-style horizontal row of circular server icons + names (no table)
		ui.Row(c).FillWidth().Padding(18, 12).Gap(18).Radius(12).
			Background(t.Background).Border(1, t.Border).AlignItems(ui.Start).Justify(ui.Center).Children(func() {
			for _, cand := range candidates {
				isSel := cand.ID == selectedID
				ringBorder := t.Border
				discBg := t.Surface
				iconColor := t.TextMuted
				if isSel {
					ringBorder = t.Accent
					discBg = t.Accent.Alpha(0.12)
					iconColor = t.Accent
				}
				item := ui.ButtonBase(c.Key("nearby-cand-"+cand.ID)).Label(cand.Name).
					Width(112).Padding(8, 6).Radius(10).
					Children(func() {
						ui.Column(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
							bw := float32(1)
							if isSel {
								bw = 2
							}
							ui.Box(c).Size(58, 58).Radius(999).Center().
								Background(discBg).Border(bw, ringBorder).Children(func() {
								ui.Icon(c, cryIcon.Must("server")).Size(24, 24).TextColor(iconColor)
							})
							nameTxt := ui.Text(c, cand.Name).FontSize(12).TextColor(t.Text).TextAlign(ui.Center)
							if isSel {
								nameTxt.Bold().TextColor(t.Accent)
							}
							if cand.OrgName != "" {
								ui.Text(c, cand.OrgName).FontSize(10).TextColor(t.TextMuted).TextAlign(ui.Center)
							}
						})
					})
				if item.Clicked() {
					a.mu.Lock()
					a.selectedNearbyID = cand.ID
					a.mu.Unlock()
				}
			}
		})

		// Primary action: Connect selected candidate -> proceed to enrollment code (no auto-connect!)
		connectLabel := "连接"
		if sel := a.selectedNearby(); sel != nil {
			connectLabel = "连接到 " + sel.Name
		}
		if cryButton.Solid(c.Key("nearby-connect"), connectLabel).FillWidth().Height(40).Clicked() {
			a.mu.Lock()
			sel := a.selectedNearby()
			if sel != nil {
				a.serverInput = sel.ServerURL
				a.onboardingMode = "token"
				a.failure = nil
			}
			a.mu.Unlock()
			if sel == nil {
				a.toast("请先点选一台附近的服务端")
			}
		}
	}

	// Quiet borderless secondary text links aligned to unified left baseline
	ui.Row(c).FillWidth().Gap(16).AlignItems(ui.Center).Justify(ui.Start).Children(func() {
		if len(candidates) > 0 {
			if cryButton.TextButton(c.Key("link-manual-from-nearby"), "手动输入地址").FontSize(12).TextColor(t.TextMuted).Clicked() {
				a.mu.Lock()
				a.onboardingMode = "manual"
				a.failure = nil
				a.mu.Unlock()
			}
			if cryButton.TextButton(c.Key("link-rescan-nearby"), "重新查找").FontSize(12).TextColor(t.TextMuted).Clicked() {
				go a.refreshNearbyServers()
			}
		}
		if cryButton.TextButton(c.Key("link-diag-nearby"), "诊断信息").FontSize(12).TextColor(t.TextMuted).Clicked() {
			a.mu.Lock()
			a.showOnboardingDiag = true
			a.mu.Unlock()
		}
	})
}

func (a *auroraApp) renderSelectedServerTokenView(c *ui.Context, t *ui.Theme, showAdv, busy bool) {
	serverName := a.serverInput
	if sel := a.selectedNearby(); sel != nil && sel.Name != "" {
		serverName = sel.Name + " (" + sel.ServerURL + ")"
	}
	ui.Column(c).FillWidth().Gap(4).Children(func() {
		ui.Text(c, "输入接入密码").FontSize(18).Bold().TextColor(t.Text)
		ui.Text(c, "目标服务端："+serverName).FontSize(12).TextColor(t.TextMuted)
	})

	a.inputField(c, t, "接入密码（关闭密码时可留空）", "若服务端开启了接入密码，请输入 6–20 位密码", &a.tokenInput, true)

	btnLabel := "连接"
	if busy {
		btnLabel = "正在校验连接…"
	}
	if cryButton.Solid(c.Key("btn-token-connect"), btnLabel).FillWidth().Height(40).Clicked() && !busy {
		a.probeAndFetchSchema()
	}

	a.renderOnboardingSecondaryLinks(c, t, showAdv, true)
	if showAdv {
		a.renderAdvancedCABox(c, t)
	}
}

func (a *auroraApp) renderManualConnectView(c *ui.Context, t *ui.Theme, showAdv, busy bool) {
	ui.Column(c).FillWidth().Gap(4).Children(func() {
		ui.Text(c, "手动连接服务端").FontSize(18).Bold().TextColor(t.Text)
		ui.Text(c, "填写服务端地址（若服务端开启接入密码请一并填写）完成连接。").FontSize(12).TextColor(t.TextMuted)
	})

	a.inputField(c, t, "服务端地址", "http:// 或 https:// 服务端地址", &a.serverInput, false)
	a.inputField(c, t, "接入密码（关闭密码时可留空）", "若服务端开启了接入密码，请输入 6–20 位密码", &a.tokenInput, true)

	btnLabel := "连接"
	if busy {
		btnLabel = "正在校验连接…"
	}
	if cryButton.Solid(c.Key("btn-manual-connect"), btnLabel).FillWidth().Height(40).Clicked() && !busy {
		a.probeAndFetchSchema()
	}

	a.renderOnboardingSecondaryLinks(c, t, showAdv, true)
	if showAdv {
		a.renderAdvancedCABox(c, t)
	}
}

func (a *auroraApp) renderOnboardingSecondaryLinks(c *ui.Context, t *ui.Theme, showAdv, showBackNearby bool) {
	advLabel := "高级设置"
	if showAdv {
		advLabel = "收起高级设置"
	}
	ui.Row(c).FillWidth().Gap(16).AlignItems(ui.Center).Justify(ui.Start).Children(func() {
		if showBackNearby {
			if cryButton.TextButton(c.Key("link-back-nearby"), "附近的服务端").FontSize(12).TextColor(t.TextMuted).Clicked() {
				a.mu.Lock()
				a.onboardingMode = "nearby"
				a.failure = nil
				a.mu.Unlock()
			}
		}
		if cryButton.TextButton(c.Key("link-adv"), advLabel).FontSize(12).TextColor(t.TextMuted).Clicked() {
			a.mu.Lock()
			a.showAdvanced = !a.showAdvanced
			a.mu.Unlock()
		}
		if cryButton.TextButton(c.Key("link-diag"), "诊断信息").FontSize(12).TextColor(t.TextMuted).Clicked() {
			a.mu.Lock()
			a.showOnboardingDiag = true
			a.mu.Unlock()
		}
	})
}

func (a *auroraApp) renderAdvancedCABox(c *ui.Context, t *ui.Theme) {
	ui.Column(c).FillWidth().Padding(14, 16).Gap(8).Radius(10).
		Background(t.Background).Border(1, t.Border).Children(func() {
		a.inputField(c, t, "组织 CA 证书路径（可选，不关闭证书校验）", "/etc/auroraops/ca.pem", &a.caCertInput, false)
		ui.Text(c, "支持内网 HTTP 及 HTTPS（HTTPS 将强制校验证书链，私有 CA 可配置根证书）。").
			FontSize(11).TextColor(t.TextMuted)
	})
}

// renderFailureScreen renders dedicated actionable failure views for discovery
// error, untrusted TLS certificate, connection failure, and invalid enrollment token.
func (a *auroraApp) renderFailureScreen(c *ui.Context, t *ui.Theme, f *onboardingFailure, prevMode string) {
	iconName := "alert-triangle"
	tint := ui.Hex("#dc2626")
	switch f.Kind {
	case "cert_untrusted":
		iconName = "shield-alert"
		tint = ui.Hex("#d97706")
	case "token_invalid":
		iconName = "key-round"
		tint = ui.Hex("#d97706")
	case "connect_failed":
		iconName = "wifi-off"
		tint = ui.Hex("#dc2626")
	case "discovery_error":
		iconName = "radar"
		tint = ui.Hex("#d97706")
	}

	ui.Column(c).FillWidth().Gap(14).AlignItems(ui.Start).Children(func() {
		ui.Box(c).Size(46, 46).Radius(999).Center().Background(tint.Alpha(0.12)).Children(func() {
			ui.Icon(c, cryIcon.Must(iconName)).Size(22, 22).TextColor(tint)
		})
		ui.Column(c).FillWidth().Gap(6).Children(func() {
			ui.Text(c, f.Title).FontSize(17).Bold().TextColor(t.Text)
			ui.Text(c, f.Summary).FontSize(13).TextColor(t.TextMuted)
		})
		if f.TargetURL != "" {
			ui.Column(c).FillWidth().Padding(10, 12).Gap(4).Radius(8).
				Background(t.Background).Border(1, t.Border).Children(func() {
				ui.Text(c, "已保留目标服务端").FontSize(11).TextColor(t.TextMuted)
				ui.Text(c, f.TargetURL).FontSize(12).Bold().TextColor(t.Text)
			})
		}

		// Action buttons tailored to each failure kind
		ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
			switch f.Kind {
			case "discovery_error":
				if cryButton.Solid(c.Key("fail-disc-retry"), "重新查找").Height(38).Padding(0, 18).Clicked() {
					a.mu.Lock()
					a.failure = nil
					a.mu.Unlock()
					go a.refreshNearbyServers()
				}
				if cryButton.Outline(c.Key("fail-disc-manual"), "手动输入地址").Height(38).Padding(0, 16).Clicked() {
					a.mu.Lock()
					a.failure = nil
					a.onboardingMode = "manual"
					a.mu.Unlock()
				}

			case "cert_untrusted":
				if cryButton.Solid(c.Key("fail-cert-ca"), "配置组织 CA 证书").Height(38).Padding(0, 18).Clicked() {
					a.mu.Lock()
					a.failure = nil
					a.showAdvanced = true
					if prevMode == "nearby" {
						a.onboardingMode = "manual"
					}
					a.mu.Unlock()
				}
				if cryButton.Outline(c.Key("fail-cert-retry"), "重试连接").Height(38).Padding(0, 16).Clicked() {
					a.probeAndFetchSchema()
				}

			case "token_invalid":
				if cryButton.Solid(c.Key("fail-tok-reenter"), "重新输入密码").Height(38).Padding(0, 18).Clicked() {
					a.mu.Lock()
					a.failure = nil
					a.tokenInput = ""
					if prevMode == "nearby" {
						a.onboardingMode = "token"
					}
					a.mu.Unlock()
				}
				if cryButton.Outline(c.Key("fail-tok-back"), "返回选择").Height(38).Padding(0, 16).Clicked() {
					a.mu.Lock()
					a.failure = nil
					a.onboardingMode = "nearby"
					a.mu.Unlock()
				}

			default: // connect_failed
				if cryButton.Solid(c.Key("fail-conn-retry"), "重试连接").Height(38).Padding(0, 18).Clicked() {
					a.probeAndFetchSchema()
				}
				if cryButton.Outline(c.Key("fail-conn-edit"), "修改地址").Height(38).Padding(0, 16).Clicked() {
					a.mu.Lock()
					a.failure = nil
					a.onboardingMode = "manual"
					a.mu.Unlock()
				}
			}
		})

		ui.Row(c).FillWidth().Gap(16).AlignItems(ui.Center).Children(func() {
			if cryButton.TextButton(c.Key("fail-back-nearby"), "返回选择服务端").FontSize(12).TextColor(t.TextMuted).Clicked() {
				a.mu.Lock()
				a.failure = nil
				a.onboardingMode = "nearby"
				a.mu.Unlock()
			}
			if cryButton.TextButton(c.Key("fail-open-diag"), "查看诊断信息").FontSize(12).TextColor(t.TextMuted).Clicked() {
				a.mu.Lock()
				a.showOnboardingDiag = true
				a.mu.Unlock()
			}
		})
	})
}

func (a *auroraApp) renderRegisteredHeader(c *ui.Context, t *ui.Theme, svcOnline bool, st state.PublicStatus) {
	a.renderWindowHeader(c, t, func() {
		statusText := "已登记 · 等待连接"
		dotColor := t.Warning
		if !svcOnline {
			statusText = "后台服务未连接"
			dotColor = t.Danger
		} else if st.Online {
			statusText = "已连接"
			if st.Transport != "" {
				statusText = fmt.Sprintf("已连接（%s）", strings.ToUpper(st.Transport))
			}
			dotColor = t.Success
		}
		ui.Box(c).Size(28, 28).Shrink(0).Center().Role(ui.RoleStatus).Label(statusText).Tooltip(statusText).Children(func() {
			ui.Box(c).Size(14, 14).Radius(999).Background(dotColor.Alpha(0.18)).Center().Children(func() {
				ui.Box(c).Size(8, 8).Radius(999).Background(dotColor)
			})
		})
	})
}

func (a *auroraApp) renderSidebar(c *ui.Context, t *ui.Theme, pendingDiag int, page string, chatUnread int) {
	ui.Column(c).Width(196).FillHeight().Shrink(0).Padding(14, 10).Gap(4).
		Background(t.Surface).BorderWidth(0, 1, 0, 0).BorderColor(t.Border).AlignItems(ui.Stretch).Children(func() {
		a.navItem(c, t, "home", "home", "首页", "", page == "home")
		badge := ""
		if chatUnread > 0 {
			badge = strconv.Itoa(chatUnread)
		}
		a.navItem(c, t, "chat", "bell", "协助与消息", badge, page == "chat")
		a.navItem(c, t, "profile", "settings", "设备资料", "", page == "profile")
		badge = ""
		if pendingDiag > 0 {
			badge = fmt.Sprintf("%d", pendingDiag)
		}
		a.navItem(c, t, "diagnostics", "terminal", "诊断日志", badge, page == "diagnostics")
		ui.Box(c).FillWidth().Height(1).Background(t.Border)
		a.navItem(c, t, "about", "info", "关于", "", page == "about")
	})
}

func (a *auroraApp) renderTopNav(c *ui.Context, t *ui.Theme, page string, chatUnread int) {
	ui.Row(c).FillWidth().Padding(8, 12).Gap(6).Background(t.Surface).BorderWidth(0, 0, 1, 0).BorderColor(t.Border).Children(func() {
		a.navItem(c, t, "home", "home", "首页", "", page == "home")
		badge := ""
		if chatUnread > 0 {
			badge = strconv.Itoa(chatUnread)
		}
		a.navItem(c, t, "chat", "bell", "协助与消息", badge, page == "chat")
		a.navItem(c, t, "profile", "settings", "设备资料", "", page == "profile")
		a.navItem(c, t, "diagnostics", "terminal", "诊断日志", "", page == "diagnostics")
		a.navItem(c, t, "about", "info", "关于", "", page == "about")
	})
}

func (a *auroraApp) navItem(c *ui.Context, t *ui.Theme, id, iconName, label, badge string, active bool) {
	bg := ui.Color{}
	fg := t.TextMuted
	if active {
		bg = t.Accent.Alpha(0.12)
		fg = t.Text
	}
	row := ui.Row(c.Key("nav-"+id)).FillWidth().Padding(8, 10).Gap(9).Radius(8).AlignItems(ui.Center).Background(bg)
	row.Children(func() {
		ind := ui.Color{}
		if active {
			ind = t.Accent
		}
		ui.Box(c).Size(3, 14).Radius(2).Background(ind)
		cryDisplay.IconView(c, iconName, cryDisplay.IconViewOptions{Size: 15})
		txt := ui.Text(c, label).FontSize(13).TextColor(fg).Grow(1)
		if active {
			txt.Bold()
		}
		if badge != "" {
			cryDisplay.Badge(c, badge, cryDisplay.BadgeOptions{Variant: cryDisplay.BadgeNeutral})
		}
	})
	if row.Clicked() {
		a.mu.Lock()
		a.page = id
		a.mu.Unlock()
		if id == "profile" {
			a.loadServerProfile()
		}
	}
}

func (a *auroraApp) renderServiceOfflineCard(c *ui.Context, t *ui.Theme, svcErr string) {
	ui.Column(c).FillWidth().Padding(14, 16).Gap(6).Radius(12).
		Background(t.Surface).Border(1, ui.Hex("#ef4444")).Children(func() {
		ui.Text(c, "后台守护服务未连接，请确认 auroraops-client 服务正在运行").FontSize(13).Bold().TextColor(ui.Hex("#ef4444"))
		ui.Text(c, svcErr).FontSize(12).TextColor(t.TextMuted)
		if cryButton.Outline(c.Key("retry-ipc"), "重新检测服务").Height(32).Padding(0, 12).Clicked() {
			go a.refreshFromService()
		}
	})
}

func (a *auroraApp) renderEnrolledHome(c *ui.Context, t *ui.Theme, st state.PublicStatus, diag service.DiagnosticsSnapshot) {
	a.mu.Lock()
	chatUnread := a.chatUnread
	chatCount := len(a.chatMessages)
	curStyle := a.trayStyle
	a.mu.Unlock()

	statusLabel := "待连接"
	statusBg, statusFg := ui.Hex("#FEF3C7"), ui.Hex("#92400E")
	if st.ManagementConnected {
		statusLabel = "在线 · 通道已建立"
		if st.Transport != "" {
			statusLabel += "（" + strings.ToUpper(st.Transport) + "）"
		}
		statusBg, statusFg = ui.Hex("#DCFCE7"), ui.Hex("#166534")
	} else if st.Online {
		statusLabel = "在线 · 重连中"
	}

	ui.Column(c).FillWidth().Padding(14, 16).Gap(8).Radius(12).Background(t.Surface).Border(1, t.Border).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
			ui.Text(c, fmt.Sprintf("%s (设备 #%d)", nonEmpty(st.DeviceName, "已登记设备"), st.DeviceID)).FontSize(16).Bold().TextColor(t.Text)
			ui.Box(c).Padding(2, 8).Radius(999).Background(statusBg).Children(func() {
				ui.Text(c, statusLabel).FontSize(11).TextColor(statusFg)
			})
			ui.Box(c).Grow(1)
			ui.Text(c, "v"+a.opts.Version).FontSize(11).TextColor(t.TextMuted)
		})
		ui.Text(c, "服务端："+st.ServerURL).FontSize(12).TextColor(t.TextMuted)
		if !st.ManagementConnected && strings.TrimSpace(st.LastError) != "" {
			ui.Box(c).FillWidth().Padding(6, 10).Radius(8).Background(ui.Hex("#FEE2E2")).Children(func() {
				ui.Text(c, "最近异常："+st.LastError).FontSize(11).TextColor(ui.Hex("#B91C1C"))
			})
		}
		ui.Row(c).FillWidth().Wrap().Gap(8).Padding(4, 0, 0, 0).Children(func() {
			if cryButton.Solid(c.Key("home-support"), "申请远程协助").Height(34).Padding(0, 16).Clicked() {
				a.mu.Lock()
				a.showSupportBar = true
				a.mu.Unlock()
				a.openChat()
			}
			chatLabel := "协助与消息"
			if chatUnread > 0 {
				chatLabel += fmt.Sprintf(" (%d)", chatUnread)
			}
			if cryButton.Outline(c.Key("home-chat"), chatLabel).Height(34).Padding(0, 14).Clicked() {
				a.openChat()
			}
			if cryButton.Outline(c.Key("home-open-profile"), "设备资料").Height(34).Padding(0, 14).Clicked() {
				a.mu.Lock()
				a.page = "profile"
				a.mu.Unlock()
				a.loadServerProfile()
			}
			if cryButton.Outline(c.Key("home-open-diag"), fmt.Sprintf("诊断日志（待上报 %d）", diag.PendingCount)).Height(34).Padding(0, 12).Clicked() {
				a.mu.Lock()
				a.page = "diagnostics"
				a.mu.Unlock()
				a.notifyUI()
			}
		})
	})

	ui.Column(c).FillWidth().Padding(14, 16).Gap(8).Radius(12).Background(t.Surface).Border(1, t.Border).Children(func() {
		ui.Text(c, "运行与资产摘要").FontSize(13).Bold().TextColor(t.Text)
		locText := nonEmpty(strings.TrimSpace(st.Location), "未分配位置")
		uuidShort := st.DeviceUUID
		if len(uuidShort) > 12 {
			uuidShort = uuidShort[:12] + "…"
		}
		ui.Text(c, fmt.Sprintf("位置：%s · 资料版本：v%d · 设备标识：%s", locText, st.ProfileVersion, uuidShort)).FontSize(12).TextColor(t.TextMuted)
		ui.Text(c, fmt.Sprintf("局域网发现：%s · 待上报日志：%d 条 · 会话消息：%d 条",
			boolLabel(st.UDPAvailable, "可用", "未启用"), diag.PendingCount, chatCount)).FontSize(11).TextColor(t.TextMuted)
	})

	ui.Column(c).FillWidth().Padding(14, 16).Gap(8).Radius(12).Background(t.Surface).Border(1, t.Border).Children(func() {
		ui.Text(c, "托盘图标与后台常驻").FontSize(13).Bold().TextColor(t.Text)
		ui.Text(c, "关闭窗口后后台服务与远程协助通道继续运行").FontSize(12).TextColor(t.TextMuted)
		ui.Row(c).Gap(8).Children(func() {
			for _, opt := range []struct {
				style TrayIconStyle
				label string
			}{
				{TrayStyleColor, "彩色"},
				{TrayStyleMono, "黑白"},
				{TrayStyleSystem, "跟随系统"},
			} {
				appearance := cryButton.Outline
				if curStyle == opt.style {
					appearance = cryButton.Solid
				}
				if appearance(c.Key("tray-ui-"+string(opt.style)), opt.label).Height(32).Padding(0, 14).Clicked() {
					a.setTrayStyle(opt.style)
				}
			}
		})
	})
}

func (a *auroraApp) renderProfileLocationTree(c *ui.Context, t *ui.Theme, busy bool) {
	a.mu.Lock()
	nodes := append([]enrollclient.ClientLocationNode(nil), a.profileLocations...)
	selectedID := a.profileLocationID
	open := a.profileLocTreeOpen
	a.mu.Unlock()

	if len(nodes) == 0 {
		a.inputField(c, t, "所属位置（可选）", "暂未配置位置目录，可留空或填写备注", &a.locationInput, false)
		return
	}

	selectedLabel := "不绑定位置"
	for _, n := range nodes {
		if n.ID == selectedID {
			if n.Path != "" {
				selectedLabel = n.Path
			} else {
				selectedLabel = n.Name
			}
			break
		}
	}

	ui.Column(c).FillWidth().Gap(6).Children(func() {
		ui.Text(c, "所属位置").FontSize(12).Bold().TextColor(t.Text)
		trigger := ui.Row(c.Key("profile-loc-trigger")).FillWidth().Height(36).Padding(0, 12).
			Radius(8).Background(t.Background).Border(1, t.Border).AlignItems(ui.Center).Gap(8)
		trigger.Children(func() {
			txtColor := t.Text
			if selectedID == 0 {
				txtColor = t.TextMuted
			}
			ui.Text(c, selectedLabel).FontSize(13).TextColor(txtColor).Grow(1)
			chevron := "▸"
			if open {
				chevron = "▾"
			}
			ui.Text(c, chevron).FontSize(12).TextColor(t.TextMuted)
		})
		if trigger.Clicked() && !busy {
			a.mu.Lock()
			a.profileLocTreeOpen = !a.profileLocTreeOpen
			a.mu.Unlock()
		}

		if open {
			byParent := make(map[uint64][]enrollclient.ClientLocationNode)
			exists := make(map[uint64]bool, len(nodes))
			for _, n := range nodes {
				exists[n.ID] = true
			}
			for _, n := range nodes {
				pid := n.PID
				if pid != 0 && !exists[pid] {
					pid = 0
				}
				byParent[pid] = append(byParent[pid], n)
			}

			ui.Column(c).FillWidth().Padding(6).Gap(2).Radius(8).
				Background(t.Background).Border(1, t.Border).Children(func() {
				// Unbind option
				noneRow := ui.Row(c.Key("loc-tree-none")).FillWidth().Padding(6, 10).Radius(6).AlignItems(ui.Center)
				if selectedID == 0 {
					noneRow.Background(t.Accent.Alpha(0.14))
				}
				noneRow.Children(func() {
					ui.Text(c, "不绑定位置").FontSize(12).TextColor(t.TextMuted)
				})
				if noneRow.Clicked() {
					a.mu.Lock()
					a.profileLocationID = 0
					a.locationInput = ""
					a.profileLocTreeOpen = false
					a.mu.Unlock()
				}

				var walk func(pid uint64, depth int)
				walk = func(pid uint64, depth int) {
					if depth > 8 {
						return
					}
					for _, node := range byParent[pid] {
						children := byParent[node.ID]
						hasChildren := len(children) > 0
						a.mu.Lock()
						collapsed := a.profileLocCollapsed[node.ID]
						a.mu.Unlock()
						isSel := node.ID == selectedID

						row := ui.Row(c.Key(fmt.Sprintf("loc-node-%d", node.ID))).FillWidth().
							Padding(5, 8, 5, float32(8+depth*16)).Gap(6).Radius(6).AlignItems(ui.Center)
						if isSel {
							row.Background(t.Accent.Alpha(0.16))
						}
						row.Children(func() {
							if hasChildren {
								mark := "▾"
								if collapsed {
									mark = "▸"
								}
								tog := ui.Box(c.Key(fmt.Sprintf("loc-tog-%d", node.ID))).Size(18, 18).Center().Radius(4)
								tog.Children(func() {
									ui.Text(c, mark).FontSize(11).TextColor(t.TextMuted)
								})
								if tog.Clicked() {
									a.mu.Lock()
									a.profileLocCollapsed[node.ID] = !collapsed
									a.mu.Unlock()
								}
							} else {
								ui.Box(c).Size(18, 18)
							}
							lbl := ui.Text(c, node.Name).FontSize(12).Grow(1)
							if isSel {
								lbl.Bold().TextColor(t.Accent)
							} else {
								lbl.TextColor(t.Text)
							}
						})
						if row.Clicked() {
							a.mu.Lock()
							a.profileLocationID = node.ID
							a.locationInput = node.Path
							a.profileLocTreeOpen = false
							a.mu.Unlock()
						}
						if hasChildren && !collapsed {
							walk(node.ID, depth+1)
						}
					}
				}
				walk(0, 0)
			})
		}
	})
}

func (a *auroraApp) renderPasswordConfirmModal(c *ui.Context, t *ui.Theme, busy bool) {
	a.mu.Lock()
	open := a.passwordModalOpen
	mode := a.passwordModalMode
	a.mu.Unlock()
	if !open {
		return
	}

	title := "验证设备密码"
	desc := "请输入当前本机设备密码以保存设备资料更改。"
	confirmLabel := "确认保存"
	isDanger := false
	if mode == "unregister" {
		title = "确认取消注册"
		desc = "取消注册后，本机将与当前管理端解除绑定并停止远程运维连接，可随时重新接入其他服务端。"
		confirmLabel = "确认取消注册"
		isDanger = true
	}

	openFlag := open
	cryOverlay.Modal(c.Key("device-pwd-modal"), title, &openFlag, cryOverlay.ModalOptions{Close: "取消"}, func() {
		ui.Column(c).FillWidth().Gap(12).Children(func() {
			ui.Text(c, desc).FontSize(12).TextColor(t.TextMuted)
			a.inputField(c, t, "本机设备密码", "请输入当前设备密码", &a.editPassword, true)
			ui.Row(c).FillWidth().Gap(8).Justify(ui.End).Padding(4, 0, 0, 0).Children(func() {
				if cryButton.Outline(c.Key("pwd-modal-cancel"), "取消").Height(34).Padding(0, 14).Clicked() {
					openFlag = false
				}
				if isDanger {
					if cryButton.Solid(c.Key("pwd-modal-confirm"), confirmLabel).Height(34).Padding(0, 16).Clicked() && !busy {
						a.unregisterDevice()
					}
				} else {
					if cryButton.Solid(c.Key("pwd-modal-confirm"), confirmLabel).Height(34).Padding(0, 16).Clicked() && !busy {
						a.saveProfileChanges()
					}
				}
			})
		})
	})
	if !openFlag {
		a.mu.Lock()
		a.passwordModalOpen = false
		a.editPassword = ""
		a.mu.Unlock()
	}
}

func (a *auroraApp) renderProfilePage(c *ui.Context, t *ui.Theme, st state.PublicStatus, fields []enrollclient.FieldDefinition, busy bool) {
	ui.Column(c).FillWidth().Padding(22, 24).Gap(14).Radius(12).
		Background(t.Surface).Border(1, t.Border).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Text(c, "设备资料").FontSize(15).Bold().Grow(1)
			if cryButton.Outline(c.Key("btn-reload-profile"), "刷新").Height(32).Padding(0, 14).Clicked() {
				a.loadServerProfile()
			}
		})
		a.inputField(c, t, "设备名称", "设备名称", &a.deviceNameInput, false)
		a.renderProfileLocationTree(c, t, busy)
		a.renderDynamicFields(c, t, fields)

		ui.Row(c).FillWidth().Gap(10).Padding(4, 0, 0, 0).Children(func() {
			if cryButton.Solid(c.Key("btn-save-profile"), "保存资料").Height(36).Padding(0, 18).Clicked() && !busy {
				a.openPasswordModal("save_profile")
			}
		})
	})

	ui.Column(c).FillWidth().Padding(22, 24).Gap(12).Radius(12).
		Background(t.Surface).Border(1, t.Border).Children(func() {
		ui.Text(c, "修改设备密码").FontSize(15).Bold().TextColor(t.Text)
		ui.Text(c, "设备密码用于保护本机资料修改与取消注册操作。").
			FontSize(12).TextColor(t.TextMuted)
		a.inputField(c, t, "当前设备密码", "请输入当前设备密码", &a.oldPwdInput, true)
		a.inputField(c, t, "新设备密码（至少 6 位）", "请输入新设备密码", &a.newPwdInput, true)
		a.inputField(c, t, "确认新设备密码", "请再次输入新设备密码", &a.confirmNewPwd, true)

		if cryButton.Outline(c.Key("btn-change-device-pwd"), "更新密码").Height(36).Padding(0, 18).Clicked() && !busy {
			a.changeDevicePassword()
		}
	})

	ui.Column(c).FillWidth().Padding(22, 24).Gap(10).Radius(12).
		Background(t.Surface).Border(1, t.Border).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(12).Children(func() {
			ui.Column(c).Grow(1).Gap(4).Children(func() {
				ui.Text(c, "取消注册").FontSize(15).Bold().TextColor(t.Text)
				ui.Text(c, "解除当前设备与管理服务端的绑定关系，解绑后可重新接入其他组织。").
					FontSize(12).TextColor(t.TextMuted)
			})
			if cryButton.Outline(c.Key("btn-unregister-device"), "取消注册").Height(36).Padding(0, 16).Clicked() && !busy {
				a.openPasswordModal("unregister")
			}
		})
	})
}

func (a *auroraApp) renderDiagnosticsPage(c *ui.Context, t *ui.Theme, st state.PublicStatus, diag service.DiagnosticsSnapshot, busy bool) {
	ui.Column(c).FillWidth().Padding(22, 24).Gap(12).Radius(12).
		Background(t.Surface).Border(1, t.Border).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Text(c, "诊断日志").FontSize(15).Bold().Grow(1)
			if st.Enrolled {
				if cryButton.Solid(c.Key("btn-flush-diag"), "立即上报").Height(32).Padding(0, 14).Clicked() && !busy {
					a.flushDiagnostics()
				}
			}
		})
		ui.Text(c, "设备标识："+nonEmpty(st.DeviceUUID, "等待服务")).FontSize(12).TextColor(t.Text)
		ui.Text(c, fmt.Sprintf("服务版本：%s  ·  待上报 %d 条  ·  上次上报：%s", a.opts.Version, diag.PendingCount, nonEmpty(diag.LastDiagUploadAt, "尚未上报"))).
			FontSize(12).TextColor(t.TextMuted)
		if diag.LastError != "" {
			ui.Text(c, "最近错误："+diag.LastError).FontSize(12).TextColor(ui.Hex("#ef4444"))
		}

		entries := a.logs.Snapshot()
		lines := make([]string, 0, len(entries)+len(diag.PendingEvents))
		for _, e := range diag.PendingEvents {
			lines = append(lines, fmt.Sprintf("[QUEUE %s] %s: %s", strings.ToUpper(e.Level), e.Category, e.Message))
		}
		for _, e := range entries {
			lines = append(lines, fmt.Sprintf("%s [%s] %s", e.Time.Format("15:04:05"), e.Level, e.Text))
		}
		if len(lines) == 0 {
			lines = []string{"暂无诊断事件"}
		}
		cryCode.Terminal(c.Key("diag-terminal"), "auroraops · diagnostics", lines, cryCode.TerminalOptions{
			Height: 210,
			Prompt: "diag>",
		}).FillWidth()
	})
}

func (a *auroraApp) renderAboutPage(c *ui.Context, t *ui.Theme) {
	ui.Column(c).FillWidth().Padding(24, 26).Gap(12).Radius(12).
		Background(t.Surface).Border(1, t.Border).AlignItems(ui.Start).Children(func() {
		ui.Text(c, "关于 AuroraOps").FontSize(16).Bold().TextColor(t.Text)
		ui.Text(c, fmt.Sprintf("版本：%s %s", productEditionLabel, a.opts.Version)).FontSize(13).TextColor(t.Text)
		ui.Text(c, "客户端采用后台服务与桌面界面进程隔离设计，关闭界面不会影响已纳管设备的后台运行。").
			FontSize(12).TextColor(t.TextMuted)
	})
}

func (a *auroraApp) renderEnrollmentLocation(c *ui.Context, t *ui.Theme, locations []enrollclient.EnrollmentLocation, busy bool) {
	options, index := enrollmentLocationChoices(locations)
	if len(options) == 1 {
		a.inputField(c, t, "设备位置备注（可选）", "可留空", &a.locationInput, false)
		return
	}

	a.mu.Lock()
	currentID, open := a.locationChoice, a.locationMenuOpen
	a.mu.Unlock()
	chosen := 0
	for i, id := range index {
		if id == currentID {
			chosen = i
			break
		}
	}
	ui.Column(c).FillWidth().Gap(5).Children(func() {
		ui.Text(c, "设备位置（可选）").FontSize(12).Bold().TextColor(t.Text)
		if busy {
			ui.Text(c, options[chosen]).FontSize(12).TextColor(t.TextMuted)
			return
		}
		cryOverlay.SelectMenu(c.Key("enrollment-location"), "设备位置", options, &chosen, &open, cryOverlay.SelectMenuOptions{
			Search: "搜索可用位置", Empty: "没有匹配的位置",
		})
	})
	a.mu.Lock()
	a.locationChoice, a.locationMenuOpen = index[chosen], open
	a.mu.Unlock()
	if index[chosen] == 0 {
		a.inputField(c, t, "设备位置备注（可选）", "可留空", &a.locationInput, false)
	} else {
		ui.Text(c, "登记成功后会绑定组织位置；此处不修改位置备注。").FontSize(11).TextColor(t.TextMuted)
	}
}

func (a *auroraApp) renderDynamicFields(c *ui.Context, t *ui.Theme, fields []enrollclient.FieldDefinition) {
	for _, f := range fields {
		var cfg fieldConfig
		if f.ConfigJSON != "" {
			_ = json.Unmarshal([]byte(f.ConfigJSON), &cfg)
		}
		reqMark := ""
		if f.Required {
			reqMark = " *"
		}
		label := f.Label + reqMark
		switch f.FieldType {
		case "single_select":
			a.mu.Lock()
			ptr := a.textFieldInputs[f.FieldKey]
			if ptr == nil {
				s := ""
				ptr = &s
				a.textFieldInputs[f.FieldKey] = ptr
			}
			a.mu.Unlock()
			ui.Text(c, label).FontSize(12).Bold()
			ui.Row(c).Gap(8).Children(func() {
				for _, opt := range cfg.Options {
					if *ptr == opt.Value {
						if cryButton.Solid(c.Key("sel-"+f.FieldKey+"-"+opt.Value), opt.Label).Height(32).Padding(0, 12).Clicked() {
							*ptr = opt.Value
						}
					} else {
						if cryButton.Outline(c.Key("sel-"+f.FieldKey+"-"+opt.Value), opt.Label).Height(32).Padding(0, 12).Clicked() {
							*ptr = opt.Value
						}
					}
				}
			})

		case "multi_select":
			a.mu.Lock()
			m := a.multiFieldInputs[f.FieldKey]
			if m == nil {
				m = map[string]bool{}
				a.multiFieldInputs[f.FieldKey] = m
			}
			a.mu.Unlock()
			ui.Text(c, label+"（可多选）").FontSize(12).Bold()
			ui.Row(c).Gap(8).Children(func() {
				for _, opt := range cfg.Options {
					if m[opt.Value] {
						if cryButton.Solid(c.Key("msel-"+f.FieldKey+"-"+opt.Value), opt.Label).Height(32).Padding(0, 12).Clicked() {
							m[opt.Value] = false
						}
					} else {
						if cryButton.Outline(c.Key("msel-"+f.FieldKey+"-"+opt.Value), opt.Label).Height(32).Padding(0, 12).Clicked() {
							m[opt.Value] = true
						}
					}
				}
			})

		case "region":
			a.mu.Lock()
			ri := a.regionInputs[f.FieldKey]
			if ri == nil {
				ri = &regionInput{}
				a.regionInputs[f.FieldKey] = ri
			}
			a.mu.Unlock()
			ui.Text(c, label+"（省 / 市代码与名称）").FontSize(12).Bold()
			ui.Row(c).FillWidth().Gap(8).Children(func() {
				ui.TextInput(c.Key("rpcode-"+f.FieldKey), &ri.ProvinceCode).Grow(1).Height(36).Placeholder("省代码").Padding(0, 10).Radius(8).Background(t.Background).Border(1, t.Border)
				ui.TextInput(c.Key("rpname-"+f.FieldKey), &ri.ProvinceName).Grow(1).Height(36).Placeholder("省名称").Padding(0, 10).Radius(8).Background(t.Background).Border(1, t.Border)
				ui.TextInput(c.Key("rccode-"+f.FieldKey), &ri.CityCode).Grow(1).Height(36).Placeholder("市代码").Padding(0, 10).Radius(8).Background(t.Background).Border(1, t.Border)
				ui.TextInput(c.Key("rcname-"+f.FieldKey), &ri.CityName).Grow(1).Height(36).Placeholder("市名称").Padding(0, 10).Radius(8).Background(t.Background).Border(1, t.Border)
			})

		case "image":
			a.mu.Lock()
			ids := append([]string(nil), a.imageFieldIDs[f.FieldKey]...)
			a.mu.Unlock()
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
				ui.Text(c, fmt.Sprintf("%s（已上传 %d 张）", label, len(ids))).FontSize(12).Bold().Grow(1)
				if cryButton.Outline(c.Key("img-pick-"+f.FieldKey), "选择并上传图片").Height(32).Padding(0, 12).Clicked() {
					a.pickAndStageImage(f.FieldKey, cfg.AllowMultiple || cfg.MaxImages > 1)
				}
			})

		default:
			a.mu.Lock()
			ptr := a.textFieldInputs[f.FieldKey]
			if ptr == nil {
				s := ""
				ptr = &s
				a.textFieldInputs[f.FieldKey] = ptr
			}
			a.mu.Unlock()
			placeholder := f.Description
			if placeholder == "" {
				placeholder = "请输入 " + f.Label
			}
			a.inputField(c, t, label, placeholder, ptr, false)
		}
	}
}

func (a *auroraApp) inputField(c *ui.Context, t *ui.Theme, label, placeholder string, val *string, password bool) {
	ui.Column(c).FillWidth().Gap(6).Children(func() {
		ui.Text(c, label).FontSize(12).Bold().TextColor(t.Text)
		inp := ui.TextInput(c.Key("in-"+label), val).FillWidth().Height(38).
			Placeholder(placeholder).Padding(0, 12).Radius(8).
			Background(t.Background).Border(1, t.Border)
		if password {
			inp.Password()
		}
	})
}

func nonEmpty(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return v
}

func boolLabel(v bool, yes, no string) string {
	if v {
		return yes
	}
	return no
}

var ErrGUINotBuilt = errors.New("gui support not compiled into this binary")
