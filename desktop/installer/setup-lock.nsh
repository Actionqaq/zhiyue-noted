!ifndef ZHIYUE_SETUP_LOCK_INCLUDED
!define ZHIYUE_SETUP_LOCK_INCLUDED

!ifndef ZHIYUE_SETUP_MUTEX
  !define ZHIYUE_SETUP_MUTEX "Local\Zhiyue-Setup"
!endif

Var SetupLockHandle

!macro DefineSetupLock Prefix
Function ${Prefix}AcquireSetupLock
  Push $0
  Push $1
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "${ZHIYUE_SETUP_MUTEX}") p.r0 ?e'
  Pop $1
  StrCmp $0 0 refused
  StrCmp $1 183 already_running
  ; The process retains this handle until exit, including dependency installation.
  StrCpy $SetupLockHandle $0
  Pop $1
  Pop $0
  Return
already_running:
  System::Call 'kernel32::CloseHandle(p r0)'
refused:
  IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "另一个知页安装或卸载程序正在运行，或无法取得安装锁。请等待它结束后再试。"
  Pop $1
  Pop $0
  SetErrorLevel 1
  Quit
FunctionEnd
!macroend

!insertmacro DefineSetupLock ""
!insertmacro DefineSetupLock "un."

!endif
