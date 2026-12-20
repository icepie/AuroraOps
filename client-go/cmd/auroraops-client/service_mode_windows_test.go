package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

func testSCMStatus(t *testing.T, status <-chan svc.Status, want svc.State) {
	t.Helper()
	select {
	case got := <-status:
		if got.State != want {
			t.Fatalf("status = %v want %v", got, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("status %v was not published", want)
	}
}

func TestSCMReportsReadyOnlyAfterWorkerAndStops(t *testing.T) {
	controls := make(chan svc.ChangeRequest, 1)
	status := make(chan svc.Status, 4)
	exit := make(chan uint32, 1)
	releaseStartup := make(chan struct{})
	go func() {
		_, rc := serviceLifecycle(func(ctx context.Context, ready func()) error {
			select {
			case <-ctx.Done():
				return nil
			case <-releaseStartup:
			}
			ready()
			<-ctx.Done()
			return nil
		}, controls, status)
		exit <- rc
	}()
	testSCMStatus(t, status, svc.StartPending)
	controls <- svc.ChangeRequest{Cmd: svc.Interrogate}
	testSCMStatus(t, status, svc.StartPending)
	close(releaseStartup)
	testSCMStatus(t, status, svc.Running)
	controls <- svc.ChangeRequest{Cmd: svc.Shutdown}
	testSCMStatus(t, status, svc.StopPending)
	select {
	case rc := <-exit:
		if rc != 0 {
			t.Fatalf("shutdown returned %d", rc)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("worker never finished after SCM stop")
	}
}

func TestSCMFailedStartupIsNotRunning(t *testing.T) {
	status := make(chan svc.Status, 3)
	_, rc := serviceLifecycle(func(context.Context, func()) error { return errors.New("test startup failure") }, nil, status)
	testSCMStatus(t, status, svc.StartPending)
	if rc != uint32(windows.ERROR_SERVICE_NOT_ACTIVE) {
		t.Fatalf("startup failure returned %d", rc)
	}
	select {
	case got := <-status:
		t.Fatalf("unexpected extra status: %v", got)
	default:
	}
}
