//go:build nogui || android || !((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

import "errors"

type Options struct {
	IPCAddr     string
	Version     string
	InitialPage string
	InitialMode string
	StartHidden bool
}

var ErrGUINotBuilt = errors.New("gui support not compiled into this binary")

func Supported() bool { return false }

func Run(_ Options) error { return ErrGUINotBuilt }
