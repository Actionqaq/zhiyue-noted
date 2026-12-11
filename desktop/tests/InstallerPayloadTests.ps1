param(
    [Parameter(Mandatory = $true)][string]$MakeNsis,
    [Parameter(Mandatory = $true)][string]$ReleaseDirectory
)

$ErrorActionPreference = 'Stop'
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$releaseRoot = (Resolve-Path -LiteralPath $ReleaseDirectory).Path
$releaseName = Split-Path $releaseRoot -Leaf
if ($releaseName -notmatch '^Zhiyue-Portable-Windows-x64-v(\d+\.\d+\.\d+)$') {
    throw 'Use a versioned portable release directory.'
}
$version = $Matches[1]
$generated = Join-Path $repository ('output\installer-' + (Split-Path (Split-Path $releaseRoot -Parent) -Leaf) + '-v' + $version)
$payloadInclude = Join-Path $generated 'payload.nsh'
$removeInclude = Join-Path $generated 'remove.nsh'
$validateInstall = Join-Path $generated 'validate-install.nsh'
$validateRemove = Join-Path $generated 'validate-remove.nsh'
foreach ($path in @($payloadInclude, $removeInclude, $validateInstall, $validateRemove)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw 'Run desktop/build-installer.ps1 for this release before testing its generated payload lists.'
    }
}
$prerequisites = Join-Path $PSScriptRoot '..\installer\prerequisites.ps1'
. $prerequisites
$missing = @(Get-ZhiyueDependencyPlan (Get-ZhiyuePrerequisiteState))
if ($missing.Count -ne 0) {
    throw 'The isolation test requires already-installed runtimes; it never installs missing dependencies.'
}
$outputRoot = [IO.Path]::GetFullPath((Join-Path $repository 'output'))
$testRoot = [IO.Path]::GetFullPath((Join-Path $outputRoot ('installer-payload-' + [Guid]::NewGuid().ToString('N'))))
if (-not $testRoot.StartsWith($outputRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Installer payload fixtures must remain inside the repository output directory.'
}
New-Item -ItemType Directory -Path $testRoot | Out-Null
$temporary = Join-Path $testRoot 'temporary'
New-Item -ItemType Directory -Path $temporary | Out-Null
$installRoot = Join-Path $testRoot 'program'
$harnessSource = Join-Path $testRoot 'installer-payload.nsi'
$harness = Join-Path $testRoot 'installer-payload.exe'
$source = @'
Unicode true
!include "${DIRECTORY_CHECKS}"
!include "${FILE_CHECKS}"
!include "${IDENTITY_CHECKS}"
Name "Zhiyue isolated payload verification"
OutFile "${TEST_OUTPUT}"
RequestExecutionLevel user
InstallDir "${TEST_INSTALL}"
SilentInstall silent
SilentUnInstall silent
AutoCloseWindow true
Section
  Call CheckInstallDirectory
  !include "${VALIDATE_INSTALL_INCLUDE}"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "${PREREQUISITES}"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\prerequisites.ps1" -Silent'
  Pop $0
  StrCmp $0 "0" ready
  SetErrorLevel 1
  Abort
ready:
  Call CheckInstallDirectory
  !include "${VALIDATE_INSTALL_INCLUDE}"
  ClearErrors
  SetOutPath "$INSTDIR"
  !include "${PAYLOAD_INCLUDE}"
  Call WriteInstallIdentity
  WriteUninstaller "$INSTDIR\testUninstaller.exe"
  Call CheckInstallWrites
  SetErrorLevel 0
SectionEnd
Function un.onInit
  Push "$INSTDIR\zhiyue-install.ini"
  Call un.CheckPayloadPath
  Call un.CheckInstallIdentity
  !include "${VALIDATE_REMOVE_INCLUDE}"
FunctionEnd
Section "Uninstall"
  !include "${REMOVE_INCLUDE}"
  Delete "$INSTDIR\zhiyue-install.ini"
  Push "$INSTDIR\zhiyue-install.ini"
  Call un.CheckFileRemoved
  Delete "$INSTDIR\testUninstaller.exe"
  RMDir "$INSTDIR"
  SetErrorLevel 0
SectionEnd
'@
[IO.File]::WriteAllText($harnessSource, $source, [Text.UTF8Encoding]::new($true))
$script:checks = 0
function Assert($condition, $message) {
    if (-not $condition) { throw $message }
    $script:checks++
}
function Run-Native($path, $arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $path
    $start.Arguments = $arguments
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.EnvironmentVariables['TEMP'] = $temporary
    $start.EnvironmentVariables['TMP'] = $temporary
    $process = [Diagnostics.Process]::Start($start)
    if (-not $process.WaitForExit(60000)) {
        $process.Kill()
        throw 'Isolated native installation/uninstallation timed out.'
    }
    $code = $process.ExitCode
    $process.Dispose()
    return $code
}

$compiler = (Resolve-Path -LiteralPath $MakeNsis).Path
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
    $env:TEMP = $temporary
    $env:TMP = $temporary
    & $compiler /V2 "/DVERSION=$version" "/DDIRECTORY_CHECKS=$(Join-Path $PSScriptRoot '..\installer\install-checks.nsh')" "/DFILE_CHECKS=$(Join-Path $PSScriptRoot '..\installer\file-checks.nsh')" "/DIDENTITY_CHECKS=$(Join-Path $PSScriptRoot '..\installer\install-identity.nsh')" "/DPREREQUISITES=$prerequisites" "/DPAYLOAD_INCLUDE=$payloadInclude" "/DREMOVE_INCLUDE=$removeInclude" "/DVALIDATE_INSTALL_INCLUDE=$validateInstall" "/DVALIDATE_REMOVE_INCLUDE=$validateRemove" "/DTEST_INSTALL=$installRoot" "/DTEST_OUTPUT=$harness" $harnessSource
    if ($LASTEXITCODE -ne 0) { throw "NSIS payload harness compilation failed: $LASTEXITCODE" }
} finally {
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
}
Assert ((Run-Native $harness '/S') -eq 0) 'The isolated native installer must succeed with preinstalled dependencies.'
$payload = @(Get-ChildItem -LiteralPath $releaseRoot -File -Recurse)
foreach ($file in $payload) {
    $relative = $file.FullName.Substring($releaseRoot.Length + 1)
    $installed = Join-Path $installRoot $relative
    Assert (Test-Path -LiteralPath $installed -PathType Leaf) "Payload file was not installed: $relative"
    Assert ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash) "Installed payload differs: $relative"
}
$uninstaller = Join-Path $installRoot 'testUninstaller.exe'
Assert (Test-Path -LiteralPath $uninstaller -PathType Leaf) 'A real NSIS test uninstaller must be generated.'
$keep = @{
    'workspace.json' = '{"test":"retain user workspace"}'
    'assets\keep-file.png' = 'Isolated attachment fixture'
    'www\unknown-file.txt' = 'Retain files outside the generated payload manifest'
}
foreach ($relative in $keep.Keys) {
    $path = Join-Path $installRoot $relative
    New-Item -ItemType Directory -Path (Split-Path $path -Parent) -Force | Out-Null
    [IO.File]::WriteAllText($path, $keep[$relative])
}
# _?= prevents NSIS from copying its uninstaller into the real system TEMP.
Assert ((Run-Native $uninstaller ('/S _?=' + $installRoot)) -eq 0) 'The isolated native uninstaller must finish successfully.'
foreach ($file in $payload) {
    $relative = $file.FullName.Substring($releaseRoot.Length + 1)
    Assert (-not (Test-Path -LiteralPath (Join-Path $installRoot $relative))) "Payload file survived uninstall: $relative"
}
foreach ($relative in $keep.Keys) {
    $path = Join-Path $installRoot $relative
    Assert (Test-Path -LiteralPath $path -PathType Leaf) "User fixture was removed by uninstall: $relative"
    Assert ([IO.File]::ReadAllText($path) -eq $keep[$relative]) "User fixture was changed by uninstall: $relative"
}
# With _?= the executing EXE cannot delete itself; remove only this owned harness file after it exits.
if (Test-Path -LiteralPath $uninstaller) { Remove-Item -LiteralPath $uninstaller }
Write-Host "Native installer payload checks passed: $script:checks ($($payload.Count) files)"
Write-Host "Isolated artifacts: $testRoot"
