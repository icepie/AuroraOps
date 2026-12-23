//go:build !windows && !linux

package agent

import "fmt"

func getNativeWallpaper() (wallpaperInfo, error) {
	return wallpaperInfo{}, fmt.Errorf("当前操作系统暂不支持读取壁纸")
}

func applyNativeWallpaper(_ []byte, _, _ string) (string, error) {
	return "", fmt.Errorf("当前操作系统暂不支持原生壁纸设置")
}
