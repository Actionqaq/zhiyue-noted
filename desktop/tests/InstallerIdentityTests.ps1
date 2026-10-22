param(
    [Parameter(Mandatory = $true)][string]$MakeNsis,
    [switch]$Baseline
)

$ErrorActionPreference = 'Stop'
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$outputRoot = [IO.Path]::GetFullPath((Join-Path $repository 'output'))
$testRoot = [IO.Path]::GetFullPath((Join-Path $outputRoot ('installer-identity-' + [Guid]::NewGuid().ToString('N'))))
if (-not $testRoot.StartsWith($outputRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Fixtures must remain in repository output.' }
New-Item -ItemType Directory -Path $testRoot | Out-Null
$include = Join-Path $PSScriptRoot '..\installer\install-identity.nsh'
if ($Baseline) {
    # Earlier uninstallers accepted any directory without proving its identity.
    $include = Join-Path $testRoot 'baseline.nsh'
    [IO.File]::WriteAllText($include, @'
Function WriteInstallIdentity
  WriteINIStr "$INSTDIR\zhiyue-install.ini" "Identity" "AppId" "Actionqaq.Zhiyue"
  WriteINIStr "$INSTDIR\zhiyue-install.ini" "Identity" "InstallLocation" "$INSTDIR"
FunctionEnd
Function un.CheckInstallIdentity
FunctionEnd
'@)
}
$source = @'
Unicode true
!include FileFunc.nsh
!include "${IDENTITY_CHECKS}"
Name "Isolated installation identity checks"
OutFile "${TEST_ROOT}\checks.exe"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
AutoCloseWindow true
Var Mode
Section
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\unchecks.exe"
  ${GetParameters} $0
  ${GetOptions} $0 "/MODE=" $Mode
  ClearErrors
  StrCmp $Mode "prior-error" 0 +2
    SetErrors
  Call WriteInstallIdentity
  IfErrors failed
  SetErrorLevel 0
  Return
failed:
  SetErrorLevel 1
  Abort
SectionEnd
Section "Uninstall"
  Call un.CheckInstallIdentity
  Delete "$INSTDIR\payload.txt"
  SetErrorLevel 0
SectionEnd
'@
$sourcePath = Join-Path $testRoot 'checks.nsi'
[IO.File]::WriteAllText($sourcePath, $source, [Text.UTF8Encoding]::new($true))
& $MakeNsis /V2 "/DIDENTITY_CHECKS=$include" "/DTEST_ROOT=$testRoot" $sourcePath
if ($LASTEXITCODE -ne 0) { throw 'NSIS identity harness compilation failed.' }
$script:checks = 0
function Assert($condition, $message) {
    if (-not $condition) { throw $message }
    $script:checks++
}
function Run-Native([string]$path, [string]$arguments, [int]$expected) {
    $process = Start-Process -FilePath $path -ArgumentList $arguments -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(15000)) { $process.Kill(); throw "Native identity check timed out: $arguments" }
    $process.Refresh()
    Assert ($process.ExitCode -eq $expected) "Expected exit $expected, received $($process.ExitCode): $arguments"
    $process.Dispose()
}
function New-Installation([string]$name) {
    $directory = Join-Path $testRoot $name
    Run-Native (Join-Path $testRoot 'checks.exe') ("/S /D=$directory") 0
    Assert (Test-Path -LiteralPath (Join-Path $directory 'unchecks.exe') -PathType Leaf) 'The real NSIS uninstaller must be generated.'
    [IO.File]::WriteAllText((Join-Path $directory 'payload.txt'), 'Known payload fixture.')
    [IO.File]::WriteAllText((Join-Path $directory 'workspace.json'), '{"preserve":"user fixture"}')
    [IO.File]::WriteAllText((Join-Path $directory 'unrelated.txt'), 'Preserve unrelated content.')
    return $directory
}
function Get-Snapshot([string]$directory) {
    $snapshot = @{}
    Get-ChildItem -LiteralPath $directory -Recurse -File | ForEach-Object {
        $snapshot[$_.FullName] = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    }
    return $snapshot
}
function Assert-Unchanged($snapshot) {
    foreach ($path in $snapshot.Keys) {
        Assert (Test-Path -LiteralPath $path -PathType Leaf) "Identity refusal removed a fixture: $path"
        Assert ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -eq $snapshot[$path]) "Identity refusal modified a fixture: $path"
    }
}
function Refuse-Uninstall([string]$directory) {
    $snapshot = Get-Snapshot $directory
    Run-Native (Join-Path $directory 'unchecks.exe') ('/S _?=' + $directory) 1
    Assert-Unchanged $snapshot
}

$valid = New-Installation 'valid'
Run-Native (Join-Path $valid 'unchecks.exe') ('/S _?=' + $valid) 0
Assert (-not (Test-Path -LiteralPath (Join-Path $valid 'payload.txt'))) 'A valid identity must allow the known payload removal.'
Assert ([IO.File]::ReadAllText((Join-Path $valid 'workspace.json')) -eq '{"preserve":"user fixture"}') 'A valid uninstall must preserve user-data fixtures.'

$missing = New-Installation 'missing'
Remove-Item -LiteralPath (Join-Path $missing 'zhiyue-install.ini')
Refuse-Uninstall $missing

$wrong = New-Installation 'wrong-app'
[IO.File]::WriteAllText((Join-Path $wrong 'zhiyue-install.ini'), "[Identity]`r`nAppId=Other.Application`r`nInstallLocation=$wrong`r`n", [Text.Encoding]::Unicode)
Refuse-Uninstall $wrong

$original = New-Installation 'original'
$copied = Join-Path $testRoot 'copied-to-another-path'
Copy-Item -LiteralPath $original -Destination $copied -Recurse
Refuse-Uninstall $copied
Assert (Test-Path -LiteralPath (Join-Path $original 'payload.txt')) 'Refusing a copied uninstaller must also preserve the original installation.'

$blocked = New-Installation 'unreadable'
$blockedMarker = Join-Path $blocked 'zhiyue-install.ini'
$snapshot = Get-Snapshot $blocked
$lock = [IO.File]::Open($blockedMarker, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
try { Run-Native (Join-Path $blocked 'unchecks.exe') ('/S _?=' + $blocked) 1 }
finally { $lock.Dispose() }
Assert-Unchanged $snapshot

$directoryMarker = New-Installation 'marker-directory'
Remove-Item -LiteralPath (Join-Path $directoryMarker 'zhiyue-install.ini')
New-Item -ItemType Directory -Path (Join-Path $directoryMarker 'zhiyue-install.ini') | Out-Null
Refuse-Uninstall $directoryMarker

$unicode = New-Installation 'Unicode-中文-Ω-🐱'
$markerBytes = [IO.File]::ReadAllBytes((Join-Path $unicode 'zhiyue-install.ini'))
Assert ($markerBytes[0] -eq 0xff -and $markerBytes[1] -eq 0xfe) 'The identity marker must use UTF-16LE for Unicode path round-tripping.'
Run-Native (Join-Path $unicode 'unchecks.exe') ('/S _?=' + $unicode) 0
Assert (-not (Test-Path -LiteralPath (Join-Path $unicode 'payload.txt'))) 'A legitimate Unicode path must pass identity verification.'

$priorError = Join-Path $testRoot 'prior-error'
Run-Native (Join-Path $testRoot 'checks.exe') ("/S /MODE=prior-error /D=$priorError") 1
$writeFailure = Join-Path $testRoot 'write-failure'
New-Item -ItemType Directory -Path $writeFailure | Out-Null
New-Item -ItemType Directory -Path (Join-Path $writeFailure 'zhiyue-install.ini') | Out-Null
Run-Native (Join-Path $testRoot 'checks.exe') ("/S /D=$writeFailure") 1

Write-Host "Native installer identity checks passed: $script:checks"
Write-Host "Isolated artifacts: $testRoot"
