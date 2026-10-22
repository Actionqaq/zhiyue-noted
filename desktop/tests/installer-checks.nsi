Unicode true
!include FileFunc.nsh
!include "..\installer\install-checks.nsh"

!ifndef TEST_ROOT
  !error "Pass /DTEST_ROOT and /DTEST_OUTPUT from InstallerNativeTests.ps1"
!endif

Name "Zhiyue isolated installation checks"
OutFile "${TEST_OUTPUT}"
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
Var TestCase

Function .onInit
  ${GetParameters} $0
  ${GetOptions} $0 "/CASE=" $1
  StrCpy $TestCase $1
  StrCmp $1 "empty" allowed
  StrCmp $1 "absent" allowed
  StrCmp $1 "existing" allowed
  StrCmp $1 "unknown-file" allowed
  StrCmp $1 "unknown-directory" allowed
  StrCmp $1 "approved" approved
  StrCmp $1 "locked" approved
  StrCmp $1 "write-error" allowed
  StrCmp $1 "write-success" allowed
  SetErrorLevel 2
  Quit
approved:
  StrCpy $ApprovedDir "${TEST_ROOT}\$1"
allowed:
  StrCpy $INSTDIR "${TEST_ROOT}\$1"
FunctionEnd

Section
  Call CheckInstallDirectory
  StrCmp $TestCase "write-error" write_error
  StrCmp $TestCase "write-success" write_success checked
write_error:
  SetErrors
  Call CheckInstallWrites
  Goto checked
write_success:
  ClearErrors
  Call CheckInstallWrites
checked:
  CreateDirectory "$INSTDIR"
  FileOpen $0 "$INSTDIR\check-passed.txt" w
  FileWrite $0 "Directory check completed without aborting."
  FileClose $0
  SetErrorLevel 0
SectionEnd
