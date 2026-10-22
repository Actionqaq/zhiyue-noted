!include LogicLib.nsh

Var ApprovedDir

; Called both when leaving the directory page and immediately before copying files.
Function CheckInstallDirectory
  IfFileExists "$INSTDIR\StudyReview.exe" existing fresh
existing:
  StrCmp $ApprovedDir $INSTDIR check_lock
  IfSilent refuse_update
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 \
    "此位置已有知页。是否更新程序文件？$\r$\n$\r$\n笔记和图片保留在原数据目录，安装包不会删除或替换它们。$\r$\n选择“否”将停止本次安装。" IDYES approved
refuse_update:
  SetErrorLevel 1602
  Abort
approved:
  StrCpy $ApprovedDir $INSTDIR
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
