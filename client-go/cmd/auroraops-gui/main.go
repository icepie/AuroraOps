package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"runtime"

	"auroraops-client/internal/gui"
	"auroraops-client/internal/ipc"
)

var version = "0.1.0-dev"

func main() {
	args := os.Args[1:]
	if len(args) > 0 {
		switch args[0] {
		case "version", "--version", "-v":
			fmt.Printf("auroraops-gui version=%s core=go gui=mygo gui_built=%v ipc=%s\n",
				version, gui.Supported(), ipc.TransportName)
			return
		case "gui":
			args = args[1:]
		}
	}

	if runtime.GOOS == "linux" && os.Geteuid() == 0 {
		log.Fatal("run the Linux GUI as a regular user, not root")
	}

	fs := flag.NewFlagSet("auroraops-gui", flag.ContinueOnError)
	ipcAddr := fs.String("ipc-addr", ipc.DefaultAddress(), "local IPC endpoint of running service")
	page := fs.String("page", "home", "initial view when already enrolled (home|profile|diagnostics|about)")
	mode := fs.String("mode", "nearby", "initial unregistered step1 view (nearby|manual)")
	startHidden := fs.Bool("start-hidden", false, "start silently in system tray without opening the main window")
	silent := fs.Bool("silent", false, "alias of --start-hidden")
	if err := fs.Parse(args); err != nil {
		os.Exit(2)
	}

	if err := gui.Run(gui.Options{
		IPCAddr:     *ipcAddr,
		Version:     version,
		InitialPage: *page,
		InitialMode: *mode,
		StartHidden: *startHidden || *silent,
	}); err != nil {
		log.Fatalf("auroraops-gui failed: %v", err)
	}
}
