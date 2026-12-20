//go:build (windows && scmsetupqa) || !windows

package main

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"
)

type fakeQAService struct {
	events                       *[]string
	startErr, stopErr, deleteErr error
	states                       []qaServiceState
}

func (s fakeQAService) log(event string) { *s.events = append(*s.events, event) }
func (s *fakeQAService) start() error    { s.log("start"); return s.startErr }
func (s *fakeQAService) stop() error     { s.log("stop"); return s.stopErr }
func (s *fakeQAService) remove() error   { s.log("remove-service"); return s.deleteErr }
func (s *fakeQAService) close() error    { s.log("close"); return nil }
func (s *fakeQAService) state() (qaServiceState, error) {
	s.log("query")
	if len(s.states) == 0 {
		return qaServiceUnexpected, errors.New("cannot establish state")
	}
	state := s.states[0]
	s.states = s.states[1:]
	return state, nil
}

func TestSCMInstallTransaction(t *testing.T) {
	failure := errors.New("fixture failure")
	for _, tc := range []struct {
		name        string
		service     fakeQAService
		registerErr error
		wantError   bool
		want        []string
	}{
		{
			name:    "fresh install runs",
			service: fakeQAService{states: []qaServiceState{qaServiceStarting, qaServiceRunning}},
			want:    []string{"provision", "register", "start", "query", "query", "close"},
		},
		{
			name:        "conflicting registration never stops or deletes existing service",
			registerErr: failure, wantError: true,
			want: []string{"provision", "register", "remove-image"},
		},
		{
			name:      "start failure may still require stopping new service",
			service:   fakeQAService{startErr: failure, states: []qaServiceState{qaServiceRunning, qaServiceStopping, qaServiceStopped}},
			wantError: true,
			want:      []string{"provision", "register", "start", "query", "stop", "query", "query", "remove-service", "remove-image", "close"},
		},
		{
			name:      "failure to stop preserves the new service image",
			service:   fakeQAService{startErr: failure, stopErr: failure, states: []qaServiceState{qaServiceRunning}},
			wantError: true,
			want:      []string{"provision", "register", "start", "query", "stop", "close"},
		},
		{
			name:      "failure to remove service preserves its image",
			service:   fakeQAService{startErr: failure, deleteErr: failure, states: []qaServiceState{qaServiceStopped}},
			wantError: true,
			want:      []string{"provision", "register", "start", "query", "remove-service", "close"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var events []string
			tc.service.events = &events
			err := installQAService(context.Background(), qaInstallCallbacks{
				pollPeriod: time.Millisecond, rollbackLimit: time.Second,
				provisionImage: func() (func() error, error) {
					events = append(events, "provision")
					return func() error { events = append(events, "remove-image"); return nil }, nil
				},
				register: func() (qaInstalledService, error) {
					events = append(events, "register")
					if tc.registerErr != nil {
						return nil, tc.registerErr
					}
					return &tc.service, nil
				},
			})
			if (err != nil) != tc.wantError || !reflect.DeepEqual(events, tc.want) {
				t.Fatalf("got events %v error=%v, want %v error=%v", events, err, tc.want, tc.wantError)
			}
		})
	}
}
