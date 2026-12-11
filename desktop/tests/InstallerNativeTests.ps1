param(
    [Parameter(Mandatory = $true)]
    [string]$MakeNsis,
    [string]$LegacyExecutable
)

$ErrorActionPreference = 'Stop'
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$outputRoot = [IO.Path]::GetFullPath((Join-Path $repository 'output'))
$testRoot = Join-Path $outputRoot ('installer-native-' + [Guid]::NewGuid().ToString('N'))
$testRoot = [IO.Path]::GetFullPath($testRoot)
if (-not $testRoot.StartsWith($outputRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Native installer fixtures must remain inside the repository output directory.'
}
New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
$script:checks = 0
function Assert($condition, $message) {
    if (-not $condition) { throw $message }
    $script:checks++
}

$compiler = (Resolve-Path -LiteralPath $MakeNsis).Path
$project = [xml](Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot '..\StudyReview.Desktop.csproj'))
$version = $project.Project.PropertyGroup.Version
$harness = Join-Path $testRoot 'installer-checks.exe'
function New-Harness([string]$fixtureVersion, [string]$path) {
    & $compiler /V2 "/DVERSION=$version" "/DFIXTURE_VERSION=$fixtureVersion" "/DTEST_ROOT=$testRoot" "/DTEST_OUTPUT=$path" (Join-Path $PSScriptRoot 'installer-checks.nsi')
    if ($LASTEXITCODE -ne 0) { throw "NSIS harness compilation failed: $LASTEXITCODE" }
}
New-Harness $version $harness
Assert (Test-Path -LiteralPath $harness -PathType Leaf) 'The native NSIS harness must be compiled.'

function Run-Case($name, $expectedCode, $shouldPass) {
    $process = Start-Process -FilePath $harness -ArgumentList @('/S', "/CASE=$name") -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(15000)) {
        $process.Kill()
        throw "Native directory check timed out: $name"
    }
    $process.Refresh()
    Assert ($process.ExitCode -eq $expectedCode) "$name expected exit $expectedCode, received $($process.ExitCode)."
    $marker = Test-Path -LiteralPath (Join-Path $testRoot "$name\check-passed.txt")
    Assert ($marker -eq $shouldPass) "$name returned an unexpected directory-check outcome."
}

foreach ($name in @('empty', 'existing', 'unknown-file', 'unknown-directory', 'unknown-version', 'approved', 'locked', 'downgrade', 'approved-changed')) {
    New-Item -ItemType Directory -Path (Join-Path $testRoot $name) | Out-Null
}
foreach ($name in @('existing', 'approved', 'locked')) {
    Copy-Item -LiteralPath $harness -Destination (Join-Path $testRoot "$name\StudyReview.exe")
    [IO.File]::WriteAllText((Join-Path $testRoot "$name\workspace.json"), '{"test":"preserve fixture"}')
}
[IO.File]::WriteAllText((Join-Path $testRoot 'unknown-version\StudyReview.exe'), 'Unrecognized executable fixture.')
New-Harness '100.0.0' (Join-Path $testRoot 'downgrade\StudyReview.exe')
New-Harness '0.0.1' (Join-Path $testRoot 'approved-changed\StudyReview.exe')
if ($LegacyExecutable) {
    $legacyDirectory = Join-Path $testRoot 'approved-legacy'
    New-Item -ItemType Directory -Path $legacyDirectory | Out-Null
    Copy-Item -LiteralPath $LegacyExecutable -Destination (Join-Path $legacyDirectory 'StudyReview.exe')
}
[IO.File]::WriteAllText((Join-Path $testRoot 'unknown-file\unrelated.txt'), 'Do not merge an installation into this directory.')
New-Item -ItemType Directory -Path (Join-Path $testRoot 'unknown-directory\unrelated') | Out-Null
$before = @{}
Get-ChildItem -LiteralPath $testRoot -Recurse -File | Where-Object { $_.FullName -ne $harness } | ForEach-Object {
    $before[$_.FullName] = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
}

Run-Case 'empty' 0 $true
Run-Case 'absent' 0 $true
Run-Case 'existing' 1602 $false
Run-Case 'unknown-file' 1 $false
Run-Case 'unknown-directory' 1 $false
Run-Case 'unknown-version' 1 $false
Run-Case 'downgrade' 1 $false
Run-Case 'relocate-downgrade' 1 $false
Run-Case 'approved-changed' 1602 $false
if ($LegacyExecutable) { Run-Case 'approved-legacy' 0 $true }
Run-Case 'approved' 0 $true
Run-Case 'write-error' 1 $false
Run-Case 'write-success' 0 $true
$lockedFile = Join-Path $testRoot 'locked\StudyReview.exe'
$lock = [IO.File]::Open($lockedFile, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
try {
    Run-Case 'locked' 1 $false
} finally {
    $lock.Dispose()
}
foreach ($path in $before.Keys) {
    Assert (Test-Path -LiteralPath $path -PathType Leaf) "Existing fixture was removed: $path"
    Assert ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -eq $before[$path]) "Existing fixture was changed: $path"
}
Write-Host "Native installer directory checks passed: $script:checks"
Write-Host "Isolated artifacts: $testRoot"
