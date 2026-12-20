package ipc

import (
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsMachinePipeACL(t *testing.T) {
	knownUser := "S-1-5-21-1-2-3-1001" // synthetic exact operator SID
	descriptor, err := namedPipeDescriptor(WindowsMachineAddress, AccessPolicy{WindowsOperatorSID: knownUser})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(descriptor, "O:SYD:P") || !strings.Contains(descriptor, knownUser) ||
		strings.Contains(descriptor, ";;;WD)") || strings.Contains(descriptor, ";;;AU)") {
		t.Fatalf("unexpected descriptor: %s", descriptor)
	}
	if pipeClientRights&fileCreatePipeInstance != 0 || pipeClientRights&(windows.WRITE_DAC|windows.WRITE_OWNER) != 0 {
		t.Fatal("desktop operator can create instances or modify the protected pipe")
	}
	if _, err := windows.SecurityDescriptorFromString(descriptor); err != nil {
		t.Fatalf("Windows could not parse the descriptor: %v", err)
	}
	if _, err := namedPipeDescriptor(WindowsMachineAddress, AccessPolicy{}); err == nil {
		t.Fatal("machine pipe admitted an unconfigured operator")
	}
	if _, err := namedPipeDescriptor(`\\host\pipe\AuroraOpsMachineServiceV1`, AccessPolicy{}); err == nil {
		t.Fatal("machine pipe admitted a remote endpoint")
	}
}
