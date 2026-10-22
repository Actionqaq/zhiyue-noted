param(
    [Parameter(Mandatory = $true)][string]$MakeNsis,
    [switch]$Baseline
)

$ErrorActionPreference = 'Stop'
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$outputRoot = [IO.Path]::GetFullPath((Join-Path $repository 'output'))
$testRoot = [IO.Path]::GetFullPath((Join-Path $outputRoot ('installer-file-safety-' + [Guid]::NewGuid().ToString('N'))))
if (-not $testRoot.StartsWith($outputRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Fixtures must remain in repository output.' }
New-Item -ItemType Directory -Path $testRoot | Out-Null
$include = Join-Path $PSScriptRoot '..\installer\file-checks.nsh'
if ($Baseline) {
    # The previous installer performed no payload-path or successful-delete check.
    $include = Join-Path $testRoot 'baseline.nsh'
    [IO.File]::WriteAllText($include, @'
Function CheckPayloadPath
  Pop $0
FunctionEnd
Function un.CheckPayloadPath
  Pop $0
FunctionEnd
Function un.CheckFileRemoved
  Pop $0
FunctionEnd
'@)
}
$source = @'
Unicode true
!include "${FILE_CHECKS}"
Name "Isolated payload path checks"
OutFile "${TEST_ROOT}\checks.exe"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
AutoCloseWindow true
Var Target
Section
  WriteUninstaller "${TEST_ROOT}\unchecks.exe"
  FileOpen $0 "${TEST_ROOT}\target.txt" r
  FileRead $0 $Target
  FileClose $0
  Push $Target
  Call CheckPayloadPath
  SetErrorLevel 0
SectionEnd
Section "Uninstall"
  FileOpen $0 "${TEST_ROOT}\target.txt" r
  FileRead $0 $Target
  FileClose $0
  FileOpen $0 "${TEST_ROOT}\mode.txt" r
  FileRead $0 $1
  FileClose $0
  Push $Target
  StrCmp $1 "removed" removed
  Call un.CheckPayloadPath
  Goto done
removed:
  Call un.CheckFileRemoved
done:
  SetErrorLevel 0
SectionEnd
'@
$sourcePath = Join-Path $testRoot 'checks.nsi'
[IO.File]::WriteAllText($sourcePath, $source, [Text.UTF8Encoding]::new($true))
& $MakeNsis /V2 "/DFILE_CHECKS=$include" "/DTEST_ROOT=$testRoot" $sourcePath
if ($LASTEXITCODE -ne 0) { throw 'NSIS file-safety harness compilation failed.' }
$script:checks = 0
function Assert($condition, $message) {
    if (-not $condition) { throw $message }
    $script:checks++
}
function Run-Check([string]$target, [string]$mode, [int]$expected) {
    [IO.File]::WriteAllText((Join-Path $testRoot 'target.txt'), $target, [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText((Join-Path $testRoot 'mode.txt'), $mode, [Text.UTF8Encoding]::new($false))
    $path = Join-Path $testRoot 'checks.exe'
    $arguments = '/S'
    if ($mode -ne 'install') {
        $path = Join-Path $testRoot 'unchecks.exe'
        $arguments = '/S _?=' + $testRoot
    }
    $process = Start-Process -FilePath $path -ArgumentList $arguments -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(15000)) { $process.Kill(); throw "Native check timed out: $mode $target" }
    $process.Refresh()
    Assert ($process.ExitCode -eq $expected) "$mode expected exit $expected, received $($process.ExitCode): $target"
    $process.Dispose()
}

$program = Join-Path $testRoot 'program'
$unrelated = Join-Path $testRoot 'unrelated'
New-Item -ItemType Directory -Path $program,$unrelated | Out-Null
$available = Join-Path $program 'available.bin'
[IO.File]::WriteAllText($available, 'Preserve this fixture.')
$unrelatedFile = Join-Path $unrelated 'index.html'
[IO.File]::WriteAllText($unrelatedFile, 'Unrelated fixture content.')
Run-Check $available 'install' 0
Run-Check $available 'uninstall' 0
$hardlink = Join-Path $program 'hardlink.bin'
New-Item -ItemType HardLink -Path $hardlink -Target $unrelatedFile | Out-Null
Run-Check $hardlink 'install' 1
Run-Check $hardlink 'uninstall' 1

$rootLink = Join-Path $testRoot 'linked-program'
New-Item -ItemType Junction -Path $rootLink -Target $unrelated | Out-Null
$childLink = Join-Path $program 'www'
New-Item -ItemType Junction -Path $childLink -Target $unrelated | Out-Null
foreach ($path in @((Join-Path $rootLink 'index.html'), (Join-Path $childLink 'index.html'), (Join-Path $childLink 'new\missing.bin'))) {
    Run-Check $path 'install' 1
    Run-Check $path 'uninstall' 1
}

foreach ($mode in @('install','uninstall')) {
    Run-Check $program $mode 1
    Run-Check (Join-Path $program 'missing\file.bin') $mode 0
    Run-Check (Join-Path $available 'missing.bin') $mode 1
}
$locked = [IO.File]::Open($available, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
try {
    Run-Check $available 'install' 1
    Run-Check $available 'uninstall' 1
} finally { $locked.Dispose() }
[IO.File]::SetAttributes($available, [IO.FileAttributes]::ReadOnly)
try {
    Run-Check $available 'install' 1
    Run-Check $available 'uninstall' 1
    Assert (([IO.File]::GetAttributes($available) -band [IO.FileAttributes]::ReadOnly) -ne 0) 'Read-only attributes must be preserved.'
} finally { [IO.File]::SetAttributes($available, [IO.FileAttributes]::Normal) }

Run-Check $available 'removed' 1
Run-Check (Join-Path $program 'missing.bin') 'removed' 0
$unknown = Join-Path $program 'unknown-user-file.txt'
[IO.File]::WriteAllText($unknown, 'Keep unknown user content.')
Run-Check (Join-Path $program 'missing-payload.bin') 'removed' 0
Assert ([IO.File]::ReadAllText($unknown) -eq 'Keep unknown user content.') 'An unrelated nonempty directory and its content must be preserved.'
Assert ([IO.File]::ReadAllText($available) -eq 'Preserve this fixture.') 'Path checks must not write to payload files.'
Assert ([IO.File]::ReadAllText($unrelatedFile) -eq 'Unrelated fixture content.') 'Junction targets must not be modified.'
Write-Host "Native installer file-safety checks passed: $script:checks"
Write-Host "Isolated artifacts: $testRoot"
