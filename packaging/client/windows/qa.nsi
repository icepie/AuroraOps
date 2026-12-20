Unicode True
!include "MUI2.nsh"
!include "x64.nsh"
!ifndef PAYLOAD
  !error "Set PAYLOAD to a prebuilt x64 AuroraOps client .exe"
!endif
!ifndef OUTFILE
  !error "Set OUTFILE to the QA Setup.exe path"
!endif
!ifndef EDITION
  !error "Set EDITION to stable or performance"
!endif

Name "AuroraOps ${EDITION} QA (no service)"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\AuroraOps-QA\${EDITION}"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_TEXT_WELCOME_INFO_TITLE "AuroraOps packaging QA"
!define MUI_TEXT_WELCOME_INFO_TEXT "This test package only installs the desktop executable. It does not register or start a Windows service, enroll this machine, or contact a server."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
    ${IfNot} ${RunningX64}
        MessageBox MB_ICONSTOP "This QA package requires an x64 Windows installation."
        Abort
    ${EndIf}
FunctionEnd

Section "Desktop files"
    SetOutPath "$INSTDIR"
    File /oname=auroraops-client.exe "${PAYLOAD}"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
    Delete "$INSTDIR\auroraops-client.exe"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
SectionEnd
