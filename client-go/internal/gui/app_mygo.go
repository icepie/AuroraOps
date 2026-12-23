//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

// Native MyGo 1.0 + CrychicUI desktop client for AuroraOps (稳定版).
// Uses retained signal-based MyGo 1.0 UI and github.com/icepie/CrychicUI
// components with strict IPC v1 isolation from the background service process.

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
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	cryButton "github.com/icepie/CrychicUI/button"
	cryCode "github.com/icepie/CrychicUI/code"
	cryDisplay "github.com/icepie/CrychicUI/display"
	cryFeedback "github.com/icepie/CrychicUI/feedback"
	cryIcon "github.com/icepie/CrychicUI/icon"
	cryOverlay "github.com/icepie/CrychicUI/overlay"
	crySound "github.com/icepie/CrychicUI/sound"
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

type regionSignals struct {
	ProvinceCode *ui.Signal[string]
	ProvinceName *ui.Signal[string]
	CityCode     *ui.Signal[string]
	CityName     *ui.Signal[string]
}

type auroraApp struct {
	opts      Options
	ipcClient *ipc.Client
	window    *mygo.Window
	uiCtx     *ui.Context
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
	profileLocations    []enrollclient.ClientLocationNode
	profileLocationID   uint64
	profileLocTreeOpen  bool
	profileLocCollapsed map[uint64]bool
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

	// MyGo 1.0 reactive signals (lazily initialized on UI thread)
	signalsReady      bool
	revSig            *ui.Signal[uint64]
	enrolledSig       *ui.Signal[bool]
	statusHeaderSig   *ui.Signal[uint64]
	themeModeSig      *ui.Signal[string]
	themeMenuOpenSig  *ui.Signal[bool]
	pwdModalOpenSig   *ui.Signal[bool]
	pwdModalModeSig   *ui.Signal[string]
	locChoiceIdxSig   *ui.Signal[int]
	locMenuOpenSig    *ui.Signal[bool]
	serverSig         *ui.Signal[string]
	caCertSig         *ui.Signal[string]
	tokenSig          *ui.Signal[string]
	deviceNameSig     *ui.Signal[string]
	locationSig       *ui.Signal[string]
	passwordSig       *ui.Signal[string]
	passwordConfirmSig *ui.Signal[string]
	editPasswordSig   *ui.Signal[string]
	oldPwdSig         *ui.Signal[string]
	newPwdSig         *ui.Signal[string]
	confirmNewPwdSig  *ui.Signal[string]
	textFieldSigs     map[string]*ui.Signal[string]
	regionFieldSigs   map[string]*regionSignals

	// Chat & Remote Assistance state
	chatMessages        []state.ChatMessage
	chatUnread          int
	lastNotifiedMsgID   uint64
	chatStagedPath      string
	chatStagedBytes     []byte
	chatStagedName      string
	supportKind         string
	supportUrgency      string
	showSupportBar      bool
	chatDownloadedPaths map[uint64]string
	chatThumbCache      map[uint64]*ui.Bitmap
	chatStagedThumb     *ui.Bitmap
	chatDraftSig        *ui.Signal[string]
	supportNoteSig      *ui.Signal[string]
}

func Supported() bool { return true }

func (a *auroraApp) ensureSignals() {
	if a.signalsReady {
		return
	}
	a.mu.Lock()
	if a.profileLocCollapsed == nil {
		a.profileLocCollapsed = map[uint64]bool{}
	}
	if a.textFieldInputs == nil {
		a.textFieldInputs = map[string]*string{}
	}
	if a.multiFieldInputs == nil {
		a.multiFieldInputs = map[string]map[string]bool{}
	}
	if a.regionInputs == nil {
		a.regionInputs = map[string]*regionInput{}
	}
	if a.imageFieldIDs == nil {
		a.imageFieldIDs = map[string][]string{}
	}
	if a.themeMode == "" {
		a.themeMode = "system"
	}
	if a.page == "" {
		a.page = "home"
	}
	if a.wizardStep == 0 {
		a.wizardStep = 1
	}
	if a.onboardingMode == "" {
		a.onboardingMode = "nearby"
	}
	enrolled := a.status.Enrolled
	theme := a.themeMode
	modalMode := a.passwordModalMode
	srv, ca, tok := a.serverInput, a.caCertInput, a.tokenInput
	devName, loc := a.deviceNameInput, a.locationInput
	pwd, pwdConf, editPwd := a.passwordInput, a.passwordConfirm, a.editPassword
	oldP, newP, confNewP := a.oldPwdInput, a.newPwdInput, a.confirmNewPwd
	a.mu.Unlock()

	a.revSig = ui.NewSignal[uint64](0)
	a.enrolledSig = ui.NewSignal(enrolled)
	a.statusHeaderSig = ui.NewSignal[uint64](0)
	a.themeModeSig = ui.NewSignal(theme)
	a.themeMenuOpenSig = ui.NewSignal(false)
	a.pwdModalOpenSig = ui.NewSignal(false)
	a.pwdModalModeSig = ui.NewSignal(modalMode)
	a.locChoiceIdxSig = ui.NewSignal(0)
	a.chatDraftSig = ui.NewSignal("")
	a.supportNoteSig = ui.NewSignal("")
	a.locMenuOpenSig = ui.NewSignal(false)

	a.serverSig = ui.NewSignal(srv)
	a.caCertSig = ui.NewSignal(ca)
	a.tokenSig = ui.NewSignal(tok)
	a.deviceNameSig = ui.NewSignal(devName)
	a.locationSig = ui.NewSignal(loc)
	a.passwordSig = ui.NewSignal(pwd)
	a.passwordConfirmSig = ui.NewSignal(pwdConf)
	a.editPasswordSig = ui.NewSignal(editPwd)
	a.oldPwdSig = ui.NewSignal(oldP)
	a.newPwdSig = ui.NewSignal(newP)
	a.confirmNewPwdSig = ui.NewSignal(confNewP)
	a.textFieldSigs = map[string]*ui.Signal[string]{}
	a.regionFieldSigs = map[string]*regionSignals{}
	a.signalsReady = true
}

func (a *auroraApp) syncInputSignalsToStateLocked() {
	if !a.signalsReady {
		return
	}
	a.serverInput = a.serverSig.Peek()
	a.caCertInput = a.caCertSig.Peek()
	a.tokenInput = a.tokenSig.Peek()
	a.deviceNameInput = a.deviceNameSig.Peek()
	a.locationInput = a.locationSig.Peek()
	a.passwordInput = a.passwordSig.Peek()
	a.passwordConfirm = a.passwordConfirmSig.Peek()
	a.editPassword = a.editPasswordSig.Peek()
	a.oldPwdInput = a.oldPwdSig.Peek()
	a.newPwdInput = a.newPwdSig.Peek()
	a.confirmNewPwd = a.confirmNewPwdSig.Peek()
	for k, sig := range a.textFieldSigs {
		v := sig.Peek()
		if a.textFieldInputs[k] == nil {
			sCopy := v
			a.textFieldInputs[k] = &sCopy
		} else {
			*a.textFieldInputs[k] = v
		}
	}
	for k, rs := range a.regionFieldSigs {
		if a.regionInputs[k] == nil {
			a.regionInputs[k] = &regionInput{}
		}
		a.regionInputs[k].ProvinceCode = rs.ProvinceCode.Peek()
		a.regionInputs[k].ProvinceName = rs.ProvinceName.Peek()
		a.regionInputs[k].CityCode = rs.CityCode.Peek()
		a.regionInputs[k].CityName = rs.CityName.Peek()
	}
}

func (a *auroraApp) syncStateToSignalsOnUI() {
	if !a.signalsReady {
		return
	}
	a.mu.Lock()
	enrolled := a.status.Enrolled
	theme := a.themeMode
	srv, ca, tok := a.serverInput, a.caCertInput, a.tokenInput
	devName, loc := a.deviceNameInput, a.locationInput
	pwd, pwdConf, editPwd := a.passwordInput, a.passwordConfirm, a.editPassword
	oldP, newP, confNewP := a.oldPwdInput, a.newPwdInput, a.confirmNewPwd
	textCopies := make(map[string]string, len(a.textFieldInputs))
	for k, p := range a.textFieldInputs {
		if p != nil {
			textCopies[k] = *p
		}
	}
	regionCopies := make(map[string]regionInput, len(a.regionInputs))
	for k, r := range a.regionInputs {
		if r != nil {
			regionCopies[k] = *r
		}
	}
	var toasts []ui.Toast
	if len(a.pendingToasts) > 0 {
		toasts = append([]ui.Toast(nil), a.pendingToasts...)
		a.pendingToasts = nil
	}
	a.mu.Unlock()

	if a.uiCtx != nil {
		for _, toast := range toasts {
			a.uiCtx.AddToast(toast)
		}
	}
	a.enrolledSig.Set(enrolled)
	a.themeModeSig.Set(theme)
	a.serverSig.Set(srv)
	a.caCertSig.Set(ca)
	a.tokenSig.Set(tok)
	a.deviceNameSig.Set(devName)
	a.locationSig.Set(loc)
	a.passwordSig.Set(pwd)
	a.passwordConfirmSig.Set(pwdConf)
	a.editPasswordSig.Set(editPwd)
	a.oldPwdSig.Set(oldP)
	a.newPwdSig.Set(newP)
	a.confirmNewPwdSig.Set(confNewP)
	for k, v := range textCopies {
		if sig, ok := a.textFieldSigs[k]; ok {
			sig.Set(v)
		} else {
			a.textFieldSigs[k] = ui.NewSignal(v)
		}
	}
	for k, r := range regionCopies {
		if rs, ok := a.regionFieldSigs[k]; ok {
			rs.ProvinceCode.Set(r.ProvinceCode)
			rs.ProvinceName.Set(r.ProvinceName)
			rs.CityCode.Set(r.CityCode)
			rs.CityName.Set(r.CityName)
		} else {
			a.regionFieldSigs[k] = &regionSignals{
				ProvinceCode: ui.NewSignal(r.ProvinceCode),
				ProvinceName: ui.NewSignal(r.ProvinceName),
				CityCode:     ui.NewSignal(r.CityCode),
				CityName:     ui.NewSignal(r.CityName),
			}
		}
	}
	a.statusHeaderSig.Update(func(v uint64) uint64 { return v + 1 })
	a.revSig.Update(func(v uint64) uint64 { return v + 1 })
}

func (a *auroraApp) getTextFieldSignal(key string) *ui.Signal[string] {
	if sig, ok := a.textFieldSigs[key]; ok {
		return sig
	}
	a.mu.Lock()
	val := ""
	if ptr := a.textFieldInputs[key]; ptr != nil {
		val = *ptr
	} else {
		empty := ""
		a.textFieldInputs[key] = &empty
	}
	a.mu.Unlock()
	sig := ui.NewSignal(val)
	a.textFieldSigs[key] = sig
	return sig
}

func (a *auroraApp) getRegionSignals(key string) *regionSignals {
	if rs, ok := a.regionFieldSigs[key]; ok {
		return rs
	}
	a.mu.Lock()
	var init regionInput
	if cur := a.regionInputs[key]; cur != nil {
		init = *cur
	} else {
		a.regionInputs[key] = &regionInput{}
	}
	a.mu.Unlock()
	rs := &regionSignals{
		ProvinceCode: ui.NewSignal(init.ProvinceCode),
		ProvinceName: ui.NewSignal(init.ProvinceName),
		CityCode:     ui.NewSignal(init.CityCode),
		CityName:     ui.NewSignal(init.CityName),
	}
	a.regionFieldSigs[key] = rs
	return rs
}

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
		opts.Version = "0.1.0-dev"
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

	mygo.App.WhenReady(func() {
		winOpts := mainWindowOptions()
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
		if opts.StartHidden && app.tray != nil {
			win.Hide()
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

		go func() {
			app.refreshFromService()
			app.mu.Lock()
			enrolled := app.status.Enrolled
			app.mu.Unlock()
			if !enrolled {
				app.refreshNearbyServers()
			}
			app.pollServiceStatus()
		}()
	})

	return mygo.App.Run()
}

func (a *auroraApp) setupTray() {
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
		a.window.Update(func() {
			a.syncStateToSignalsOnUI()
		})
		return
	}
	if a.uiCtx != nil {
		a.uiCtx.Post(func() {
			a.syncStateToSignalsOnUI()
		})
	}
}

func (a *auroraApp) bumpOnUI() {
	if a.signalsReady {
		a.syncStateToSignalsOnUI()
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
	if a.logs != nil {
		a.logs.Append("INFO", title)
	}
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
	style := a.trayStyle
	a.mu.Unlock()

	if a.signalsReady {
		a.themeModeSig.Set(mode)
		a.themeMenuOpenSig.Set(false)
	}
	if a.window != nil {
		switch mode {
		case "light":
			mygo.Theme.SetSource(mygo.ThemeLight)
		case "dark":
			mygo.Theme.SetSource(mygo.ThemeDark)
		default:
			mygo.Theme.SetSource(mygo.ThemeSystem)
		}
	}
	a.applyTrayIcon(style)
}

func (a *auroraApp) refreshFromService() {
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
	if enrolled {
		a.refreshChat()
		if initialPage == "profile" {
			a.loadServerProfile()
		}
	}
	a.notifyUI()
}

func publicStatusChanged(prev, next state.PublicStatus) bool {
	return prev.Enrolled != next.Enrolled ||
		prev.Online != next.Online ||
		prev.ManagementConnected != next.ManagementConnected ||
		prev.Transport != next.Transport ||
		prev.BindingState != next.BindingState ||
		prev.DeviceID != next.DeviceID ||
		prev.DeviceName != next.DeviceName ||
		prev.ServerURL != next.ServerURL ||
		prev.Location != next.Location ||
		prev.ProfileVersion != next.ProfileVersion ||
		prev.LastError != next.LastError ||
		prev.PendingDiagCount != next.PendingDiagCount
}

func (a *auroraApp) pollServiceStatus() {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		a.mu.Lock()
		quitting := a.quitting
		busy := a.busy
		prevOnline := a.serviceOnline
		prevStatus := a.status
		a.mu.Unlock()
		if quitting {
			return
		}
		if busy {
			continue
		}

		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		var st state.PublicStatus
		err := a.ipcClient.Call(ctx, ipc.MethodGetStatus, nil, &st)
		cancel()

		if err != nil {
			if prevOnline {
				a.mu.Lock()
				a.serviceOnline = false
				a.serviceErr = err.Error()
				a.mu.Unlock()
				a.updateTrayStatus(false, state.PublicStatus{})
				a.notifyUI()
			}
			continue
		}

		if !prevOnline || publicStatusChanged(prevStatus, st) {
			a.mu.Lock()
			a.serviceOnline = true
			a.serviceErr = ""
			a.status = st
			if st.ServerURL != "" && a.serverInput == "" {
				a.serverInput = st.ServerURL
			}
			if st.DeviceName != "" && a.deviceNameInput == "" {
				a.deviceNameInput = st.DeviceName
			}
			if st.Location != "" && a.locationInput == "" {
				a.locationInput = st.Location
			}
			a.profileVersion = st.ProfileVersion
			a.mu.Unlock()
			a.updateTrayStatus(true, st)
			a.notifyUI()
		}
		if st.Enrolled {
			a.mu.Lock()
			prevCount := len(a.chatMessages)
			prevUnread := a.chatUnread
			a.mu.Unlock()
			a.refreshChat()
			a.mu.Lock()
			changed := len(a.chatMessages) != prevCount || a.chatUnread != prevUnread
			a.mu.Unlock()
			if changed {
				a.notifyUI()
			}
		}
	}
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
	a.syncInputSignalsToStateLocked()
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
	a.bumpOnUI()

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
		a.profileFields = schema.Fields
		if a.locationInput == "" && schema.LocationHint != "" {
			a.locationInput = schema.LocationHint
		}
		a.ensureFieldInputsLocked(schema.Fields, nil)
		a.failure = nil
		a.wizardStep = 2
		a.mu.Unlock()
		if a.window != nil {
			a.window.Update(func() {
				if a.signalsReady {
					a.locChoiceIdxSig.Set(0)
					a.locMenuOpenSig.Set(false)
				}
			})
		}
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
	a.syncInputSignalsToStateLocked()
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
	a.bumpOnUI()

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
	a.mu.Unlock()
	if a.signalsReady {
		a.editPasswordSig.Set("")
		a.pwdModalModeSig.Set(mode)
		a.pwdModalOpenSig.Set(true)
	}
}

func (a *auroraApp) saveProfileChanges() {
	a.mu.Lock()
	a.syncInputSignalsToStateLocked()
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
	a.mu.Unlock()
	if a.signalsReady {
		a.pwdModalOpenSig.Set(false)
	}
	a.bumpOnUI()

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
	a.syncInputSignalsToStateLocked()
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
	a.mu.Unlock()
	if a.signalsReady {
		a.pwdModalOpenSig.Set(false)
	}
	a.bumpOnUI()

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
	a.syncInputSignalsToStateLocked()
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
	a.bumpOnUI()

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
	a.mu.Lock()
	a.syncInputSignalsToStateLocked()
	a.mu.Unlock()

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
						if str, ok := item.(string); ok {
							a.multiFieldInputs[f.FieldKey][str] = true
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
						if str, ok := item.(string); ok {
							ids = append(ids, str)
						}
					}
					a.imageFieldIDs[f.FieldKey] = ids
				}
			}
		default:
			if a.textFieldInputs[f.FieldKey] == nil {
				str := ""
				a.textFieldInputs[f.FieldKey] = &str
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

// =========================================================================
// MyGo 1.0 Retained View Tree
// =========================================================================

var (
	cardStyle = s.Of(
		s.Width(s.Fill),
		s.Padding(22, 24),
		s.Gap(12),
		s.Radius(12),
		s.Background(s.Palette.Surface),
		s.BorderWidth(1),
		s.BorderColor(s.Palette.Border),
	)
	subBoxStyle = s.Of(
		s.Width(s.Fill),
		s.Padding(14, 16),
		s.Gap(8),
		s.Radius(10),
		s.Background(s.Palette.Background),
		s.BorderWidth(1),
		s.BorderColor(s.Palette.Border),
	)
	mutedLinkStyle = s.Of(
		s.FontSize(12),
		s.TextColor(s.Palette.TextMuted),
		s.Hover(s.TextColor(s.Palette.Text)),
	)
)

func (a *auroraApp) view() {
	a.ensureSignals()
	c := ui.Current()
	a.uiCtx = c

	// Reactive theme sync (light / dark / follow system).
	ui.Effect(func() {
		applyModernTheme(c, a.themeModeSig.Get())
	})

	// Flush any toasts queued before view mounted.
	a.mu.Lock()
	var initialToasts []ui.Toast
	if len(a.pendingToasts) > 0 {
		initialToasts = append([]ui.Toast(nil), a.pendingToasts...)
		a.pendingToasts = nil
	}
	a.mu.Unlock()
	for _, toast := range initialToasts {
		c.AddToast(toast)
	}

	ui.Show(
		a.enrolledSig.Get,
		func() { a.renderRegisteredShell(c) },
		func() { a.renderUnregisteredShell(c) },
	)

	a.renderPasswordConfirmModal()
	cryFeedback.Toaster(cryFeedback.ToasterOptions{Close: "关闭", Align: s.Center})
}

func (a *auroraApp) renderBrandMark(size float32) {
	if a.brandLogo != nil {
		ui.Image(a.brandLogo).Style(s.Width(size), s.Height(size), s.Shrink(0))
	}
}

func (a *auroraApp) renderThemeIconPicker() {
	iconFor := func(mode string) (string, string) {
		switch mode {
		case "light":
			return "sun", "主题：浅色"
		case "dark":
			return "moon", "主题：深色"
		default:
			return "monitor", "主题：跟随系统"
		}
	}

	ui.Box().Style(s.Shrink(0)).Children(func() {
		trigger := ui.ButtonBase().
			Label(func() string {
				_, tip := iconFor(a.themeModeSig.Get())
				return tip
			}).
			Tooltip(func() string {
				_, tip := iconFor(a.themeModeSig.Get())
				return tip
			}).
			Style(
				s.Width(34),
				s.Height(34),
				s.MinWidth(34),
				s.MinHeight(34),
				s.Radius(8),
				s.Align(s.Center),
				s.Justify(s.Center),
				s.Background(s.Transparent),
				s.Hover(s.Background(s.Palette.SurfaceHover)),
				s.Pressed(s.Background(s.Palette.SurfacePressed)),
				s.When(a.themeMenuOpenSig.Get, s.Background(s.Palette.SurfaceHover)),
				s.Cursor(s.CursorPointer),
			).
			OnClick(func() {
				a.themeMenuOpenSig.Set(!a.themeMenuOpenSig.Peek())
			})

		trigger.Children(func() {
			ui.Icon(func() *ui.SVG {
				name, _ := iconFor(a.themeModeSig.Get())
				return cryIcon.Must(name)
			}).Style(s.Width(16), s.Height(16), s.TextColor(s.Palette.TextMuted))
		})

		ui.PopoverBase(trigger, a.themeMenuOpenSig, func(panel ui.Element) {
			panel.Style(
				s.Margin(6, 0, 0, 0),
				s.Padding(6),
				s.Width(148),
				s.Radius(10),
				s.Background(s.Palette.Surface),
				s.BorderWidth(1),
				s.BorderColor(s.Palette.Border),
				s.Shadow(s.BoxShadow{Y: 8, Blur: 24, Color: s.RGBA(0, 0, 0, 0.14)}),
			)
			ui.Column().Style(s.Width(s.Fill), s.Gap(2), s.Align(s.Stretch)).Children(func() {
				for _, opt := range []struct {
					mode  string
					icon  string
					label string
				}{
					{"system", "monitor", "跟随系统"},
					{"light", "sun", "浅色"},
					{"dark", "moon", "深色"},
				} {
					m, ic, lbl := opt.mode, opt.icon, opt.label
					isSel := func() bool { return a.themeModeSig.Get() == m }
					ui.ButtonBase().Label(lbl).Style(
						s.Width(s.Fill),
						s.Height(32),
						s.Padding(0, 10),
						s.Gap(8),
						s.Radius(7),
						s.Align(s.Center),
						s.Background(s.Transparent),
						s.Hover(s.Background(s.Palette.SurfaceHover)),
						s.When(isSel, s.Background(s.Palette.Accent.Alpha(0.12))),
						s.Cursor(s.CursorPointer),
					).OnClick(func() {
						a.setThemeMode(m)
					}).Children(func() {
						ui.Icon(cryIcon.Must(ic)).Style(s.Width(14), s.Height(14), s.TextColor(s.Palette.Text))
						ui.Text(lbl).Style(s.FontSize(12), s.TextColor(s.Palette.Text), s.Grow(1))
						ui.Show(isSel, func() {
							ui.Icon(cryIcon.Must("check")).Style(s.Width(14), s.Height(14), s.TextColor(s.Palette.Accent))
						})
					})
				}
			})
		})
	})
}

func (a *auroraApp) renderWindowHeader(c *ui.Context, extraActions func()) {
	barReader := c.TitleBar()
	sizeReader := c.Size()

	ui.Row().Label("窗口顶部栏").DragWindow().Style(
		s.Width(s.Fill),
		s.Shrink(0),
		s.Gap(8),
		s.Align(s.Center),
		s.Background(s.Palette.Surface),
		s.Dynamic(func() s.Attr {
			bar := barReader.Get()
			return s.Of(
				s.Height(workspaceHeaderHeight(bar)),
				s.Padding(0, bar.Right+8, 0, bar.Left+8),
			)
		}),
	).Children(func() {
		ui.Show(func() bool {
			bar := barReader.Get()
			sz := sizeReader.Get()
			return sz.Width-(bar.Left+8)-(bar.Right+8) >= 220
		}, func() {
			ui.Row().Label("窗口标题").Style(s.Gap(8), s.Align(s.Center), s.Shrink(0)).Children(func() {
				a.renderBrandMark(24)
				ui.Show(func() bool {
					bar := barReader.Get()
					sz := sizeReader.Get()
					return sz.Width-(bar.Left+8)-(bar.Right+8) >= 320
				}, func() {
					ui.Text("AuroraOps").Style(
						s.FontSize(13),
						s.FontWeight(s.Bold),
						s.TextColor(s.Palette.Text),
						s.SingleLine(true),
						s.Shrink(0),
					)
				})
			})
		})

		ui.Box().Label("窗口拖动区域").Style(s.Grow(1), s.MinWidth(24), s.Height(34))

		ui.Row().Label("顶部操作").Style(s.Gap(4), s.Shrink(0), s.Align(s.Center)).Children(func() {
			if extraActions != nil {
				extraActions()
			}
			a.renderThemeIconPicker()
		})
	})
}

func (a *auroraApp) renderRegisteredShell(c *ui.Context) {
	sizeReader := c.Size()

	ui.Column().Style(
		s.Width(s.Fill),
		s.Height(s.Fill),
		s.Background(s.Palette.Background),
		s.Align(s.Stretch),
		s.Justify(s.Start),
	).Children(func() {
		a.renderRegisteredHeader(c)

		ui.Show(func() bool { return sizeReader.Get().Width < 720 }, func() {
			a.renderTopNav()
		})

		ui.Row().Style(
			s.Width(s.Fill),
			s.Grow(1),
			s.MinHeight(0),
			s.Align(s.Stretch),
		).Children(func() {
			ui.Show(func() bool { return sizeReader.Get().Width >= 720 }, func() {
				a.renderSidebar()
			})

			ui.Show(func() bool {
				_ = a.revSig.Get()
				a.mu.Lock()
				isChat := a.page == "chat"
				a.mu.Unlock()
				return isChat
			}, func() {
				ui.Column().Style(s.Width(s.Fill), s.Grow(1), s.MinHeight(0), s.Align(s.Stretch)).Children(func() {
					ui.Dynamic(func() {
						_ = a.revSig.Get()
						a.renderChatPage()
					})
				})
			})
			ui.Show(func() bool {
				_ = a.revSig.Get()
				a.mu.Lock()
				isChat := a.page == "chat"
				a.mu.Unlock()
				return !isChat
			}, func() {
			ui.ScrollView().Style(
				s.Width(s.Fill),
				s.Grow(1),
				s.MinHeight(0),
				s.Align(s.Start),
			).Children(func() {
				ui.Column().Style(
					s.Width(s.Fill),
					s.MaxWidth(840),
					s.Padding(24, 28),
					s.Gap(16),
					s.Align(s.Stretch),
				).Children(func() {
					ui.Dynamic(func() {
						_ = a.revSig.Get()
						a.mu.Lock()
						svcOnline := a.serviceOnline
						svcErr := a.serviceErr
						st := a.status
						diag := a.diag
						page := a.page
						busy := a.busy
						fields := append([]enrollclient.FieldDefinition(nil), a.profileFields...)
						a.mu.Unlock()

						if !svcOnline {
							a.renderServiceOfflineCard(svcErr)
						}
						switch page {
						case "chat":
						case "profile":
							a.renderProfilePage(st, fields, busy)
						case "diagnostics":
							a.renderDiagnosticsPage(st, diag, busy)
						case "about":
							a.renderAboutPage()
						default:
							a.renderEnrolledHome(st, diag)
						}
					})
				})
			})
			})
		})
	})
}

func (a *auroraApp) renderRegisteredHeader(c *ui.Context) {
	a.renderWindowHeader(c, func() {
		ui.Dynamic(func() {
			_ = a.statusHeaderSig.Get()
			a.mu.Lock()
			svcOnline := a.serviceOnline
			st := a.status
			a.mu.Unlock()

			statusText := "已登记 · 等待连接"
			dotColor := s.Palette.Warning
			if !svcOnline {
				statusText = "后台服务未连接"
				dotColor = s.Palette.Danger
			} else if st.Online {
				statusText = "已连接"
				if st.Transport != "" {
					statusText = fmt.Sprintf("已连接（%s）", strings.ToUpper(st.Transport))
				}
				dotColor = s.Palette.Success
			}
			ui.Box().Role(ui.RoleStatus).Label(statusText).Tooltip(statusText).Style(
				s.Width(28),
				s.Height(28),
				s.Shrink(0),
				s.Align(s.Center),
				s.Justify(s.Center),
			).Children(func() {
				ui.Box().Style(
					s.Width(14),
					s.Height(14),
					s.Radius(999),
					s.Background(dotColor.Alpha(0.18)),
					s.Align(s.Center),
					s.Justify(s.Center),
				).Children(func() {
					ui.Box().Style(s.Width(8), s.Height(8), s.Radius(999), s.Background(dotColor))
				})
			})
		})
	})
}

func (a *auroraApp) renderUnregisteredShell(c *ui.Context) {
	ui.Column().Style(
		s.Width(s.Fill),
		s.Height(s.Fill),
		s.Background(s.Palette.Background),
		s.Align(s.Stretch),
		s.Justify(s.Start),
	).Children(func() {
		a.renderWindowHeader(c, func() {
			ui.Dynamic(func() {
				_ = a.revSig.Get()
				a.mu.Lock()
				showOnbDiag := a.showOnboardingDiag
				a.mu.Unlock()
				if showOnbDiag {
					cryButton.TextButton("返回连接").Style(s.FontSize(12)).OnClick(func() {
						a.mu.Lock()
						a.showOnboardingDiag = false
						a.mu.Unlock()
						a.bumpOnUI()
					})
				}
			})
		})

		ui.ScrollView().Style(
			s.Width(s.Fill),
			s.Grow(1),
			s.MinHeight(0),
			s.Align(s.Center),
		).Children(func() {
			ui.Column().Style(
				s.Width(s.Fill),
				s.MaxWidth(500),
				s.Padding(28, 24),
				s.Gap(16),
				s.Align(s.Stretch),
			).Children(func() {
				ui.Dynamic(func() {
					_ = a.revSig.Get()
					a.mu.Lock()
					svcOnline := a.serviceOnline
					svcErr := a.serviceErr
					st := a.status
					diag := a.diag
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

					if !svcOnline {
						a.renderServiceOfflineCard(svcErr)
					}
					if showOnbDiag {
						a.renderDiagnosticsPage(st, diag, busy)
						return
					}

					ui.Column().Style(
						s.Width(s.Fill),
						s.Padding(30, 32),
						s.Gap(18),
						s.Radius(14),
						s.Background(s.Palette.Surface),
						s.BorderWidth(1),
						s.BorderColor(s.Palette.Border),
						s.Align(s.Stretch),
					).Children(func() {
						a.renderStepBar(step)

						if failCopy != nil && step == 1 {
							a.renderFailureScreen(failCopy, mode)
							return
						}

						if step == 1 {
							switch mode {
							case "manual":
								a.renderManualConnectView(showAdv, busy)
							case "token":
								a.renderSelectedServerTokenView(showAdv, busy)
							default:
								a.renderNearbyAirDropView(nearbyLoading, nearbyReason, candidates, selectedID)
							}
						} else if step == 2 {
							ui.Column().Style(s.Width(s.Fill), s.Gap(4)).Children(func() {
								ui.Text("填写设备资料").Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
								ui.Text("完成本机标识与设备密码设置后提交登记。").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
							})
							a.inputField("设备名称（必填）", "例如：研发楼-终端-01", a.deviceNameSig, false)
							a.renderEnrollmentLocation(locations, busy)
							a.renderDynamicFields(fields)
							a.inputField("设置设备密码（至少 6 位，仅用于本机编辑资料）", "请输入设备密码", a.passwordSig, true)
							a.inputField("确认设备密码", "请再次输入设备密码", a.passwordConfirmSig, true)

							ui.Row().Style(s.Width(s.Fill), s.Gap(10)).Children(func() {
								cryButton.Outline("上一步").Style(s.Height(38), s.Padding(0, 16)).OnClick(func() {
									a.mu.Lock()
									a.wizardStep = 1
									a.mu.Unlock()
									a.locMenuOpenSig.Set(false)
									a.bumpOnUI()
								})
								submitLabel := "提交登记"
								if busy {
									submitLabel = "正在提交…"
								}
								cryButton.Solid(submitLabel).Disabled(busy).Style(s.Grow(1), s.Height(38)).OnClick(func() {
									if !busy {
										a.submitEnrollment()
									}
								})
							})
						} else {
							ui.Column().Style(s.Width(s.Fill), s.Gap(10), s.Align(s.Start)).Children(func() {
								ui.Box().Style(
									s.Width(44),
									s.Height(44),
									s.Radius(999),
									s.Align(s.Center),
									s.Justify(s.Center),
									s.Background(s.Hex("#16a34a").Alpha(0.12)),
								).Children(func() {
									ui.Icon(cryIcon.Must("check")).Style(s.Width(22), s.Height(22), s.TextColor(s.Hex("#16a34a")))
								})
								ui.Text("设备已完成登记").Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
								ui.Text("设备已成功接入服务端，正在自动建立远程运维连接。").Style(s.FontSize(13), s.TextColor(s.Palette.TextMuted))
							})
						}
					})
				})
			})
		})
	})
}

func (a *auroraApp) renderStepBar(step int) {
	items := []struct {
		num   int
		label string
	}{
		{1, "1 连接"},
		{2, "2 设备资料"},
		{3, "3 完成"},
	}
	ui.Row().Style(s.Width(s.Fill), s.Gap(12), s.Padding(0, 0, 4, 0), s.Align(s.Center), s.Justify(s.Start)).Children(func() {
		for i, item := range items {
			fg := s.Palette.TextMuted
			weight := s.Regular
			if step == item.num {
				fg = s.Palette.Accent
				weight = s.Bold
			} else if step > item.num {
				fg = s.Palette.Text
			}
			ui.Text(item.label).Style(s.FontSize(12), s.TextColor(fg), s.FontWeight(weight))
			if i < len(items)-1 {
				ui.Text("/").Style(s.FontSize(12), s.TextColor(s.Palette.Border))
			}
		}
	})
}

func (a *auroraApp) renderNearbyAirDropView(loading bool, reason string, candidates []service.NearbyServer, selectedID string) {
	ui.Column().Style(s.Width(s.Fill), s.Gap(6), s.Align(s.Stretch)).Children(func() {
		ui.Row().Style(s.Width(s.Fill), s.Align(s.Center)).Children(func() {
			ui.Text("附近的服务端").Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text), s.Grow(1))
			statusHint := "局域网查找"
			if loading {
				statusHint = "正在查找…"
			} else if len(candidates) > 0 {
				statusHint = fmt.Sprintf("已发现 %d 个可信服务端", len(candidates))
			}
			ui.Text(statusHint).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		})
		ui.Text("选择附近的服务端，点击「连接」继续完成设备注册。").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
	})

	if len(candidates) == 0 {
		ui.Column().Style(
			s.Width(s.Fill),
			s.Padding(22, 16),
			s.Gap(10),
			s.Radius(12),
			s.Background(s.Palette.Background),
			s.BorderWidth(1),
			s.BorderColor(s.Palette.Border),
			s.Align(s.Center),
		).Children(func() {
			ui.Box().Style(
				s.Width(52),
				s.Height(52),
				s.Radius(999),
				s.Align(s.Center),
				s.Justify(s.Center),
				s.Background(s.Palette.Accent.Alpha(0.10)),
			).Children(func() {
				ui.Icon(cryIcon.Must("radar")).Style(s.Width(24), s.Height(24), s.TextColor(s.Palette.Accent))
			})
			ui.Text("未找到附近的服务端").Style(s.FontSize(14), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			desc := nonEmpty(reason, "未在当前局域网发现 AuroraOps 服务端，请确认同网段服务端已运行，或点击「手动输入地址」。")
			ui.Text(desc).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted), s.TextAlign(s.Center))
			ui.Row().Style(s.Gap(10), s.Padding(6, 0, 0, 0), s.Align(s.Center)).Children(func() {
				cryButton.Outline("重新查找").Style(s.Height(36), s.Padding(0, 16)).OnClick(func() {
					go a.refreshNearbyServers()
				})
				cryButton.Solid("手动输入地址").Style(s.Height(36), s.Padding(0, 18)).OnClick(func() {
					a.mu.Lock()
					a.onboardingMode = "manual"
					a.failure = nil
					a.mu.Unlock()
					a.bumpOnUI()
				})
			})
		})
	} else {
		ui.Row().Style(
			s.Width(s.Fill),
			s.Padding(18, 12),
			s.Gap(18),
			s.Radius(12),
			s.Background(s.Palette.Background),
			s.BorderWidth(1),
			s.BorderColor(s.Palette.Border),
			s.Align(s.Start),
			s.Justify(s.Center),
			s.Wrap(true),
		).Children(func() {
			for _, cand := range candidates {
				candCopy := cand
				isSel := candCopy.ID == selectedID
				ringBorder := s.Palette.Border
				discBg := s.Palette.Surface
				iconColor := s.Palette.TextMuted
				bw := float32(1)
				if isSel {
					ringBorder = s.Palette.Accent
					discBg = s.Palette.Accent.Alpha(0.12)
					iconColor = s.Palette.Accent
					bw = 2
				}
				ui.ButtonBase().Label(candCopy.Name).Style(
					s.Width(112),
					s.Padding(8, 6),
					s.Radius(10),
					s.Background(s.Transparent),
					s.Hover(s.Background(s.Palette.SurfaceHover)),
					s.Cursor(s.CursorPointer),
				).OnClick(func() {
					a.mu.Lock()
					a.selectedNearbyID = candCopy.ID
					a.mu.Unlock()
					a.bumpOnUI()
				}).Children(func() {
					ui.Column().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
						ui.Box().Style(
							s.Width(58),
							s.Height(58),
							s.Radius(999),
							s.Align(s.Center),
							s.Justify(s.Center),
							s.Background(discBg),
							s.BorderWidth(bw),
							s.BorderColor(ringBorder),
						).Children(func() {
							ui.Icon(cryIcon.Must("server")).Style(s.Width(24), s.Height(24), s.TextColor(iconColor))
						})
						nameColor := s.Palette.Text
						nameWeight := s.Regular
						if isSel {
							nameColor = s.Palette.Accent
							nameWeight = s.Bold
						}
						ui.Text(candCopy.Name).Style(s.FontSize(12), s.TextColor(nameColor), s.FontWeight(nameWeight), s.TextAlign(s.Center))
						if candCopy.OrgName != "" {
							ui.Text(candCopy.OrgName).Style(s.FontSize(10), s.TextColor(s.Palette.TextMuted), s.TextAlign(s.Center))
						}
					})
				})
			}
		})

		connectLabel := "连接"
		a.mu.Lock()
		if sel := a.selectedNearby(); sel != nil {
			connectLabel = "连接到 " + sel.Name
		}
		a.mu.Unlock()

		cryButton.Solid(connectLabel).Style(s.Width(s.Fill), s.Height(40)).OnClick(func() {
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
				return
			}
			a.bumpOnUI()
		})
	}

	ui.Row().Style(s.Width(s.Fill), s.Gap(16), s.Align(s.Center), s.Justify(s.Start)).Children(func() {
		if len(candidates) > 0 {
			cryButton.TextButton("手动输入地址").Style(mutedLinkStyle).OnClick(func() {
				a.mu.Lock()
				a.onboardingMode = "manual"
				a.failure = nil
				a.mu.Unlock()
				a.bumpOnUI()
			})
			cryButton.TextButton("重新查找").Style(mutedLinkStyle).OnClick(func() {
				go a.refreshNearbyServers()
			})
		}
		cryButton.TextButton("诊断信息").Style(mutedLinkStyle).OnClick(func() {
			a.mu.Lock()
			a.showOnboardingDiag = true
			a.mu.Unlock()
			a.bumpOnUI()
		})
	})
}

func (a *auroraApp) renderSelectedServerTokenView(showAdv, busy bool) {
	a.mu.Lock()
	serverName := a.serverInput
	if sel := a.selectedNearby(); sel != nil && sel.Name != "" {
		serverName = sel.Name + " (" + sel.ServerURL + ")"
	}
	a.mu.Unlock()

	ui.Column().Style(s.Width(s.Fill), s.Gap(4)).Children(func() {
		ui.Text("输入接入密码").Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		ui.Text("目标服务端："+serverName).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
	})

	a.inputField("接入密码（关闭密码时可留空）", "若服务端开启了接入密码，请输入 6–20 位密码", a.tokenSig, true)

	btnLabel := "连接"
	if busy {
		btnLabel = "正在校验连接…"
	}
	cryButton.Solid(btnLabel).Disabled(busy).Style(s.Width(s.Fill), s.Height(40)).OnClick(func() {
		if !busy {
			a.probeAndFetchSchema()
		}
	})

	a.renderOnboardingSecondaryLinks(showAdv, true)
	if showAdv {
		a.renderAdvancedCABox()
	}
}

func (a *auroraApp) renderManualConnectView(showAdv, busy bool) {
	ui.Column().Style(s.Width(s.Fill), s.Gap(4)).Children(func() {
		ui.Text("手动连接服务端").Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		ui.Text("填写服务端地址（若服务端开启接入密码请一并填写）完成连接。").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
	})

	a.inputField("服务端地址", "http:// 或 https:// 服务端地址", a.serverSig, false)
	a.inputField("接入密码（关闭密码时可留空）", "若服务端开启了接入密码，请输入 6–20 位密码", a.tokenSig, true)

	btnLabel := "连接"
	if busy {
		btnLabel = "正在校验连接…"
	}
	cryButton.Solid(btnLabel).Disabled(busy).Style(s.Width(s.Fill), s.Height(40)).OnClick(func() {
		if !busy {
			a.probeAndFetchSchema()
		}
	})

	a.renderOnboardingSecondaryLinks(showAdv, true)
	if showAdv {
		a.renderAdvancedCABox()
	}
}

func (a *auroraApp) renderOnboardingSecondaryLinks(showAdv, showBackNearby bool) {
	advLabel := "高级设置"
	if showAdv {
		advLabel = "收起高级设置"
	}
	ui.Row().Style(s.Width(s.Fill), s.Gap(16), s.Align(s.Center), s.Justify(s.Start)).Children(func() {
		if showBackNearby {
			cryButton.TextButton("附近的服务端").Style(mutedLinkStyle).OnClick(func() {
				a.mu.Lock()
				a.onboardingMode = "nearby"
				a.failure = nil
				a.mu.Unlock()
				a.bumpOnUI()
			})
		}
		cryButton.TextButton(advLabel).Style(mutedLinkStyle).OnClick(func() {
			a.mu.Lock()
			a.showAdvanced = !a.showAdvanced
			a.mu.Unlock()
			a.bumpOnUI()
		})
		cryButton.TextButton("诊断信息").Style(mutedLinkStyle).OnClick(func() {
			a.mu.Lock()
			a.showOnboardingDiag = true
			a.mu.Unlock()
			a.bumpOnUI()
		})
	})
}

func (a *auroraApp) renderAdvancedCABox() {
	ui.Column().Style(subBoxStyle).Children(func() {
		a.inputField("组织 CA 证书路径（可选，不关闭证书校验）", "/etc/auroraops/ca.pem", a.caCertSig, false)
		ui.Text("支持内网 HTTP 及 HTTPS（HTTPS 将强制校验证书链，私有 CA 可配置根证书）。").
			Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
	})
}

func (a *auroraApp) renderFailureScreen(f *onboardingFailure, prevMode string) {
	iconName := "alert-triangle"
	tint := s.Hex("#dc2626")
	switch f.Kind {
	case "cert_untrusted":
		iconName = "shield-alert"
		tint = s.Hex("#d97706")
	case "token_invalid":
		iconName = "key-round"
		tint = s.Hex("#d97706")
	case "connect_failed":
		iconName = "wifi-off"
		tint = s.Hex("#dc2626")
	case "discovery_error":
		iconName = "radar"
		tint = s.Hex("#d97706")
	}

	ui.Column().Style(s.Width(s.Fill), s.Gap(14), s.Align(s.Start)).Children(func() {
		ui.Box().Style(
			s.Width(46),
			s.Height(46),
			s.Radius(999),
			s.Align(s.Center),
			s.Justify(s.Center),
			s.Background(tint.Alpha(0.12)),
		).Children(func() {
			ui.Icon(cryIcon.Must(iconName)).Style(s.Width(22), s.Height(22), s.TextColor(tint))
		})
		ui.Column().Style(s.Width(s.Fill), s.Gap(6)).Children(func() {
			ui.Text(f.Title).Style(s.FontSize(17), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			ui.Text(f.Summary).Style(s.FontSize(13), s.TextColor(s.Palette.TextMuted))
		})
		if f.TargetURL != "" {
			ui.Column().Style(subBoxStyle).Children(func() {
				ui.Text("已保留目标服务端").Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
				ui.Text(f.TargetURL).Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			})
		}

		ui.Row().Style(s.Width(s.Fill), s.Gap(10), s.Align(s.Center)).Children(func() {
			switch f.Kind {
			case "discovery_error":
				cryButton.Solid("重新查找").Style(s.Height(38), s.Padding(0, 18)).OnClick(func() {
					a.mu.Lock()
					a.failure = nil
					a.mu.Unlock()
					a.bumpOnUI()
					go a.refreshNearbyServers()
				})
				cryButton.Outline("手动输入地址").Style(s.Height(38), s.Padding(0, 16)).OnClick(func() {
					a.mu.Lock()
					a.failure = nil
					a.onboardingMode = "manual"
					a.mu.Unlock()
					a.bumpOnUI()
				})

			case "cert_untrusted":
				cryButton.Solid("配置组织 CA 证书").Style(s.Height(38), s.Padding(0, 18)).OnClick(func() {
					a.mu.Lock()
					a.failure = nil
					a.showAdvanced = true
					if prevMode == "nearby" {
						a.onboardingMode = "manual"
					}
					a.mu.Unlock()
					a.bumpOnUI()
				})
				cryButton.Outline("重试连接").Style(s.Height(38), s.Padding(0, 16)).OnClick(func() {
					a.probeAndFetchSchema()
				})

			case "token_invalid":
				cryButton.Solid("重新输入密码").Style(s.Height(38), s.Padding(0, 18)).OnClick(func() {
					a.mu.Lock()
					a.failure = nil
					a.tokenInput = ""
					if prevMode == "nearby" {
						a.onboardingMode = "token"
					}
					a.mu.Unlock()
					a.bumpOnUI()
				})
				cryButton.Outline("返回选择").Style(s.Height(38), s.Padding(0, 16)).OnClick(func() {
					a.mu.Lock()
					a.failure = nil
					a.onboardingMode = "nearby"
					a.mu.Unlock()
					a.bumpOnUI()
				})

			default:
				cryButton.Solid("重试连接").Style(s.Height(38), s.Padding(0, 18)).OnClick(func() {
					a.probeAndFetchSchema()
				})
				cryButton.Outline("修改地址").Style(s.Height(38), s.Padding(0, 16)).OnClick(func() {
					a.mu.Lock()
					a.failure = nil
					a.onboardingMode = "manual"
					a.mu.Unlock()
					a.bumpOnUI()
				})
			}
		})

		ui.Row().Style(s.Width(s.Fill), s.Gap(16), s.Align(s.Center)).Children(func() {
			cryButton.TextButton("返回选择服务端").Style(mutedLinkStyle).OnClick(func() {
				a.mu.Lock()
				a.failure = nil
				a.onboardingMode = "nearby"
				a.mu.Unlock()
				a.bumpOnUI()
			})
			cryButton.TextButton("查看诊断信息").Style(mutedLinkStyle).OnClick(func() {
				a.mu.Lock()
				a.showOnboardingDiag = true
				a.mu.Unlock()
				a.bumpOnUI()
			})
		})
	})
}

func (a *auroraApp) renderSidebar() {
	ui.Column().Style(
		s.Width(196),
		s.Height(s.Fill),
		s.Shrink(0),
		s.Padding(14, 10),
		s.Gap(4),
		s.Background(s.Palette.Surface),
		s.BorderWidth(0, 1, 0, 0),
		s.BorderColor(s.Palette.Border),
		s.Align(s.Stretch),
	).Children(func() {
		ui.Dynamic(func() {
			_ = a.revSig.Get()
			a.mu.Lock()
			page := a.page
			pendingDiag := a.diag.PendingCount
			chatUnread := a.chatUnread
			a.mu.Unlock()

			a.navItem("home", "home", "首页", "", page == "home")
			chatBadge := ""
			if chatUnread > 0 {
				chatBadge = fmt.Sprintf("%d", chatUnread)
			}
			a.navItem("chat", "bell", "协助与消息", chatBadge, page == "chat")
			a.navItem("profile", "settings", "设备资料", "", page == "profile")
			badge := ""
			if pendingDiag > 0 {
				badge = fmt.Sprintf("%d", pendingDiag)
			}
			a.navItem("diagnostics", "terminal", "诊断日志", badge, page == "diagnostics")
			ui.Box().Style(s.Width(s.Fill), s.Height(1), s.Background(s.Palette.Border))
			a.navItem("about", "info", "关于", "", page == "about")
		})
	})
}

func (a *auroraApp) renderTopNav() {
	ui.Row().Style(
		s.Width(s.Fill),
		s.Padding(8, 12),
		s.Gap(6),
		s.Background(s.Palette.Surface),
		s.BorderWidth(0, 0, 1, 0),
		s.BorderColor(s.Palette.Border),
	).Children(func() {
		ui.Dynamic(func() {
			_ = a.revSig.Get()
			a.mu.Lock()
			page := a.page
			a.mu.Unlock()

			a.navItem("home", "home", "首页", "", page == "home")
			a.navItem("chat", "bell", "协助与消息", "", page == "chat")
			a.navItem("profile", "settings", "设备资料", "", page == "profile")
			a.navItem("diagnostics", "terminal", "诊断日志", "", page == "diagnostics")
			a.navItem("about", "info", "关于", "", page == "about")
		})
	})
}

func (a *auroraApp) navItem(id, iconName, label, badge string, active bool) {
	bg := s.Transparent
	fg := s.Palette.TextMuted
	ind := s.Transparent
	weight := s.Regular
	if active {
		bg = s.Palette.Accent.Alpha(0.12)
		fg = s.Palette.Text
		ind = s.Palette.Accent
		weight = s.Bold
	}
	ui.ButtonBase().Label(label).Style(
		s.Width(s.Fill),
		s.Padding(8, 10),
		s.Gap(9),
		s.Radius(8),
		s.Align(s.Center),
		s.Background(bg),
		s.Hover(s.Background(s.Palette.SurfaceHover)),
		s.Cursor(s.CursorPointer),
	).OnClick(func() {
		a.mu.Lock()
		a.page = id
		a.mu.Unlock()
		a.bumpOnUI()
		if id == "profile" {
			a.loadServerProfile()
		}
	}).Children(func() {
		ui.Box().Style(s.Width(3), s.Height(14), s.Radius(2), s.Background(ind))
		cryDisplay.IconView(iconName, cryDisplay.IconViewOptions{Size: 15}).Style(s.TextColor(fg))
		ui.Text(label).Style(s.FontSize(13), s.TextColor(fg), s.FontWeight(weight), s.Grow(1), s.SingleLine(true))
		if badge != "" {
			cryDisplay.Badge(badge, cryDisplay.BadgeOptions{Variant: cryDisplay.BadgeNeutral})
		}
	})
}

func (a *auroraApp) renderServiceOfflineCard(svcErr string) {
	ui.Column().Style(
		s.Width(s.Fill),
		s.Padding(14, 16),
		s.Gap(6),
		s.Radius(12),
		s.Background(s.Palette.Surface),
		s.BorderWidth(1),
		s.BorderColor(s.Hex("#ef4444")),
	).Children(func() {
		ui.Text("后台守护服务未连接，请确认 auroraops-client 服务正在运行").Style(
			s.FontSize(13),
			s.FontWeight(s.Bold),
			s.TextColor(s.Hex("#ef4444")),
		)
		ui.Text(svcErr).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		cryButton.Outline("重新检测服务").Style(s.Height(32), s.Padding(0, 12), s.AlignSelf(s.Start)).OnClick(func() {
			go a.refreshFromService()
		})
	})
}

func (a *auroraApp) renderEnrolledHome(st state.PublicStatus, diag service.DiagnosticsSnapshot) {
	a.mu.Lock()
	chatUnread := a.chatUnread
	chatCount := len(a.chatMessages)
	a.mu.Unlock()

	statusLabel := "待连接"
	statusBg := "#FEF3C7"
	statusFg := "#92400E"
	if st.ManagementConnected {
		if st.Transport != "" {
			statusLabel = "在线 · 通道已建立（" + strings.ToUpper(st.Transport) + "）"
		} else {
			statusLabel = "在线 · 通道已建立"
		}
		statusBg = "#DCFCE7"
		statusFg = "#166534"
	} else if st.Online {
		statusLabel = "在线 · 重连中"
	}

	// 1. 状态主卡
	ui.Column().Style(cardStyle).Children(func() {
		ui.Row().Style(s.Width(s.Fill), s.Align(s.Center), s.Gap(8)).Children(func() {
			ui.Text(fmt.Sprintf("%s (设备 #%d)", nonEmpty(st.DeviceName, "已登记设备"), st.DeviceID)).
				Style(s.FontSize(16), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			ui.Box().Style(s.Padding(2, 8), s.Radius(999), s.Background(s.Hex(statusBg))).Children(func() {
				ui.Text(statusLabel).Style(s.FontSize(11), s.TextColor(s.Hex(statusFg)))
			})
			ui.Box().Style(s.Grow(1))
			ui.Text("v"+a.opts.Version).Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
		})

		ui.Text("服务端："+st.ServerURL).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))

		if !st.ManagementConnected && strings.TrimSpace(st.LastError) != "" {
			ui.Box().Style(s.Width(s.Fill), s.Padding(6, 10), s.Radius(8), s.Background(s.Hex("#FEE2E2"))).Children(func() {
				ui.Text("最近异常："+st.LastError).Style(s.FontSize(11), s.TextColor(s.Hex("#B91C1C")))
			})
		}

		ui.Row().Style(s.Gap(8), s.Padding(4, 0, 0, 0)).Children(func() {
			cryButton.Solid("申请远程协助").Style(s.Height(34), s.Padding(0, 16)).OnClick(func() {
				a.mu.Lock()
				a.page = "chat"
				a.chatUnread = 0
				a.showSupportBar = true
				a.mu.Unlock()
				a.bumpOnUI()
				go a.refreshChat()
			})
			chatBtnLabel := "协助与消息"
			if chatUnread > 0 {
				chatBtnLabel = fmt.Sprintf("协助与消息 (%d)", chatUnread)
			}
			cryButton.Outline(chatBtnLabel).Style(s.Height(34), s.Padding(0, 14)).OnClick(func() {
				a.mu.Lock()
				a.page = "chat"
				a.chatUnread = 0
				a.mu.Unlock()
				a.bumpOnUI()
				go a.refreshChat()
			})
			cryButton.Outline("设备资料").Style(s.Height(34), s.Padding(0, 14)).OnClick(func() {
				a.mu.Lock()
				a.page = "profile"
				a.mu.Unlock()
				a.bumpOnUI()
				a.loadServerProfile()
			})
			cryButton.Outline(fmt.Sprintf("诊断日志（待上报 %d）", diag.PendingCount)).Style(s.Height(34), s.Padding(0, 12)).OnClick(func() {
				a.mu.Lock()
				a.page = "diagnostics"
				a.mu.Unlock()
				a.bumpOnUI()
			})
		})
	})

	// 2. 运行与资产摘要卡
	ui.Column().Style(cardStyle).Children(func() {
		ui.Text("运行与资产摘要").Style(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		locText := nonEmpty(strings.TrimSpace(st.Location), "未分配位置")
		uuidShort := st.DeviceUUID
		if len(uuidShort) > 12 {
			uuidShort = uuidShort[:12] + "…"
		}
		ui.Text(fmt.Sprintf("位置：%s · 资料版本：v%d · 设备标识：%s", locText, st.ProfileVersion, uuidShort)).
			Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		udpText := "未启用"
		if st.UDPAvailable {
			udpText = "可用"
		}
		ui.Text(fmt.Sprintf("局域网发现：%s · 待上报日志：%d 条 · 会话消息：%d 条", udpText, diag.PendingCount, chatCount)).
			Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
	})

	// 3. 托盘图标与后台常驻卡
	ui.Column().Style(cardStyle).Children(func() {
		ui.Text("托盘图标与后台常驻").Style(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		ui.Text("关闭窗口后后台服务与远程协助通道继续运行").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		ui.Row().Style(s.Gap(8)).Children(func() {
			a.mu.Lock()
			curStyle := a.trayStyle
			a.mu.Unlock()
			for _, opt := range []struct {
				style TrayIconStyle
				label string
			}{
				{TrayStyleColor, "彩色"},
				{TrayStyleMono, "黑白"},
				{TrayStyleSystem, "跟随系统"},
			} {
				stOpt := opt.style
				if curStyle == stOpt {
					cryButton.Solid(opt.label).Style(s.Height(32), s.Padding(0, 14)).OnClick(func() {
						a.setTrayStyle(stOpt)
					})
				} else {
					cryButton.Outline(opt.label).Style(s.Height(32), s.Padding(0, 14)).OnClick(func() {
						a.setTrayStyle(stOpt)
					})
				}
			}
		})
	})
}

func (a *auroraApp) renderProfileLocationTree(busy bool) {
	a.mu.Lock()
	nodes := append([]enrollclient.ClientLocationNode(nil), a.profileLocations...)
	selectedID := a.profileLocationID
	open := a.profileLocTreeOpen
	a.mu.Unlock()

	if len(nodes) == 0 {
		a.inputField("所属位置（可选）", "暂未配置位置目录，可留空或填写备注", a.locationSig, false)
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

	ui.Column().Style(s.Width(s.Fill), s.Gap(6)).Children(func() {
		ui.Text("所属位置").Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		txtColor := s.Palette.Text
		if selectedID == 0 {
			txtColor = s.Palette.TextMuted
		}
		chevron := "▸"
		if open {
			chevron = "▾"
		}
		ui.ButtonBase().Label("所属位置：" + selectedLabel).Disabled(busy).Style(
			s.Width(s.Fill),
			s.Height(36),
			s.Padding(0, 12),
			s.Radius(8),
			s.Background(s.Palette.Background),
			s.BorderWidth(1),
			s.BorderColor(s.Palette.Border),
			s.Align(s.Center),
			s.Gap(8),
			s.Cursor(s.CursorPointer),
		).OnClick(func() {
			if busy {
				return
			}
			a.mu.Lock()
			a.profileLocTreeOpen = !a.profileLocTreeOpen
			a.mu.Unlock()
			a.bumpOnUI()
		}).Children(func() {
			ui.Text(selectedLabel).Style(s.FontSize(13), s.TextColor(txtColor), s.Grow(1), s.SingleLine(true))
			ui.Text(chevron).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		})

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

			ui.Column().Style(
				s.Width(s.Fill),
				s.Padding(6),
				s.Gap(2),
				s.Radius(8),
				s.Background(s.Palette.Background),
				s.BorderWidth(1),
				s.BorderColor(s.Palette.Border),
			).Children(func() {
				noneBg := s.Transparent
				if selectedID == 0 {
					noneBg = s.Palette.Accent.Alpha(0.14)
				}
				ui.ButtonBase().Label("不绑定位置").Style(
					s.Width(s.Fill),
					s.Padding(6, 10),
					s.Radius(6),
					s.Align(s.Center),
					s.Background(noneBg),
					s.Hover(s.Background(s.Palette.SurfaceHover)),
					s.Cursor(s.CursorPointer),
				).OnClick(func() {
					a.mu.Lock()
					a.profileLocationID = 0
					a.locationInput = ""
					a.profileLocTreeOpen = false
					a.mu.Unlock()
					a.bumpOnUI()
				}).Children(func() {
					ui.Text("不绑定位置").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
				})

				var walk func(pid uint64, depth int)
				walk = func(pid uint64, depth int) {
					if depth > 8 {
						return
					}
					for _, node := range byParent[pid] {
						n := node
						children := byParent[n.ID]
						hasChildren := len(children) > 0
						a.mu.Lock()
						collapsed := a.profileLocCollapsed[n.ID]
						a.mu.Unlock()
						isSel := n.ID == selectedID

						rowBg := s.Transparent
						if isSel {
							rowBg = s.Palette.Accent.Alpha(0.16)
						}
						ui.Row().Style(
							s.Width(s.Fill),
							s.Padding(5, 8, 5, float32(8+depth*16)),
							s.Gap(6),
							s.Radius(6),
							s.Align(s.Center),
							s.Background(rowBg),
							s.Hover(s.Background(s.Palette.SurfaceHover)),
						).Children(func() {
							if hasChildren {
								mark := "▾"
								if collapsed {
									mark = "▸"
								}
								ui.ButtonBase().Label("展开或折叠 " + n.Name).Style(
									s.Width(18),
									s.Height(18),
									s.Radius(4),
									s.Align(s.Center),
									s.Justify(s.Center),
									s.Background(s.Transparent),
									s.Cursor(s.CursorPointer),
								).OnClick(func() {
									a.mu.Lock()
									a.profileLocCollapsed[n.ID] = !collapsed
									a.mu.Unlock()
									a.bumpOnUI()
								}).Children(func() {
									ui.Text(mark).Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
								})
							} else {
								ui.Box().Style(s.Width(18), s.Height(18))
							}

							lblColor := s.Palette.Text
							lblWeight := s.Regular
							if isSel {
								lblColor = s.Palette.Accent
								lblWeight = s.Bold
							}
							ui.ButtonBase().Label(n.Name).Style(
								s.Grow(1),
								s.Align(s.Center),
								s.Justify(s.Start),
								s.Background(s.Transparent),
								s.Cursor(s.CursorPointer),
							).OnClick(func() {
								a.mu.Lock()
								a.profileLocationID = n.ID
								a.locationInput = n.Path
								a.profileLocTreeOpen = false
								a.mu.Unlock()
								a.bumpOnUI()
							}).Children(func() {
								ui.Text(n.Name).Style(s.FontSize(12), s.TextColor(lblColor), s.FontWeight(lblWeight))
							})
						})
						if hasChildren && !collapsed {
							walk(n.ID, depth+1)
						}
					}
				}
				walk(0, 0)
			})
		}
	})
}

func (a *auroraApp) renderPasswordConfirmModal() {
	cryOverlay.Modal(
		func() string {
			if a.pwdModalModeSig.Get() == "unregister" {
				return "确认取消注册"
			}
			return "验证设备密码"
		},
		a.pwdModalOpenSig,
		cryOverlay.ModalOptions{Close: "取消"},
		func() {
			ui.Column().Style(s.Width(s.Fill), s.Gap(12)).Children(func() {
				ui.Text(func() string {
					if a.pwdModalModeSig.Get() == "unregister" {
						return "取消注册后，本机将与当前管理端解除绑定并停止远程运维连接，可随时重新接入其他服务端。"
					}
					return "请输入当前本机设备密码以保存设备资料更改。"
				}).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))

				a.inputField("本机设备密码", "请输入当前设备密码", a.editPasswordSig, true)

				ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Justify(s.End), s.Padding(4, 0, 0, 0)).Children(func() {
					cryButton.Outline("取消").Style(s.Height(34), s.Padding(0, 14)).OnClick(func() {
						a.pwdModalOpenSig.Set(false)
						a.editPasswordSig.Set("")
					})
					cryButton.Solid(func() string {
						if a.pwdModalModeSig.Get() == "unregister" {
							return "确认取消注册"
						}
						return "确认保存"
					}).Style(s.Height(34), s.Padding(0, 16)).OnClick(func() {
						if a.pwdModalModeSig.Peek() == "unregister" {
							a.unregisterDevice()
						} else {
							a.saveProfileChanges()
						}
					})
				})
			})
		},
	)
}

func (a *auroraApp) renderProfilePage(st state.PublicStatus, fields []enrollclient.FieldDefinition, busy bool) {
	_ = st
	ui.Column().Style(cardStyle).Children(func() {
		ui.Row().Style(s.Width(s.Fill), s.Align(s.Center)).Children(func() {
			ui.Text("设备资料").Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text), s.Grow(1))
			cryButton.Outline("刷新").Style(s.Height(32), s.Padding(0, 14)).OnClick(func() {
				a.loadServerProfile()
			})
		})
		a.inputField("设备名称", "设备名称", a.deviceNameSig, false)
		a.renderProfileLocationTree(busy)
		a.renderDynamicFields(fields)

		ui.Row().Style(s.Width(s.Fill), s.Gap(10), s.Padding(4, 0, 0, 0)).Children(func() {
			cryButton.Solid("保存资料").Disabled(busy).Style(s.Height(36), s.Padding(0, 18)).OnClick(func() {
				if !busy {
					a.openPasswordModal("save_profile")
				}
			})
		})
	})

	ui.Column().Style(cardStyle).Children(func() {
		ui.Text("修改设备密码").Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		ui.Text("设备密码用于保护本机资料修改与取消注册操作。").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		a.inputField("当前设备密码", "请输入当前设备密码", a.oldPwdSig, true)
		a.inputField("新设备密码（至少 6 位）", "请输入新设备密码", a.newPwdSig, true)
		a.inputField("确认新设备密码", "请再次输入新设备密码", a.confirmNewPwdSig, true)

		cryButton.Outline("更新密码").Disabled(busy).Style(s.Height(36), s.Padding(0, 18), s.AlignSelf(s.Start)).OnClick(func() {
			if !busy {
				a.changeDevicePassword()
			}
		})
	})

	ui.Column().Style(cardStyle).Children(func() {
		ui.Row().Style(s.Width(s.Fill), s.Align(s.Center), s.Gap(12)).Children(func() {
			ui.Column().Style(s.Grow(1), s.Gap(4)).Children(func() {
				ui.Text("取消注册").Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
				ui.Text("解除当前设备与管理服务端的绑定关系，解绑后可重新接入其他组织。").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
			})
			cryButton.Outline("取消注册").Disabled(busy).Style(s.Height(36), s.Padding(0, 16)).OnClick(func() {
				if !busy {
					a.openPasswordModal("unregister")
				}
			})
		})
	})
}

func (a *auroraApp) renderDiagnosticsPage(st state.PublicStatus, diag service.DiagnosticsSnapshot, busy bool) {
	ui.Column().Style(cardStyle).Children(func() {
		ui.Row().Style(s.Width(s.Fill), s.Align(s.Center)).Children(func() {
			ui.Text("诊断日志").Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text), s.Grow(1))
			if st.Enrolled {
				cryButton.Solid("立即上报").Disabled(busy).Style(s.Height(32), s.Padding(0, 14)).OnClick(func() {
					if !busy {
						a.flushDiagnostics()
					}
				})
			}
		})
		ui.Text("设备标识："+nonEmpty(st.DeviceUUID, "等待服务")).Style(s.FontSize(12), s.TextColor(s.Palette.Text))
		ui.Text(fmt.Sprintf("服务版本：%s  ·  待上报 %d 条  ·  上次上报：%s", a.opts.Version, diag.PendingCount, nonEmpty(diag.LastDiagUploadAt, "尚未上报"))).
			Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		if diag.LastError != "" {
			ui.Text("最近错误："+diag.LastError).Style(s.FontSize(12), s.TextColor(s.Hex("#ef4444")))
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
		cryCode.Terminal("auroraops · diagnostics", lines, cryCode.TerminalOptions{
			Height: 210,
			Prompt: "diag>",
		})
	})
}

func (a *auroraApp) renderAboutPage() {
	ui.Column().Style(cardStyle, s.Align(s.Start)).Children(func() {
		ui.Text("关于 AuroraOps").Style(s.FontSize(16), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		ui.Text(fmt.Sprintf("版本：%s %s", productEditionLabel, a.opts.Version)).Style(s.FontSize(13), s.TextColor(s.Palette.Text))
		ui.Text("客户端采用后台服务与桌面界面进程隔离设计，关闭界面不会影响已纳管设备的后台运行。").
			Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
	})
}

func (a *auroraApp) renderEnrollmentLocation(locations []enrollclient.EnrollmentLocation, busy bool) {
	options, index := enrollmentLocationChoices(locations)
	if len(options) == 1 {
		a.inputField("设备位置备注（可选）", "可留空", a.locationSig, false)
		return
	}

	a.mu.Lock()
	currentID := a.locationChoice
	a.mu.Unlock()
	chosenIdx := 0
	for i, id := range index {
		if id == currentID {
			chosenIdx = i
			break
		}
	}
	a.locChoiceIdxSig.Set(chosenIdx)

	ui.Watch(a.locChoiceIdxSig.Get, func(idx, _ int) {
		if idx >= 0 && idx < len(index) {
			a.mu.Lock()
			a.locationChoice = index[idx]
			a.mu.Unlock()
		}
	})

	ui.Column().Style(s.Width(s.Fill), s.Gap(5)).Children(func() {
		ui.Text("设备位置（可选）").Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		if busy {
			ui.Text(options[chosenIdx]).Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
			return
		}
		cryOverlay.SelectMenu("设备位置", options, a.locChoiceIdxSig, a.locMenuOpenSig, cryOverlay.SelectMenuOptions{
			Search: "搜索可用位置", Empty: "没有匹配的位置",
		})
	})

	ui.Show(
		func() bool {
			idx := a.locChoiceIdxSig.Get()
			return idx < 0 || idx >= len(index) || index[idx] == 0
		},
		func() {
			a.inputField("设备位置备注（可选）", "可留空", a.locationSig, false)
		},
		func() {
			ui.Text("登记成功后会绑定组织位置；此处不修改位置备注。").Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
		},
	)
}

func (a *auroraApp) renderDynamicFields(fields []enrollclient.FieldDefinition) {
	for _, field := range fields {
		f := field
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
			sig := a.getTextFieldSignal(f.FieldKey)
			ui.Text(label).Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			ui.Row().Style(s.Gap(8), s.Wrap(true)).Children(func() {
				cur := sig.Peek()
				for _, opt := range cfg.Options {
					o := opt
					if cur == o.Value {
						cryButton.Solid(o.Label).Style(s.Height(32), s.Padding(0, 12)).OnClick(func() {
							sig.Set(o.Value)
							a.bumpOnUI()
						})
					} else {
						cryButton.Outline(o.Label).Style(s.Height(32), s.Padding(0, 12)).OnClick(func() {
							sig.Set(o.Value)
							a.bumpOnUI()
						})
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
			snapshot := make(map[string]bool, len(m))
			for k, v := range m {
				snapshot[k] = v
			}
			a.mu.Unlock()
			ui.Text(label+"（可多选）").Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			ui.Row().Style(s.Gap(8), s.Wrap(true)).Children(func() {
				for _, opt := range cfg.Options {
					o := opt
					if snapshot[o.Value] {
						cryButton.Solid(o.Label).Style(s.Height(32), s.Padding(0, 12)).OnClick(func() {
							a.mu.Lock()
							a.multiFieldInputs[f.FieldKey][o.Value] = false
							a.mu.Unlock()
							a.bumpOnUI()
						})
					} else {
						cryButton.Outline(o.Label).Style(s.Height(32), s.Padding(0, 12)).OnClick(func() {
							a.mu.Lock()
							a.multiFieldInputs[f.FieldKey][o.Value] = true
							a.mu.Unlock()
							a.bumpOnUI()
						})
					}
				}
			})

		case "region":
			rs := a.getRegionSignals(f.FieldKey)
			ui.Text(label+"（省 / 市代码与名称）").Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			ui.Row().Style(s.Width(s.Fill), s.Gap(8)).Children(func() {
				inputStyle := s.Of(s.Grow(1), s.Height(36), s.Padding(0, 10), s.Radius(8), s.Background(s.Palette.Background), s.BorderWidth(1), s.BorderColor(s.Palette.Border))
				ui.TextInput(rs.ProvinceCode).Placeholder("省代码").Style(inputStyle)
				ui.TextInput(rs.ProvinceName).Placeholder("省名称").Style(inputStyle)
				ui.TextInput(rs.CityCode).Placeholder("市代码").Style(inputStyle)
				ui.TextInput(rs.CityName).Placeholder("市名称").Style(inputStyle)
			})

		case "image":
			a.mu.Lock()
			ids := append([]string(nil), a.imageFieldIDs[f.FieldKey]...)
			a.mu.Unlock()
			ui.Row().Style(s.Width(s.Fill), s.Align(s.Center), s.Gap(10)).Children(func() {
				ui.Text(fmt.Sprintf("%s（已上传 %d 张）", label, len(ids))).Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text), s.Grow(1))
				cryButton.Outline("选择并上传图片").Style(s.Height(32), s.Padding(0, 12)).OnClick(func() {
					a.pickAndStageImage(f.FieldKey, cfg.AllowMultiple || cfg.MaxImages > 1)
				})
			})

		default:
			sig := a.getTextFieldSignal(f.FieldKey)
			placeholder := f.Description
			if placeholder == "" {
				placeholder = "请输入 " + f.Label
			}
			a.inputField(label, placeholder, sig, false)
		}
	}
}

func (a *auroraApp) inputField(label, placeholder string, val *ui.Signal[string], password bool) {
	ui.Column().Style(s.Width(s.Fill), s.Gap(6)).Children(func() {
		ui.Text(label).Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		inp := ui.TextInput(val).Placeholder(placeholder)
		if password {
			inp.Password(true)
		}
		inp.Label(label).Style(
			s.Width(s.Fill),
			s.Height(38),
			s.Padding(0, 12),
			s.Radius(8),
			s.Background(s.Palette.Background),
			s.BorderWidth(1),
			s.BorderColor(s.Palette.Border),
		)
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
