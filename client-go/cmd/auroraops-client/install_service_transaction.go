//go:build (windows && scmsetupqa) || !windows

package main

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// SCM operations are abstracted to exercise startup and rollback without
// touching a live service database in the automated tests.
type qaInstalledService interface {
	start() error
	state() (qaServiceState, error)
	stop() error
	remove() error
	close() error
}

type qaServiceState uint8

const (
	qaServiceStopped qaServiceState = iota
	qaServiceStarting
	qaServiceRunning
	qaServiceStopping
	qaServiceUnexpected
)

type qaInstallCallbacks struct {
	provisionImage func() (removeOwnImage func() error, err error)
	register       func() (qaInstalledService, error)
	pollPeriod     time.Duration
	rollbackLimit  time.Duration
}

// installQAService has no authority over a previous service: register returns
// only the handle from a successful new-service creation, never OpenService.
func installQAService(ctx context.Context, callbacks qaInstallCallbacks) (err error) {
	removeImage, err := callbacks.provisionImage()
	if err != nil {
		return fmt.Errorf("prepare new QA installation image: %w", err)
	}
	svc, err := callbacks.register()
	if err != nil {
		return errors.Join(fmt.Errorf("create new SCM service: %w", err), removeImage())
	}
	defer svc.close()
	defer func() {
		if err == nil {
			return
		}
		rollbackCtx, cancel := context.WithTimeout(context.Background(), callbacks.rollbackLimit)
		defer cancel()
		if rollbackErr := rollbackQAService(rollbackCtx, svc, callbacks.pollPeriod); rollbackErr != nil {
			err = errors.Join(err, fmt.Errorf("could not confirm SCM rollback; the service image was retained: %w", rollbackErr))
			return
		}
		err = errors.Join(err, removeImage())
	}()

	if err := svc.start(); err != nil {
		return fmt.Errorf("start the new SCM service: %w", err)
	}
	if err := pollQAService(ctx, callbacks.pollPeriod, func() (bool, error) {
		state, err := svc.state()
		if err != nil {
			return false, err
		}
		switch state {
		case qaServiceRunning:
			return true, nil
		case qaServiceStarting:
			return false, nil
		default:
			return false, fmt.Errorf("startup stopped before SCM reported Running (state %d)", state)
		}
	}); err != nil {
		return fmt.Errorf("wait for new service startup: %w", err)
	}
	return nil
}

func rollbackQAService(ctx context.Context, svc qaInstalledService, poll time.Duration) error {
	stopRequested := false
	if err := pollQAService(ctx, poll, func() (bool, error) {
		state, err := svc.state()
		if err != nil {
			return false, err
		}
		switch state {
		case qaServiceStopped:
			return true, nil
		case qaServiceRunning:
			if stopRequested {
				return false, nil
			}
			if err := svc.stop(); err != nil {
				// The service may already have stopped after Query. Never
				// assume that the service stopped from the failed control call.
				return false, err
			}
			stopRequested = true
			return false, nil
		case qaServiceStarting, qaServiceStopping:
			return false, nil
		default:
			return false, fmt.Errorf("cannot safely stop service in state %d", state)
		}
	}); err != nil {
		return err
	}
	return svc.remove()
}

func pollQAService(ctx context.Context, interval time.Duration, condition func() (bool, error)) error {
	timer := time.NewTicker(interval)
	defer timer.Stop()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if done, err := condition(); done || err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
	}
}
