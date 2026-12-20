//go:build !windows || !scmsetupqa

package main

import "errors"

func runWindowsInstallService(_ []string) error {
	return errors.New("installation is only available in the separately built Windows SCM QA setup")
}
