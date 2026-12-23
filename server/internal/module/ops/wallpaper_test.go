package ops

import "testing"

func TestBuildWallpaperCommandWindowsUnderCmdLimit(t *testing.T) {
	url := "https://mt.niceaigc.cn:18443/admin/opsDevice/wallpaper/0123456789abcdef01234567.png?exp=1798019999&sig=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	cmd := buildWallpaperCommand(true, url, ".png", "fill")
	// Windows cmd.exe /C has a hard 8,191 character limit; keep a generous safety margin.
	if len(cmd) >= 7000 {
		t.Fatalf("Windows wallpaper command too long for cmd.exe: len=%d (limit 8191)", len(cmd))
	}
	t.Logf("Windows wallpaper command length: %d chars", len(cmd))
}
