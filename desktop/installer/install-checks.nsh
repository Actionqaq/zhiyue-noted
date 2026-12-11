!include LogicLib.nsh

Var ApprovedDir
Var ApprovedVersion
Var RegisteredDir
Var ProbePath
Var DetectedVersion
Var VersionStatus

Function ReadInstalledVersion
  InitPluginsDir
  File /oname=$PLUGINSDIR\installed-version.ps1 "${__FILEDIR__}\installed-version.ps1"
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\installed-version.ps1" -Executable "$ProbePath\StudyReview.exe" -Target "${VERSION}"'
  Pop $VersionStatus
  Pop $DetectedVersion
FunctionEnd

; Called both when leaving the directory page and immediately before copying files.
Function CheckInstallDirectory
  ; Choosing another folder still changes the shared uninstall registration.
  StrCmp $RegisteredDir "" check_destination
  StrCmp $RegisteredDir $INSTDIR check_destination
  IfFileExists "$RegisteredDir\StudyReview.exe" 0 check_destination
  StrCpy $ProbePath $RegisteredDir
  Call ReadInstalledVersion
  StrCmp $VersionStatus "11" newer
check_destination:
  IfFileExists "$INSTDIR\StudyReview.exe" existing fresh
existing:
  StrCpy $ProbePath $INSTDIR
  Call ReadInstalledVersion
  StrCmp $VersionStatus "11" newer
  StrCmp $VersionStatus "10" same_version
  StrCmp $VersionStatus "0" upgrade_version
  IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "无法识别所选目录中的程序版本，已停止覆盖。请选择空文件夹安装知页 v${VERSION}。新安装会沿用原来的本地笔记。"
  SetErrorLevel 1
  Abort
newer:
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "已有知页 v$DetectedVersion，高于本安装包 v${VERSION}，已停止安装。请使用相同或更高版本的安装包。"
  SetErrorLevel 1
  Abort
same_version:
  StrCpy $0 "是否重新安装知页 v$DetectedVersion？"
  Goto check_approval
upgrade_version:
  StrCpy $0 "是否更新知页 v$DetectedVersion → v${VERSION}？"
  StrCmp $DetectedVersion "20261022-095356" 0 check_approval
    StrCpy $0 "是否更新知页预览版（20261022-095356）→ v${VERSION}？"
check_approval:
  StrCmp $ApprovedDir $INSTDIR 0 ask_update
  StrCmp $ApprovedVersion $DetectedVersion check_lock
ask_update:
  IfSilent refuse_update
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 \
    "$0$\r$\n$\r$\n笔记和图片保留在原数据目录。选择“否”将取消此次更新。" IDYES approved
refuse_update:
  SetErrorLevel 1602
  Abort
approved:
  StrCpy $ApprovedDir $INSTDIR
  StrCpy $ApprovedVersion $DetectedVersion
check_lock:
  ; Opening with no sharing detects a running/locked executable without stopping it.
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\StudyReview.exe", i 0x80000000, i 0, p 0, i 3, i 0, p 0) p.r0'
  ${If} $0 == -1
    IfSilent +2
      MessageBox MB_OK|MB_ICONEXCLAMATION "知页正在运行，或程序文件被占用。请先退出知页，再运行安装包。"
    SetErrorLevel 1
    Abort
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'
  Return
fresh:
  ; Do not merge an application into a nonempty, unrecognized directory.
  FindFirst $0 $1 "$INSTDIR\*"
directory_loop:
  StrCmp $1 "" directory_empty
  StrCmp $1 "." directory_next
  StrCmp $1 ".." directory_next
  FindClose $0
  IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "请选择空文件夹，或选择已有知页程序所在的文件夹。安装包不会合并到其他非空目录。"
  SetErrorLevel 1
  Abort
directory_next:
  FindNext $0 $1
  Goto directory_loop
directory_empty:
  FindClose $0
FunctionEnd

Function CheckInstallWrites
  IfErrors 0 writes_complete
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "未能完整写入程序文件或安装信息，安装尚未完成。请检查目录权限或文件占用，再重试。知识库数据不会被清理。"
  SetErrorLevel 1
  Abort
writes_complete:
FunctionEnd
