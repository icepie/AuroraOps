package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

const scmStateACL = "O:SYD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"

func prepareWindowsStateDir() (string, error) {
	// Unlike user config/temporary directories, the OS Program Files directory
	// does not allow ordinary desktop users to create/replace a child here.
	parent, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil || !filepath.IsAbs(parent) {
		return "", errors.New("cannot determine protected machine program directory")
	}
	dir := filepath.Join(parent, "AuroraOps Client State")
	dirUTF16, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return "", err
	}
	sd, err := windows.SecurityDescriptorFromString(scmStateACL)
	if err != nil {
		return "", err
	}
	attrs := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
	err = windows.CreateDirectory(dirUTF16, &attrs)
	if err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return "", fmt.Errorf("create protected machine state directory: %w", err)
	}
	if err := verifySCMStatePath(dir, true); err != nil {
		return "", err
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	for _, entry := range files {
		if err := verifySCMStatePath(filepath.Join(dir, entry.Name()), false); err != nil {
			return "", err
		}
	}
	return dir, nil
}

func verifySCMStatePath(path string, directory bool) error {
	pathUTF16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	attributes, err := windows.GetFileAttributes(pathUTF16)
	if err != nil || attributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 ||
		(attributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0) != directory {
		return errors.New("unexpected object or reparse point in machine service state")
	}
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil {
		return errors.New("cannot verify machine service state owner")
	}
	if !owner.IsWellKnown(windows.WinLocalSystemSid) && (directory || !owner.IsWellKnown(windows.WinBuiltinAdministratorsSid)) {
		return errors.New("machine service state owner is not trusted")
	}
	if directory {
		control, _, err := sd.Control()
		if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
			return errors.New("machine service state directory must have a protected ACL")
		}
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil || int(dacl.AceCount) != 2 {
		return errors.New("machine service state must allow only LocalSystem and Administrators")
	}
	hasSystem, hasAdmins := false, false
	for i := uint16(0); i < dacl.AceCount; i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, uint32(i), &ace); err != nil || ace == nil ||
			ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Mask != (windows.STANDARD_RIGHTS_REQUIRED|windows.SYNCHRONIZE|0x01ff) {
			return errors.New("unexpected machine service state ACL rule")
		}
		trustee := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		hasSystem = hasSystem || trustee.IsWellKnown(windows.WinLocalSystemSid)
		hasAdmins = hasAdmins || trustee.IsWellKnown(windows.WinBuiltinAdministratorsSid)
	}
	if !hasSystem || !hasAdmins {
		return errors.New("unexpected machine service state ACL trustee")
	}
	return nil
}
