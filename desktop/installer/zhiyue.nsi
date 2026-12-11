# -*- coding: utf-8 -*-
Unicode true
SetCompressor /SOLID lzma
!include MUI2.nsh
!include x64.nsh
!include WinVer.nsh
!include install-checks.nsh
!include file-checks.nsh
!include setup-lock.nsh
!include install-identity.nsh

!ifndef PAYLOAD
  !error "Pass the payload lists, /DOUTPUT and /DVERSION from build-installer.ps1"
!endif

Name "知页 v${VERSION}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Zhiyue"
RequestExecutionLevel user
Icon "..\Assets\zhiyue.ico"
UninstallIcon "..\Assets\zhiyue.ico"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "知页"
VIAddVersionKey /LANG=2052 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=2052 "CompanyName" "Actionqaq"
VIAddVersionKey /LANG=2052 "FileDescription" "知页 Windows x64 安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "${VERSION}.0"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Actionqaq"

!define APPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Zhiyue"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装知页 v${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "将知页安装到当前用户的程序目录。$\r$\n$\r$\n安装前会逐项检测 .NET Framework 4.8 和 WebView2；已有且满足要求的依赖直接跳过，缺失时先征求许可再联网安装。$\r$\n$\r$\n笔记和图片保存在独立的数据目录，更新与卸载均不清理这些数据。"
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckInstallLocation
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\StudyReview.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开知页"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Var RuntimeCode
Var SilentArgument

Function CheckInstallLocation
  !include "${VALIDATE_INSTALL_INCLUDE}"
  Push "$INSTDIR\zhiyue-install.ini"
  Call CheckPayloadPath
  Push "$INSTDIR\Uninstall.exe"
  Call CheckPayloadPath
  Push "$SMPROGRAMS\知页\知页.lnk"
  Call CheckPayloadPath
  Push "$SMPROGRAMS\知页\卸载知页.lnk"
  Call CheckPayloadPath
  Call CheckInstallDirectory
FunctionEnd

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "知页需要 Windows 10 或更新版本的 x64 系统。"
    SetErrorLevel 1
    Quit
  ${EndIf}
  Call AcquireSetupLock
  SetRegView 64
  SetShellVarContext current
  ReadRegStr $RegisteredDir HKCU "${APPKEY}" "InstallLocation"
  ${If} $RegisteredDir != ""
    StrCpy $INSTDIR $RegisteredDir
  ${EndIf}
FunctionEnd

Section "知页" MainSection
  Call CheckInstallLocation
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "prerequisites.ps1"
  StrCpy $SilentArgument ""
  IfSilent 0 +2
    StrCpy $SilentArgument "-Silent"
  DetailPrint "检查运行环境：已满足要求的依赖直接跳过。"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\prerequisites.ps1" $SilentArgument'
  Pop $RuntimeCode
  ${If} $RuntimeCode == 3010
    IfSilent +2
      MessageBox MB_OK|MB_ICONINFORMATION "运行环境需要重启才能生效。请自行重启电脑，然后重新运行此安装包。程序尚未安装，本次不会自动重启。"
    SetErrorLevel 3010
    Abort
  ${ElseIf} $RuntimeCode == 1602
    IfSilent +2
      MessageBox MB_OK|MB_ICONINFORMATION "已取消运行环境安装。知页程序文件尚未改动。"
    SetErrorLevel 1602
    Abort
  ${ElseIf} $RuntimeCode != 0
    IfSilent +2
      MessageBox MB_OK|MB_ICONSTOP "运行环境准备失败，知页程序文件尚未改动。请检查网络、管理员许可或微软安装程序提示，然后重试。$\r$\n详细原因见安装窗口的“显示详情”。"
    SetErrorLevel 1
    Abort
  ${EndIf}
  ; Dependencies can take time: check again in case the user started the old app.
  Call CheckInstallLocation
  ClearErrors
  SetOutPath "$INSTDIR"
  !include "${PAYLOAD_INCLUDE}"
  Call WriteInstallIdentity
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  Call CheckInstallWrites
  SetOutPath "$INSTDIR"
  CreateDirectory "$SMPROGRAMS\知页"
  CreateShortcut "$SMPROGRAMS\知页\知页.lnk" "$INSTDIR\StudyReview.exe"
  CreateShortcut "$SMPROGRAMS\知页\卸载知页.lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${APPKEY}" "DisplayName" "知页"
  WriteRegStr HKCU "${APPKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${APPKEY}" "Publisher" "Actionqaq"
  WriteRegStr HKCU "${APPKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${APPKEY}" "DisplayIcon" "$INSTDIR\StudyReview.exe"
  WriteRegStr HKCU "${APPKEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${APPKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APPKEY}" "NoRepair" 1
  Call CheckInstallWrites
  SetErrorLevel 0
SectionEnd

Function un.onInit
  Call un.AcquireSetupLock
  SetRegView 64
  SetShellVarContext current
  Push "$INSTDIR\zhiyue-install.ini"
  Call un.CheckPayloadPath
  Call un.CheckInstallIdentity
  !include "${VALIDATE_REMOVE_INCLUDE}"
  ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
  ${If} $0 == $INSTDIR
    Push "$SMPROGRAMS\知页\知页.lnk"
    Call un.CheckPayloadPath
    Push "$SMPROGRAMS\知页\卸载知页.lnk"
    Call un.CheckPayloadPath
  ${EndIf}
FunctionEnd

Section "Uninstall"
  !include "${REMOVE_INCLUDE}"
  ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
  ${If} $0 == $INSTDIR
    Delete "$SMPROGRAMS\知页\知页.lnk"
    Push "$SMPROGRAMS\知页\知页.lnk"
    Call un.CheckFileRemoved
    Delete "$SMPROGRAMS\知页\卸载知页.lnk"
    Push "$SMPROGRAMS\知页\卸载知页.lnk"
    Call un.CheckFileRemoved
    RMDir "$SMPROGRAMS\知页"
    ClearErrors
    DeleteRegKey HKCU "${APPKEY}"
    IfErrors uninstall_registration_failed
  ${EndIf}
  Delete "$INSTDIR\zhiyue-install.ini"
  Push "$INSTDIR\zhiyue-install.ini"
  Call un.CheckFileRemoved
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  ; Never remove StudyReviewAssistant, workspace, WebView2, or shared runtimes.
  Goto uninstall_complete
uninstall_registration_failed:
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "卸载信息未能清理，卸载尚未完成。安装标记与卸载程序已保留，请检查权限后重试。知识库数据不会被清理。"
  SetErrorLevel 1
  Abort
uninstall_complete:
SectionEnd
