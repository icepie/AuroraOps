//go:build windows && scmsetupqa

package main

import (
	"bytes"
	"debug/pe"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc/mgr"
)

func TestWindowsQASetupFirmGateAndEmbeddedClient(t *testing.T) {
	// Running without the explicit approval must fail before checking
	// elevation, opening SCM or creating any folder.
	if err := runWindowsInstallService(nil); err == nil || !strings.Contains(err.Error(), "explicit") {
		t.Fatalf("unexpected empty invocation result: %v", err)
	}
	payload, err := pe.NewFile(bytes.NewReader(embeddedSCMClient))
	if err != nil {
		t.Fatalf("missing or malformed embedded PE: %v", err)
	}
	defer payload.Close()
	if payload.Machine != pe.IMAGE_FILE_MACHINE_AMD64 {
		t.Fatalf("embedded Windows client is not AMD64: %x", payload.Machine)
	}
}

func TestWindowsSetupImageACLGivesOperatorOnlyReadExecute(t *testing.T) {
	user := "S-1-5-21-1-2-3-1001" // synthetic exact operator SID
	if qaImageRights&(windows.FILE_WRITE_DATA|windows.FILE_APPEND_DATA|windows.WRITE_DAC|windows.WRITE_OWNER|windows.DELETE) != 0 {
		t.Fatal("ordinary operator has write, delete or permission-change rights")
	}
	for _, directory := range []bool{false, true} {
		sddl := qaInstallSDDL(user, directory)
		if strings.Contains(sddl, ";;;WD)") || strings.Contains(sddl, ";;;AU)") ||
			strings.Contains(sddl, ";;;BU)") || !strings.Contains(sddl, user) {
			t.Fatalf("unexpected installation ACL: %s", sddl)
		}
		desc, err := windows.SecurityDescriptorFromString(sddl)
		if err != nil {
			t.Fatalf("Windows could not parse installation descriptor: %v", err)
		}
		owner, _, err := desc.Owner()
		if err != nil || owner == nil || !owner.IsWellKnown(windows.WinBuiltinAdministratorsSid) {
			t.Fatal("installation must not be owned by the ordinary desktop operator")
		}
	}
}

func TestWindowsSetupChecksExactQuotedSCMImageAndAutomaticStart(t *testing.T) {
	expected := []string{`C:\Program Files\AuroraOps Stable SCM QA\auroraops-client.exe`,
		"windows-service", "--server", "https://approved.invalid", "--operator-sid", "S-1-5-21-1-2-3-1001"}
	valid := mgr.Config{
		StartType:        mgr.StartAutomatic,
		ServiceType:      windows.SERVICE_WIN32_OWN_PROCESS,
		ServiceStartName: "LocalSystem",
		BinaryPathName:   windows.ComposeCommandLine(expected),
	}
	if err := verifyQAServiceConfig(valid, expected); err != nil {
		t.Fatalf("valid automatic config: %v", err)
	}
	for name, modify := range map[string]func(*mgr.Config){
		"unquoted image":        func(c *mgr.Config) { c.BinaryPathName = strings.Join(expected, " ") },
		"manual startup":        func(c *mgr.Config) { c.StartType = mgr.StartManual },
		"ordinary service user": func(c *mgr.Config) { c.ServiceStartName = "LocalService" },
		"changed arguments":     func(c *mgr.Config) { c.BinaryPathName += " --unexpected" },
	} {
		t.Run(name, func(t *testing.T) {
			bad := valid
			modify(&bad)
			if err := verifyQAServiceConfig(bad, expected); err == nil {
				t.Fatal("unsafe or unexpected service configuration accepted")
			}
		})
	}
}
