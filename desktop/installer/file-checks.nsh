!ifndef ZHIYUE_FILE_CHECKS_NSH
!define ZHIYUE_FILE_CHECKS_NSH
!include LogicLib.nsh
!include FileFunc.nsh

; Consume one absolute payload-file path. Check every existing ancestor before
; probing the file, so a junction cannot redirect even a missing target outside
; the selected installation. OPEN_EXISTING never creates or changes the file.
!macro ZhiyuePayloadPathCheck PREFIX ACCESS
Function ${PREFIX}CheckPayloadPath
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  System::Call 'kernel32::GetFullPathNameW(w "$R0", i ${NSIS_MAX_STRLEN}, w .R1, p 0) i.R2'
  ${If} $R2 == 0
  ${OrIf} $R2 >= ${NSIS_MAX_STRLEN}
    Goto unsafe
  ${EndIf}
  StrCpy $R0 $R1
ancestors:
  System::Call 'kernel32::GetFileAttributesW(w "$R1") i.R2 ?e'
  Pop $R3
  ${If} $R2 == -1
    ${If} $R3 != 2
    ${AndIf} $R3 != 3
      Goto unsafe
    ${EndIf}
  ${Else}
    IntOp $R3 $R2 & 0x400
    IntCmp $R3 0 +2
      Goto unsafe
    StrCmp $R1 $R0 target ancestor
target:
    IntOp $R3 $R2 & 0x10
    IntCmp $R3 0 +2
      Goto unsafe
    IntOp $R3 $R2 & 0x1
    IntCmp $R3 0 +2
      Goto unsafe
    Goto parent
ancestor:
    IntOp $R3 $R2 & 0x10
    IntCmp $R3 0 unsafe
  ${EndIf}
parent:
  ${GetParent} "$R1" $R4
  StrLen $R3 $R4
  ${If} $R3 == 2
    StrCpy $R3 $R4 1 1
    ${If} $R3 == ":"
      StrCpy $R4 "$R4\"
    ${EndIf}
  ${EndIf}
  StrCmp $R4 "" ancestors_complete
  StrCmp $R4 $R1 ancestors_complete
  StrCpy $R1 $R4
  Goto ancestors
ancestors_complete:
  System::Call 'kernel32::GetFileAttributesW(w "$R0") i.R2 ?e'
  Pop $R3
  ${If} $R2 == -1
    ${If} $R3 == 2
    ${OrIf} $R3 == 3
      Goto checked
    ${EndIf}
    Goto unsafe
  ${EndIf}
  System::Call 'kernel32::CreateFileW(w "$R0", i ${ACCESS}, i 0, p 0, i 3, i 0, p 0) p.R5'
  IntCmp $R5 -1 unsafe
  ; NSIS extracts over an existing file in place. A hard link could therefore
  ; change another file outside this installation even without a junction.
  System::Alloc 52
  Pop $R4
  ${If} $R4 == 0
    System::Call 'kernel32::CloseHandle(p R5)'
    Goto unsafe
  ${EndIf}
  System::Call 'kernel32::GetFileInformationByHandle(p R5, p R4) i.R2'
  ; BY_HANDLE_FILE_INFORMATION.nNumberOfLinks is a DWORD at byte offset 40.
  IntOp $R4 $R4 + 40
  System::Call '*$R4(i .R3)'
  IntOp $R4 $R4 - 40
  System::Free $R4
  System::Call 'kernel32::CloseHandle(p R5)'
  ${If} $R2 == 0
  ${OrIf} $R3 != 1
    Goto unsafe
  ${EndIf}
checked:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Return
unsafe:
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "程序路径包含链接、不可写文件或被占用的文件，已停止操作。请检查目录权限并退出知页后重试。$\r$\n$\r$\n$R0"
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  SetErrorLevel 1
  Abort
FunctionEnd
!macroend

!insertmacro ZhiyuePayloadPathCheck "" 0x40000000
!insertmacro ZhiyuePayloadPathCheck "un." 0x10000

; Consume one known payload-file path after Delete. Unknown files/directories
; are intentionally outside this check and may keep their parent nonempty.
Function un.CheckFileRemoved
  Exch $R0
  Push $R1
  Push $R2
  System::Call 'kernel32::GetFileAttributesW(w "$R0") i.R1 ?e'
  Pop $R2
  ${If} $R1 == -1
    ${If} $R2 == 2
    ${OrIf} $R2 == 3
      Goto removed
    ${EndIf}
  ${EndIf}
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "部分程序文件未能删除，卸载尚未完成。请检查目录权限或文件占用后重试。安装信息和知识库数据将保留。$\r$\n$\r$\n$R0"
  Pop $R2
  Pop $R1
  Pop $R0
  SetErrorLevel 1
  Abort
removed:
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd
!endif
