//go:build darwin

package gui

import (
	"os"
	"strings"
)

func HasGUIEnvironment() (bool, string) {
	if strings.EqualFold(strings.TrimSpace(os.Getenv("CI")), "true") {
		return false, "CI environment"
	}
	return true, ""
}

func HasTrayHost() bool {
	ok, _ := HasGUIEnvironment()
	return ok
}
