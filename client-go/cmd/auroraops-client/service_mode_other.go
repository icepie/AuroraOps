//go:build !windows

package main

import "errors"

func runWindowsService(_ []string) error {
	return errors.New("SCM mode is only available on Windows")
}
