!ifndef ZHIYUE_INSTALL_IDENTITY_NSH
!define ZHIYUE_INSTALL_IDENTITY_NSH

; The caller checks the error flag after all installation writes. Preserve any
; earlier failure, and leave marker-write failures set for that same check.
Function WriteInstallIdentity
  Push $R0
  Push $R1
  StrCpy $R1 0
  IfErrors 0 identity_write_begin
    StrCpy $R1 1
identity_write_begin:
  ClearErrors
  FileOpen $R0 "$INSTDIR\zhiyue-install.ini" w
  IfErrors identity_write_failed
  ; Unicode prevents a valid path outside the current Windows code page from
  ; being replaced with question marks by the Windows INI-reading API.
  FileWriteUTF16LE /BOM $R0 "[Identity]$\r$\nAppId=Actionqaq.Zhiyue$\r$\nInstallLocation=$INSTDIR$\r$\n"
  IfErrors 0 identity_write_close
    StrCpy $R1 1
identity_write_close:
  FileClose $R0
  IfErrors 0 identity_write_restore
    StrCpy $R1 1
identity_write_restore:
  StrCmp $R1 0 identity_write_complete
identity_write_failed:
  SetErrors
identity_write_complete:
  Pop $R1
  Pop $R0
FunctionEnd

; A copied uninstaller must not operate on another folder. This marker proves
; the product and its recorded destination before the caller deletes anything.
Function un.CheckInstallIdentity
  Push $R0
  Push $R1
  ClearErrors
  ReadINIStr $R0 "$INSTDIR\zhiyue-install.ini" "Identity" "AppId"
  IfErrors identity_refused
  StrCmpS $R0 "Actionqaq.Zhiyue" 0 identity_refused
  ReadINIStr $R1 "$INSTDIR\zhiyue-install.ini" "Identity" "InstallLocation"
  IfErrors identity_refused
  StrCmp $R1 $INSTDIR identity_verified
identity_refused:
  Pop $R1
  Pop $R0
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "无法确认此位置属于知页，已停止卸载，不会删除任何文件。请从原安装目录运行卸载程序。"
  SetErrorLevel 1
  Abort
identity_verified:
  Pop $R1
  Pop $R0
FunctionEnd

!endif
