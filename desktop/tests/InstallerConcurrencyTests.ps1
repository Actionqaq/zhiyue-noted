param([Parameter(Mandatory = $true)][string]$MakeNsis)

$ErrorActionPreference = 'Stop'
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$outputRoot = [IO.Path]::GetFullPath((Join-Path $repository 'output'))
$testRoot = [IO.Path]::GetFullPath((Join-Path $outputRoot ('installer-concurrency-' + [Guid]::NewGuid().ToString('N'))))
if (-not $testRoot.StartsWith($outputRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Concurrency fixtures must remain inside the repository output directory.'
}
New-Item -ItemType Directory -Path $testRoot | Out-Null
$temporary = Join-Path $testRoot 'temporary'
New-Item -ItemType Directory -Path $temporary | Out-Null
$lockInclude = Join-Path $PSScriptRoot '..\installer\setup-lock.nsh'
$sourcePath = Join-Path $testRoot 'concurrency.nsi'
$harness = Join-Path $testRoot 'concurrency.exe'
$mutexName = 'Local\Zhiyue-Setup-Test-' + [Guid]::NewGuid().ToString('N')
$source = @'
Unicode true
!include FileFunc.nsh
!define ZHIYUE_SETUP_MUTEX "${TEST_MUTEX}"
!if /FileExists "${LOCK_INCLUDE}"
  !include "${LOCK_INCLUDE}"
!else
  ; Baseline without the production lock: a competing process incorrectly succeeds.
  Function AcquireSetupLock
  FunctionEnd
  Function un.AcquireSetupLock
  FunctionEnd
!endif
Name "Zhiyue isolated setup concurrency verification"
OutFile "${TEST_OUTPUT}"
RequestExecutionLevel user
InstallDir "${TEST_ROOT}\program"
SilentInstall silent
SilentUnInstall silent
AutoCloseWindow true
Var CaseName
Var Hold
Function .onInit
  Call AcquireSetupLock
  ${GetParameters} $0
  ${GetOptions} $0 "/CASE=" $CaseName
  ${GetOptions} $0 "/HOLD=" $Hold
FunctionEnd
Section
  CreateDirectory "$INSTDIR"
  StrCmp $CaseName "bootstrap" 0 marker
  WriteUninstaller "$INSTDIR\uninstall.exe"
marker:
  FileOpen $0 "${TEST_ROOT}\$CaseName-ready.txt" w
  FileWrite $0 "Acquired the setup lock."
  FileClose $0
  StrCmp $Hold "1" 0 complete
  StrCpy $1 0
hold_loop:
  IfFileExists "${TEST_ROOT}\$CaseName-release.txt" complete
  Sleep 50
  IntOp $1 $1 + 1
  IntCmp $1 400 complete hold_loop complete
complete:
  SetErrorLevel 0
SectionEnd
Function un.onInit
  Call un.AcquireSetupLock
  ${GetParameters} $0
  ${GetOptions} $0 "/CASE=" $CaseName
  ${GetOptions} $0 "/HOLD=" $Hold
FunctionEnd
Section "Uninstall"
  FileOpen $0 "${TEST_ROOT}\$CaseName-ready.txt" w
  FileWrite $0 "Acquired the setup lock in an uninstaller."
  FileClose $0
  StrCmp $Hold "1" 0 un_complete
  StrCpy $1 0
un_hold_loop:
  IfFileExists "${TEST_ROOT}\$CaseName-release.txt" un_complete
  Sleep 50
  IntOp $1 $1 + 1
  IntCmp $1 400 un_complete un_hold_loop un_complete
un_complete:
  SetErrorLevel 0
SectionEnd
'@
[IO.File]::WriteAllText($sourcePath, $source, [Text.UTF8Encoding]::new($true))
$compiler = (Resolve-Path -LiteralPath $MakeNsis).Path
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
    $env:TEMP = $temporary
    $env:TMP = $temporary
    & $compiler /V2 "/DTEST_ROOT=$testRoot" "/DTEST_OUTPUT=$harness" "/DLOCK_INCLUDE=$lockInclude" "/DTEST_MUTEX=$mutexName" $sourcePath
    if ($LASTEXITCODE -ne 0) { throw 'The native concurrency harness did not compile.' }
} finally {
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
}
$script:checks = 0
function Assert($condition, $message) {
    if (-not $condition) { throw $message }
    $script:checks++
}
function Start-Native($path, $arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $path
    $start.Arguments = $arguments
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.EnvironmentVariables['TEMP'] = $temporary
    $start.EnvironmentVariables['TMP'] = $temporary
    return [Diagnostics.Process]::Start($start)
}
function Wait-Native($process) {
    if (-not $process.WaitForExit(15000)) {
        $process.Kill()
        throw 'The isolated concurrency process timed out.'
    }
    $code = $process.ExitCode
    $process.Dispose()
    return $code
}
function Wait-Ready($name, $process) {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    $marker = Join-Path $testRoot ($name + '-ready.txt')
    while (-not (Test-Path -LiteralPath $marker)) {
        if ($process.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw "Process did not acquire its lock: $name" }
        Start-Sleep -Milliseconds 50
    }
}
Assert ((Wait-Native (Start-Native $harness '/S /CASE=bootstrap')) -eq 0) 'The uninstaller bootstrap must finish.'
$uninstaller = Join-Path $testRoot 'program\uninstall.exe'
Assert (Test-Path -LiteralPath $uninstaller -PathType Leaf) 'A native uninstaller must be generated.'
$first = Start-Native $harness '/S /CASE=first /HOLD=1'
try {
    Wait-Ready 'first' $first
    Assert (-not $first.HasExited) 'The first setup must hold the lock while running.'
    Assert ((Wait-Native (Start-Native $harness '/S /CASE=second')) -ne 0) 'A second concurrent setup must be refused.'
    Assert (-not (Test-Path -LiteralPath (Join-Path $testRoot 'second-ready.txt'))) 'A refused setup must not reach its mutation section.'
    Assert ((Wait-Native (Start-Native $uninstaller ('/S /CASE=concurrent-uninstall _?=' + (Join-Path $testRoot 'program')))) -ne 0) 'An uninstaller must share the installer lock.'
    Assert (-not (Test-Path -LiteralPath (Join-Path $testRoot 'concurrent-uninstall-ready.txt'))) 'A refused uninstaller must not reach its mutation section.'
} finally {
    [IO.File]::WriteAllText((Join-Path $testRoot 'first-release.txt'), 'Release only this test process.')
    $firstCode = Wait-Native $first
}
Assert ($firstCode -eq 0) 'The original setup must complete normally.'
Assert ((Wait-Native (Start-Native $harness '/S /CASE=after-exit')) -eq 0) 'A new setup must succeed after the owner exits.'
Assert (Test-Path -LiteralPath (Join-Path $testRoot 'after-exit-ready.txt')) 'The lock must not survive its process.'
Assert ((Wait-Native (Start-Native $uninstaller ('/S /CASE=after-exit-uninstall _?=' + (Join-Path $testRoot 'program')))) -eq 0) 'An uninstaller must succeed after the owner exits.'
Assert (Test-Path -LiteralPath (Join-Path $testRoot 'after-exit-uninstall-ready.txt')) 'The uninstaller must reach its section after acquiring the released lock.'
$uninstallOwner = Start-Native $uninstaller ('/S /CASE=uninstall-owner /HOLD=1 _?=' + (Join-Path $testRoot 'program'))
try {
    Wait-Ready 'uninstall-owner' $uninstallOwner
    Assert (-not $uninstallOwner.HasExited) 'An uninstaller must retain its lock until it exits.'
    Assert ((Wait-Native (Start-Native $harness '/S /CASE=during-uninstall')) -ne 0) 'A running uninstaller must also refuse a new setup.'
    Assert (-not (Test-Path -LiteralPath (Join-Path $testRoot 'during-uninstall-ready.txt'))) 'Setup must not reach its mutation section during uninstall.'
} finally {
    [IO.File]::WriteAllText((Join-Path $testRoot 'uninstall-owner-release.txt'), 'Release only this test process.')
    $uninstallOwnerCode = Wait-Native $uninstallOwner
}
Assert ($uninstallOwnerCode -eq 0) 'The original uninstaller must complete normally.'
# A different named-object type makes CreateMutex fail; failure must never allow writes.
$event = [Threading.EventWaitHandle]::new($false, [Threading.EventResetMode]::AutoReset, $mutexName)
try {
    Assert ((Wait-Native (Start-Native $harness '/S /CASE=failed-lock')) -ne 0) 'Failure to create a mutex must refuse setup.'
    Assert (-not (Test-Path -LiteralPath (Join-Path $testRoot 'failed-lock-ready.txt'))) 'A failed mutex must not permit mutation.'
} finally {
    $event.Dispose()
}
Write-Host "Native installer concurrency checks passed: $script:checks"
Write-Host "Isolated artifacts: $testRoot"
