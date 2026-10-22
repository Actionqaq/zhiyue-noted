$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\installer\prerequisites.ps1')
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\output'))
$fixture = Join-Path $root ('installer-signature-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$checks = 0
$trusted = Join-Path $env:SystemRoot 'System32\cmd.exe'
Assert-ZhiyueDependencySignature $trusted
$checks++
$probe = [PSCustomObject]@{ Arguments = '/d /c exit 42'; Elevate = $false }
if ((Start-ZhiyueDependency $probe $trusted) -ne 42) { throw 'Verified process launch returned an unexpected exit code.' }
$checks++
$unsigned = Join-Path $fixture 'unsigned.exe'
[IO.File]::WriteAllText($unsigned, 'This is an inert test fixture, not a program.')
$corrupt = Join-Path $fixture 'tampered.exe'
$bytes = [IO.File]::ReadAllBytes($trusted)
$bytes[512] = $bytes[512] -bxor 1
[IO.File]::WriteAllBytes($corrupt, $bytes)
foreach ($path in @($unsigned, $corrupt, (Join-Path $fixture 'missing.exe'))) {
    $rejected = $false
    try { Assert-ZhiyueDependencySignature $path } catch { $rejected = $true }
    if (-not $rejected) { throw ('Untrusted dependency was accepted: ' + $path) }
    $checks++
}
Write-Host "Installer signature checks passed: $checks"
