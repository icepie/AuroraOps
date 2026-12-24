; AuroraOps Windows installer (NSIS 3, Unicode)
;
; makensis /DVERSION=0.2.7 /DSRC_EXE=path\to\auroraops-client-rs.exe \
;          /DOUT_FILE=path\to\AuroraOps-Setup-0.2.7-windows-amd64.exe installer.nsi
;
; Silent install / in-place upgrade:   AuroraOps-Setup.exe /S
; Silent uninstall:                     "%ProgramFiles%\AuroraOps\uninstall.exe" /S
;
; The binary keeps its internal name (auroraops-client-rs.exe) because the SCM
; service path and the self-update channel depend on it; every user-facing
; label (shortcuts, Apps & Features, dialogs) only shows "AuroraOps".

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
RequestExecutionLevel admin

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef SRC_EXE
  !error "SRC_EXE must point to the built client executable"
!endif
!ifndef VI_VERSION
  !define VI_VERSION "${VERSION}.0"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "AuroraOps-Setup-${VERSION}-windows-amd64.exe"
!endif

!define PRODUCT      "AuroraOps"
!define PUBLISHER    "AuroraOps"
!define EXE_NAME     "auroraops-client-rs.exe"
!define SERVICE_NAME "AuroraOpsAgent"
!define UNINST_KEY   "Software\Microsoft\Windows\CurrentVersion\Uninstall\AuroraOps"
!define RUN_KEY      "Software\Microsoft\Windows\CurrentVersion\Run"
; Allow callers to pass an absolute path (/DICON_FILE=...); Windows
; makensis.exe resolves relative File paths against its working directory.
!ifndef ICON_FILE
  !define ICON_FILE  "../../assets/auroraops.ico"
!endif

Name "${PRODUCT}"
OutFile "${OUT_FILE}"
InstallDir "$PROGRAMFILES64\AuroraOps"
InstallDirRegKey HKLM "${UNINST_KEY}" "InstallLocation"
BrandingText "${PRODUCT} ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow

; Version resource ("Details" tab of the installer file)
VIProductVersion "${VI_VERSION}"
VIAddVersionKey /LANG=2052 "ProductName"     "${PRODUCT}"
VIAddVersionKey /LANG=2052 "CompanyName"     "${PUBLISHER}"
VIAddVersionKey /LANG=2052 "FileDescription" "${PRODUCT} 客户端安装程序"
VIAddVersionKey /LANG=2052 "FileVersion"     "${VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion"  "${VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright"  "© ${PUBLISHER}"

!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define MUI_ICON   "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "欢迎安装 ${PRODUCT} 客户端"
!define MUI_WELCOMEPAGE_TEXT "安装程序将在本机安装 ${PRODUCT} 运维客户端，并注册为系统后台服务。$\r$\n$\r$\n安装完成后，输入管理员提供的登记码，或通过局域网自动发现即可接入统一运维平台。$\r$\n$\r$\n点击「下一步」继续。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE_NAME}"
!define MUI_FINISHPAGE_RUN_PARAMETERS "gui"
!define MUI_FINISHPAGE_RUN_TEXT "立即打开 ${PRODUCT}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "${PRODUCT} 需要 64 位 Windows。"
    Abort
  ${EndIf}
  SetRegView 64
  ; Upgrades reuse the previous install directory.
  ReadRegStr $0 HKLM "${UNINST_KEY}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Function un.onInit
  SetRegView 64
FunctionEnd

!macro StopClient
  nsExec::Exec 'sc.exe stop ${SERVICE_NAME}'
  Pop $0
  Sleep 1500
  nsExec::Exec 'taskkill.exe /F /IM ${EXE_NAME}'
  Pop $0
  Sleep 500
!macroend

Section "Install"
  SetShellVarContext all
  !insertmacro StopClient

  SetOutPath "$INSTDIR"
  SetOverwrite on
  ClearErrors
  File "/oname=${EXE_NAME}" "${SRC_EXE}"
  ${If} ${Errors}
    ; The file may still be held briefly by the stopping service.
    Sleep 3000
    ClearErrors
    File "/oname=${EXE_NAME}" "${SRC_EXE}"
    ${If} ${Errors}
      MessageBox MB_ICONSTOP "无法写入 $INSTDIR\${EXE_NAME}。$\r$\n如已开启防卸载保护，请先在管理后台临时解除保护后重试。"
      Abort
    ${EndIf}
  ${EndIf}
  File "/oname=auroraops.ico" "${ICON_FILE}"

  ; Register / refresh and start the LocalSystem background service.
  nsExec::Exec '"$INSTDIR\${EXE_NAME}" install-service'
  Pop $0
  ${If} $0 != 0
    DetailPrint "后台服务注册返回 $0"
  ${EndIf}

  ; Tray / desktop app for every interactive user.
  WriteRegStr HKLM "${RUN_KEY}" "${PRODUCT}" '"$INSTDIR\${EXE_NAME}" gui --start-hidden'

  CreateDirectory "$SMPROGRAMS\${PRODUCT}"
  CreateShortcut "$SMPROGRAMS\${PRODUCT}\${PRODUCT}.lnk" "$INSTDIR\${EXE_NAME}" "gui" "$INSTDIR\auroraops.ico"
  CreateShortcut "$SMPROGRAMS\${PRODUCT}\卸载 ${PRODUCT}.lnk" "$INSTDIR\uninstall.exe" "" "$INSTDIR\auroraops.ico"
  CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${EXE_NAME}" "gui" "$INSTDIR\auroraops.ico"

  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr   HKLM "${UNINST_KEY}" "DisplayName"     "${PRODUCT}"
  WriteRegStr   HKLM "${UNINST_KEY}" "DisplayVersion"  "${VERSION}"
  WriteRegStr   HKLM "${UNINST_KEY}" "Publisher"       "${PUBLISHER}"
  WriteRegStr   HKLM "${UNINST_KEY}" "DisplayIcon"     "$INSTDIR\auroraops.ico"
  WriteRegStr   HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr   HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr   HKLM "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" "$0"

  ; Silent upgrades (pushed from the console) bring the tray app back.
  ${If} ${Silent}
    Exec '"$INSTDIR\${EXE_NAME}" gui --start-hidden'
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  ; Honors tamper protection: fails unless the console issued an unlock lease
  ; or AURORAOPS_UNINSTALL_CODE carries a valid 6-digit code.
  nsExec::ExecToStack '"$INSTDIR\${EXE_NAME}" uninstall-service'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "卸载被拒绝：$\r$\n$1$\r$\n$\r$\n请在管理后台「防篡改保护」中临时解除保护（10 分钟）后重试。"
    Abort
  ${EndIf}

  nsExec::Exec 'taskkill.exe /F /IM ${EXE_NAME}'
  Pop $0
  Sleep 800

  DeleteRegValue HKLM "${RUN_KEY}" "${PRODUCT}"
  Delete "$DESKTOP\${PRODUCT}.lnk"
  RMDir /r "$SMPROGRAMS\${PRODUCT}"
  Delete "$INSTDIR\${EXE_NAME}"
  Delete "$INSTDIR\auroraops-client-rs.old.*"
  Delete "$INSTDIR\auroraops-client-rs.new.*"
  Delete "$INSTDIR\auroraops.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINST_KEY}"
SectionEnd
