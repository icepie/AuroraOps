//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

import (
	"fmt"
	"testing"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

func TestMainWindowUsesNativeChromeTitleBar(t *testing.T) {
	for _, goos := range []string{"linux", "windows", "darwin"} {
		t.Run(goos, func(t *testing.T) {
			opts := mainWindowOptionsForOS(goos)
			want := mygo.TitleBarHidden
			if goos == "darwin" {
				want = mygo.TitleBarHiddenInset
				if opts.TrafficLightPosition == nil || opts.TrafficLightPosition.X != 14 || opts.TrafficLightPosition.Y != 17 {
					t.Fatalf("macOS traffic lights must be centered in the unified title bar: %+v", opts.TrafficLightPosition)
				}
			} else if opts.TrafficLightPosition != nil {
				t.Fatalf("%s must not set macOS traffic light coordinates: %+v", goos, opts.TrafficLightPosition)
			}
			if opts.TitleBarStyle != want || opts.TitleBarHeight != workspaceTitleBarHeight || opts.HideWindowButtons || opts.Frameless {
				t.Fatalf("%s main window must retain native controls, shadow, and resize edges: %+v", goos, opts)
			}
		})
	}
}

func TestWindowHeaderRespectsNativeControlInsets(t *testing.T) {
	bars := []struct {
		name string
		bar  ui.TitleBar
	}{
		{"fullscreen", ui.TitleBar{}},
		{"mac", ui.TitleBar{Height: 48, Left: 84, Bottom: 31}},
		{"windows", ui.TitleBar{Height: 48, Right: 138, Bottom: 48}},
		{"gtk-right", ui.TitleBar{Height: 48, Right: 108, Bottom: 48}},
		{"gtk-left", ui.TitleBar{Height: 52, Left: 120, Bottom: 52}},
	}
	for _, tc := range bars {
		for _, enrolled := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s-enrolled-%v", tc.name, enrolled), func(t *testing.T) {
				app := &auroraApp{
					themeMode:      "light",
					onboardingMode: "nearby",
					wizardStep:     1,
					page:           "home",
					logs:           NewLogRing(16, nil),
				}
				app.status.Enrolled = enrolled

				tt := ui.NewTester(app.view, 920, 640)
				tt.SetTitleBar(tc.bar)
				tt.Frame()

				header, ok := tt.Find("窗口顶部栏")
				if !ok || header.Y != 0 || header.H != workspaceHeaderHeight(tc.bar) {
					t.Fatalf("unexpected header bounds: ok=%v header=%+v", ok, header)
				}
				actions, ok := tt.Find("顶部操作")
				if !ok || actions.X < tc.bar.Left || actions.X+actions.W > 920-tc.bar.Right+1 || actions.Y < 0 || actions.Y+actions.H > header.H {
					t.Fatalf("header actions overlap native window controls: bar=%+v header=%+v actions=%+v", tc.bar, header, actions)
				}
				drag, ok := tt.Find("窗口拖动区域")
				if !ok || drag.W < 24 || drag.X < tc.bar.Left || drag.X+drag.W > actions.X+1 {
					t.Fatalf("missing usable drag area: drag=%+v actions=%+v", drag, actions)
				}
				themeBtn, ok := tt.AccessNamed("主题：浅色")
				if !ok || themeBtn.Bounds.H != 34 || themeBtn.Bounds.X+themeBtn.Bounds.W > 920-tc.bar.Right+1 {
					t.Fatalf("theme button must sit cleanly inside header next to native controls: ok=%v btn=%+v", ok, themeBtn)
				}
			})
		}
	}
}

func TestMyGo1InteractiveSmoke(t *testing.T) {
	app := &auroraApp{
		themeMode:      "light",
		onboardingMode: "nearby",
		wizardStep:     1,
		page:           "home",
		logs:           NewLogRing(16, nil),
	}
	app.status.Enrolled = true
	app.status.DeviceName = "测试终端-01"
	app.status.ServerURL = "https://ops.example.com"
	app.serviceOnline = true

	tt := ui.NewTester(app.view, 920, 640)
	if !tt.HasText("测试终端-01") {
		t.Fatalf("expected enrolled device name on home page, got %q", tt.Texts())
	}

	// Switch to diagnostics tab and verify CrychicUI Terminal renders
	if err := tt.Click("诊断日志"); err != nil {
		t.Fatalf("click diagnostics nav: %v", err)
	}
	if !tt.HasText("auroraops · diagnostics") {
		t.Fatalf("expected diagnostics terminal header, got %q", tt.Texts())
	}

	// Switch theme via popover picker
	if err := tt.Click("主题：浅色"); err != nil {
		t.Fatalf("click theme trigger: %v", err)
	}
	if err := tt.Click("深色"); err != nil {
		t.Fatalf("click dark theme option: %v", err)
	}
	if app.themeModeSig.Peek() != "dark" {
		t.Fatalf("themeMode = %q, want dark", app.themeModeSig.Peek())
	}

	// Open & close password modal via CrychicUI Modal
	app.openPasswordModal("save_profile")
	tt.Frame()
	if !tt.HasText("验证设备密码") {
		t.Fatalf("expected password modal, got %q", tt.Texts())
	}
	if err := tt.Click("取消"); err != nil {
		t.Fatalf("click modal cancel: %v", err)
	}
	if app.pwdModalOpenSig.Peek() {
		t.Fatalf("expected password modal closed after cancel")
	}
}
