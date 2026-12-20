//go:build windows && scmsetupqa

package main

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unsafe"

	"auroraops-client/internal/service"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

// The build script supplies the exact client from the same checkout via a Go
// overlay. Do not copy the running Setup.exe or install a user-supplied path.
//
//go:embed scm-qa-client.exe
var embeddedSCMClient []byte

const qaInstallDirName = "AuroraOps Stable SCM QA"

func runWindowsInstallService(args []string) error {
	flags := flag.NewFlagSet("windows-install-service", flag.ContinueOnError)
	accept := flags.Bool("approve-system-service", false, "I explicitly approve a LocalSystem service starting now and after reboot")
	server := flags.String("server", "", "approved enrollment HTTPS origin")
	operator := flags.String("operator-sid", "", "SID of the authorized ordinary local Windows desktop user")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 || !*accept {
		return errors.New("installation requires explicit --approve-system-service, --server and --operator-sid")
	}
	if !windows.GetCurrentProcessToken().IsElevated() {
		return errors.New("run this separate QA setup from an elevated administrator session")
	}
	origin, err := service.MachineHTTPSOrigin(*server)
	if err != nil {
		return err
	}
	operatorSID, err := approvedLocalUserSID(*operator)
	if err != nil {
		return err
	}
	if len(embeddedSCMClient) < 1024 || !bytes.HasPrefix(embeddedSCMClient, []byte("MZ")) {
		return errors.New("the QA setup contains no Windows client payload")
	}
	programFiles, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil || !filepath.IsAbs(programFiles) || strings.HasPrefix(programFiles, `\\`) {
		return errors.New("cannot establish a local protected Program Files directory")
	}
	targetDir := filepath.Join(programFiles, qaInstallDirName)
	image := filepath.Join(targetDir, "auroraops-client.exe")

	manager, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("open local SCM: %w", err)
	}
	defer manager.Disconnect()
	existing, err := manager.OpenService(scmName)
	if err == nil {
		_ = existing.Close()
		return errors.New("a service with that name already exists; this QA setup does not overwrite or upgrade it")
	}
	if !errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		return fmt.Errorf("could not rule out an existing service: %w", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	if err := installQAService(ctx, qaInstallCallbacks{
		pollPeriod:    250 * time.Millisecond,
		rollbackLimit: 20 * time.Second,
		provisionImage: func() (func() error, error) {
			return createQAImage(targetDir, image, operatorSID, embeddedSCMClient)
		},
		register: func() (qaInstalledService, error) {
			// mgr.CreateService quotes every argument via Windows EscapeArg;
			// this is a direct local Win32 API call, not a shell command.
			args := []string{"windows-service", "--server", origin, "--operator-sid", operatorSID}
			s, err := manager.CreateService(scmName, image, mgr.Config{
				DisplayName:      "AuroraOps Client (Stable QA)",
				ServiceType:      windows.SERVICE_WIN32_OWN_PROCESS,
				StartType:        mgr.StartAutomatic,
				ErrorControl:     windows.SERVICE_ERROR_NORMAL,
				ServiceStartName: "LocalSystem",
			}, args...)
			if err != nil {
				return nil, err
			}
			return nativeQAService{svc: s, imageArgs: append([]string{image}, args...)}, nil
		},
	}); err != nil {
		return err
	}
	fmt.Println("AuroraOps Stable QA service is running and configured to start at reboot. Device registration still requires your approval.")
	fmt.Printf("Desktop client: %s\n", image)
	return nil
}

func approvedLocalUserSID(raw string) (string, error) {
	sid, err := windows.StringToSid(strings.TrimSpace(raw))
	if err != nil {
		return "", errors.New("operator SID must identify one local Windows desktop user")
	}
	_, domain, kind, err := sid.LookupAccount("")
	if err != nil || kind != windows.SidTypeUser {
		return "", errors.New("operator SID must resolve to one local user, not a group")
	}
	computer, err := os.Hostname()
	if err != nil || !strings.EqualFold(computer, domain) {
		return "", errors.New("QA setup requires an operator account local to this computer")
	}
	return sid.String(), nil
}

const qaImageRights = windows.FILE_GENERIC_READ | windows.FILE_GENERIC_EXECUTE

func qaInstallSDDL(operator string, directory bool) string {
	inherit := ""
	if directory {
		inherit = "OICI"
	}
	return fmt.Sprintf("O:BAD:P(A;%s;FA;;;SY)(A;%s;FA;;;BA)(A;%s;0x%x;;;%s)", inherit, inherit, inherit, qaImageRights, operator)
}

func qaSecurityAttributes(sddl string) (*windows.SecurityAttributes, error) {
	desc, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return nil, err
	}
	return &windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: desc,
	}, nil
}

// Fresh-only: directory and image ACLs exist before any bytes are written.
// Never remove a preexisting directory or file; no recursive removal.
func createQAImage(dir, image, operator string, payload []byte) (cleanup func() error, err error) {
	parent := filepath.Dir(dir)
	parent16, err := windows.UTF16PtrFromString(parent)
	if err != nil {
		return nil, err
	}
	attributes, err := windows.GetFileAttributes(parent16)
	if err != nil || attributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 || attributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return nil, errors.New("Program Files parent is not a plain, local directory")
	}

	dir16, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return nil, err
	}
	dirSecurity, err := qaSecurityAttributes(qaInstallSDDL(operator, true))
	if err != nil {
		return nil, err
	}
	if err = windows.CreateDirectory(dir16, dirSecurity); err != nil {
		return nil, fmt.Errorf("create protected installation folder (must not already exist): %w", err)
	}

	createdImage := false
	cleanup = func() error {
		if createdImage {
			if err := os.Remove(image); err != nil && !errors.Is(err, os.ErrNotExist) {
				return fmt.Errorf("remove new service image: %w", err)
			}
		}
		if err := os.Remove(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("remove new installation folder: %w", err)
		}
		return nil
	}
	removeOwn := cleanup
	defer func() {
		if err != nil {
			err = errors.Join(err, removeOwn())
		}
	}()

	image16, err := windows.UTF16PtrFromString(image)
	if err != nil {
		return nil, err
	}
	imageSecurity, err := qaSecurityAttributes(qaInstallSDDL(operator, false))
	if err != nil {
		return nil, err
	}
	handle, err := windows.CreateFile(image16, windows.GENERIC_WRITE, 0, imageSecurity,
		windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, fmt.Errorf("create protected client image: %w", err)
	}
	createdImage = true
	f := os.NewFile(uintptr(handle), image)
	_, copyErr := io.Copy(f, bytes.NewReader(payload))
	if syncErr := f.Sync(); syncErr != nil {
		copyErr = errors.Join(copyErr, syncErr)
	}
	if err = errors.Join(copyErr, f.Close()); err != nil {
		return nil, fmt.Errorf("write embedded client image: %w", err)
	}
	return cleanup, nil
}

type nativeQAService struct {
	svc       *mgr.Service
	imageArgs []string
}

func (s nativeQAService) start() error {
	config, err := s.svc.Config()
	if err != nil {
		return err
	}
	if err := verifyQAServiceConfig(config, s.imageArgs); err != nil {
		return err
	}
	return s.svc.Start()
}

func verifyQAServiceConfig(config mgr.Config, expected []string) error {
	got, err := windows.DecomposeCommandLine(config.BinaryPathName)
	if err != nil || len(got) == 0 || len(expected) == 0 || !strings.EqualFold(got[0], expected[0]) ||
		!slices.Equal(got[1:], expected[1:]) {
		return errors.New("created SCM service did not retain the protected image path and fixed arguments")
	}
	if config.StartType != mgr.StartAutomatic || config.ServiceType != windows.SERVICE_WIN32_OWN_PROCESS ||
		!strings.EqualFold(config.ServiceStartName, "LocalSystem") {
		return errors.New("created SCM service did not retain LocalSystem, own-process and automatic startup settings")
	}
	return nil
}
func (s nativeQAService) remove() error { return s.svc.Delete() }
func (s nativeQAService) close() error  { return s.svc.Close() }

func (s nativeQAService) stop() error {
	_, err := s.svc.Control(svc.Stop)
	if errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) {
		return nil
	}
	return err
}

func (s nativeQAService) state() (qaServiceState, error) {
	status, err := s.svc.Query()
	if err != nil {
		return qaServiceUnexpected, err
	}
	switch status.State {
	case svc.Running:
		return qaServiceRunning, nil
	case svc.StartPending:
		return qaServiceStarting, nil
	case svc.Stopped:
		return qaServiceStopped, nil
	case svc.StopPending:
		return qaServiceStopping, nil
	default:
		return qaServiceUnexpected, nil
	}
}
