package main

import (
	"context"
	"errors"
	"flag"
	"strings"
	"time"

	"auroraops-client/internal/ipc"
	"auroraops-client/internal/service"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

const scmName = "AuroraOpsClient"

func runWindowsService(args []string) error {
	flags := flag.NewFlagSet("windows-service", flag.ContinueOnError)
	server := flags.String("server", "", "the machine administrator's approved HTTPS origin")
	operator := flags.String("operator-sid", "", "the single authorized Windows desktop user's SID")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 || strings.TrimSpace(*server) == "" || strings.TrimSpace(*operator) == "" {
		return errors.New("SCM mode requires --server and --operator-sid")
	}
	running, err := svc.IsWindowsService()
	if err != nil {
		return err
	}
	if !running {
		return errors.New("this mode must be started by the Windows Service Control Manager")
	}
	return svc.Run(scmName, scmHandler{run: func(ctx context.Context, ready func()) error {
		tokenUser, err := windows.GetCurrentProcessToken().GetTokenUser()
		if err != nil || tokenUser == nil || !tokenUser.User.Sid.IsWellKnown(windows.WinLocalSystemSid) {
			return errors.New("SCM mode must run as LocalSystem")
		}
		sid, err := windows.StringToSid(*operator)
		if err != nil {
			return errors.New("invalid Windows operator SID")
		}
		_, _, kind, err := sid.LookupAccount("")
		if err != nil || kind != windows.SidTypeUser || sid.IsWellKnown(windows.WinLocalSystemSid) ||
			sid.IsWellKnown(windows.WinLocalServiceSid) || sid.IsWellKnown(windows.WinNetworkServiceSid) {
			return errors.New("SCM operator must resolve to one desktop user, not a group or built-in service")
		}
		stateDir, err := prepareSCMStateDir()
		if err != nil {
			return err
		}
		daemon, err := service.New(service.Config{
			StateDir:              stateDir,
			IPCAddr:               ipc.WindowsMachineAddress,
			Version:               version,
			ApprovedMachineOrigin: strings.TrimSpace(*server),
			AccessPolicy:          ipc.AccessPolicy{WindowsOperatorSID: sid.String()},
		})
		if err != nil {
			return err
		}
		return daemon.RunReady(ctx, ready)
	}})
}

type scmHandler struct {
	run func(context.Context, func()) error
}

func (h scmHandler) Execute(_ []string, controls <-chan svc.ChangeRequest, updates chan<- svc.Status) (bool, uint32) {
	// SCM's extra StartService arguments are not configuration. Only image
	// arguments set by the machine administrator are accepted.
	return serviceLifecycle(h.run, controls, updates)
}

func serviceLifecycle(run func(context.Context, func()) error, controls <-chan svc.ChangeRequest, updates chan<- svc.Status) (bool, uint32) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	current := svc.Status{State: svc.StartPending, CheckPoint: 1, WaitHint: 20000}
	updates <- current
	ready := make(chan struct{})
	done := make(chan error, 1)
	go func() { done <- run(ctx, func() { close(ready) }) }()
	timeout := time.NewTimer(20 * time.Second)
	defer timeout.Stop()
	timeoutChan := timeout.C
	startupTimeout := false

	beginStop := func() {
		cancel()
		ready = nil
		if current.State == svc.StopPending {
			return
		}
		current = svc.Status{State: svc.StopPending, CheckPoint: 1, WaitHint: 15000}
		updates <- current
		timeout.Reset(15 * time.Second)
		timeoutChan = timeout.C
	}

	for {
		select {
		case <-ready:
			ready = nil
			timeout.Stop()
			timeoutChan = nil
			current = svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
			updates <- current
		case request, ok := <-controls:
			if !ok {
				controls = nil
				beginStop()
				continue
			}
			switch request.Cmd {
			case svc.Interrogate:
				updates <- current
			case svc.Stop, svc.Shutdown:
				beginStop()
			}
		case err := <-done:
			if startupTimeout {
				return false, uint32(windows.ERROR_SERVICE_REQUEST_TIMEOUT)
			}
			if err != nil {
				// Don't put file paths, operator IDs or service configuration into
				// SCM/event output. A nonzero status indicates startup/IPC failure.
				return false, uint32(windows.ERROR_SERVICE_NOT_ACTIVE)
			}
			if current.State != svc.StopPending {
				return false, uint32(windows.ERROR_SERVICE_NOT_ACTIVE)
			}
			return false, 0
		case <-timeoutChan:
			if current.State == svc.StartPending {
				startupTimeout = true
				beginStop()
			} else {
				return false, uint32(windows.ERROR_SERVICE_REQUEST_TIMEOUT)
			}
		}
	}
}

// Defend against unexpected file-system objects even if an administrator has
// provisioned the directory manually: no reparse points, alternate paths or
// permissions for unprivileged users on the directory or existing state files.
func prepareSCMStateDir() (string, error) {
	return prepareWindowsStateDir()
}
