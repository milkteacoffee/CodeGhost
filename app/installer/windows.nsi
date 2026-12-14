Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetDatablockOptimize on
Name "CodeGhost"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\CodeGhost"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "InstallLocation"
ShowInstDetails show
ShowUninstDetails show
VIProductVersion "${VERSION}"
VIAddVersionKey /LANG=2052 "ProductName" "CodeGhost"
VIAddVersionKey /LANG=2052 "FileDescription" "CodeGhost 用户安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "${VERSION}"
!include "MUI2.nsh"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\CodeGhost.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  SetShellVarContext current
FunctionEnd

Section "CodeGhost" Main
  SetOutPath "$INSTDIR"
  SetOverwrite on
  ClearErrors
  File /oname=CodeGhost.exe "${PAYLOAD}"
  IfErrors install_failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors install_failed
  CreateDirectory "$SMPROGRAMS\CodeGhost"
  CreateShortcut "$SMPROGRAMS\CodeGhost\CodeGhost.lnk" "$INSTDIR\CodeGhost.exe"
  CreateShortcut "$DESKTOP\CodeGhost.lnk" "$INSTDIR\CodeGhost.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "DisplayName" "CodeGhost"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "DisplayIcon" "$INSTDIR\CodeGhost.exe"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "NoRepair" 1
  Goto install_done
  install_failed:
    MessageBox MB_OK|MB_ICONEXCLAMATION "无法完成安装。请退出 CodeGhost 后重试，已有对话和配置不会删除。" /SD IDOK
    SetErrorLevel 2
    Abort
  install_done:
SectionEnd

Function un.onInit
  SetShellVarContext current
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost" "InstallLocation"
  StrCmp $0 $INSTDIR uninstall_allowed
    MessageBox MB_OK|MB_ICONEXCLAMATION "安装路径与登记信息不符，未删除任何文件。" /SD IDOK
    Abort
  uninstall_allowed:
FunctionEnd

Section "Uninstall"
  ClearErrors
  Delete "$INSTDIR\CodeGhost.exe"
  IfErrors uninstall_failed
  Delete "$SMPROGRAMS\CodeGhost\CodeGhost.lnk"
  RMDir "$SMPROGRAMS\CodeGhost"
  Delete "$DESKTOP\CodeGhost.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodeGhost"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto uninstall_done
  uninstall_failed:
    MessageBox MB_OK|MB_ICONEXCLAMATION "CodeGhost 正在使用中，请退出后重试卸载。" /SD IDOK
    SetErrorLevel 2
    Abort
  uninstall_done:
SectionEnd
