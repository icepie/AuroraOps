package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"auroraops-client/internal/ipc"
	"auroraops-client/internal/service"
)

var version = "0.1.0-dev"

func main() {
	args := os.Args[1:]
	mode := "service"
	if len(args) > 0 && len(args[0]) > 0 && args[0][0] != '-' {
		mode = args[0]
		args = args[1:]
	}

	switch mode {
	case "service":
		runService(args)
	case "system-service":
		runSystemService(args)
	case "version", "--version", "-v":
		fmt.Printf("auroraops-service version=%s core=go gui=none gui_built=false ipc=%s\n",
			version, ipc.TransportName)
	default:
		fmt.Fprintf(os.Stderr, "unknown mode %q\nUsage: auroraops-service [service|system-service|version] [flags]\n", mode)
		os.Exit(2)
	}
}

func defaultStateDir() string {
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "auroraops", "service-state")
	}
	return filepath.Join("/var/lib/auroraops", "state")
}

func runService(args []string) {
	fs := flag.NewFlagSet("auroraops-service", flag.ContinueOnError)
	stateDir := fs.String("state-dir", defaultStateDir(), "machine-level state directory owned by service")
	ipcAddr := fs.String("ipc-addr", ipc.DefaultAddress(), "local IPC endpoint (Unix socket or Windows Named Pipe)")
	caCert := fs.String("ca-cert", "", "optional enterprise CA PEM bundle for HTTPS verification")
	if err := fs.Parse(args); err != nil {
		os.Exit(2)
	}

	daemon, err := service.New(service.Config{
		StateDir:   *stateDir,
		IPCAddr:    *ipcAddr,
		CACertPath: *caCert,
		Version:    version,
		CoreName:   "go",
		GUIName:    "none",
	})
	if err != nil {
		log.Fatalf("initialize auroraops service failed: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	log.Printf("auroraops-service listening on %s (%s) uuid=%s",
		daemon.IPCAddr(), ipc.TransportName, daemon.Store().Snapshot().DeviceUUID)
	if err := daemon.Run(ctx); err != nil {
		log.Fatalf("service exited with error: %v", err)
	}
}

func runSystemService(args []string) {
	if len(args) != 0 {
		log.Fatal("system-service accepts no arguments")
	}
	daemon, err := service.NewSystemDaemon(version)
	if err != nil {
		log.Fatalf("system service policy unavailable: %v", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := daemon.Run(ctx); err != nil {
		log.Fatalf("system service exited: %v", err)
	}
}
