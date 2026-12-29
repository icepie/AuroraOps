package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"auroraops-client/internal/gui"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/service"
	"auroraops-client/internal/tamper"
)

var version = "0.2.5"

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(2)
	}

	mode := os.Args[1]
	switch mode {
	case "service":
		runService(os.Args[2:])
	case "system-service":
		runSystemService(os.Args[2:])
	case "windows-install-service":
		if err := runWindowsInstallService(os.Args[2:]); err != nil {
			log.Fatalf("Windows system-service setup: %v", err)
		}
	case "windows-service":
		if err := runWindowsService(os.Args[2:]); err != nil {
			log.Fatalf("Windows service failed: %v", err)
		}
	case "gui":
		runGUI(os.Args[2:])
	case "tamper":
		runTamperCLI(os.Args[2:])
	case "version", "--version", "-v":
		fmt.Printf("auroraops-client version=%s core=go gui=mygo gui_built=%v ipc=%s\n",
			version, gui.Supported(), ipc.TransportName)
	default:
		fmt.Fprintf(os.Stderr, "unknown mode %q\n", mode)
		printUsage()
		os.Exit(2)
	}
}

func printUsage() {
	fmt.Fprintf(os.Stderr, `AuroraOps Client (single executable, isolated service/gui processes)

Usage:
  auroraops-client service [--state-dir DIR] [--ipc-addr ADDR] [--ca-cert PEM]
  auroraops-client gui     [--ipc-addr ADDR]
  auroraops-client tamper  <verify --code 6DIGIT | check-uninstall | apply-immutable | release-immutable>
  auroraops-client version
`)
}

func runTamperCLI(args []string) {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: auroraops-client tamper <verify|check-uninstall|apply-immutable|release-immutable> [--state-dir DIR] [--code CODE]")
		os.Exit(2)
	}
	sub := args[0]
	fs := flag.NewFlagSet("tamper "+sub, flag.ExitOnError)
	stateDir := fs.String("state-dir", "", "tamper state directory")
	code := fs.String("code", "", "6-digit 2FA TOTP or emergency recovery code")
	_ = fs.Parse(args[1:])
	dir := *stateDir
	if dir == "" {
		dir = tamper.DefaultStateDir()
	}
	switch sub {
	case "verify":
		if err := tamper.VerifyCodeAndIssueLease(dir, *code, time.Now()); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println("tamper unlock lease issued (10m)")
	case "check-uninstall":
		if err := tamper.CheckUninstallAllowed(dir, time.Now()); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "apply-immutable":
		if pol, err := tamper.LoadPolicy(dir); err == nil && pol.Enabled && pol.ImmutableFiles {
			tamper.ApplyAllImmutable(dir)
		}
	case "release-immutable":
		tamper.ReleaseAllImmutable(dir)
	default:
		fmt.Fprintf(os.Stderr, "unknown tamper subcommand %q\n", sub)
		os.Exit(2)
	}
}

func defaultStateDir() string {
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "auroraops", "service-state")
	}
	return filepath.Join("/var/lib/auroraops", "state")
}

func parseServiceFlags(args []string) (service.Config, error) {
	fs := flag.NewFlagSet("service", flag.ContinueOnError)
	stateDir := fs.String("state-dir", defaultStateDir(), "machine-level state directory owned by service")
	ipcAddr := fs.String("ipc-addr", ipc.DefaultAddress(), "local IPC endpoint (Unix socket or Windows Named Pipe)")
	caCert := fs.String("ca-cert", "", "optional enterprise CA PEM bundle for HTTPS verification")
	if err := fs.Parse(args); err != nil {
		return service.Config{}, err
	}
	return service.Config{
		StateDir:   *stateDir,
		IPCAddr:    *ipcAddr,
		CACertPath: *caCert,
		Version:    version,
		CoreName:   "go",
		GUIName:    "mygo",
		AccessPolicy: ipc.AccessPolicy{
			AllowLocalDesktopWriters: os.Geteuid() == 0,
		},
	}, nil
}

func runService(args []string) {
	cfg, err := parseServiceFlags(args)
	if err != nil {
		os.Exit(2)
	}

	daemon, err := service.New(cfg)
	if err != nil {
		log.Fatalf("initialize auroraops service failed: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	log.Printf("auroraops-client service listening on %s (%s) uuid=%s",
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

func parseGUIFlags(args []string) (gui.Options, error) {
	fs := flag.NewFlagSet("gui", flag.ContinueOnError)
	ipcAddr := fs.String("ipc-addr", ipc.DefaultAddress(), "local IPC endpoint of running service")
	page := fs.String("page", "home", "initial view when already enrolled (home|profile|diagnostics|about)")
	mode := fs.String("mode", "nearby", "initial unregistered step1 view (nearby|manual)")
	startHidden := fs.Bool("start-hidden", false, "start silently in system tray without opening the main window")
	silent := fs.Bool("silent", false, "alias of --start-hidden")
	if err := fs.Parse(args); err != nil {
		return gui.Options{}, err
	}
	return gui.Options{
		IPCAddr:     *ipcAddr,
		Version:     version,
		InitialPage: *page,
		InitialMode: *mode,
		StartHidden: *startHidden || *silent,
	}, nil
}

func runGUI(args []string) {
	if runtime.GOOS == "linux" && os.Geteuid() == 0 {
		log.Fatal("run the Linux GUI as a regular user, not root")
	}

	opts, err := parseGUIFlags(args)
	if err != nil {
		os.Exit(2)
	}

	if err := gui.Run(opts); err != nil {
		log.Fatalf("auroraops-client gui failed: %v", err)
	}
}
