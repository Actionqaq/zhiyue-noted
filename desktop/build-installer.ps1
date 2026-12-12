param(
    [Parameter(Mandatory = $true)][string]$ReleaseDirectory,
    [string]$MakeNsis
)
$ErrorActionPreference = 'Stop'
$releaseRoot = (Resolve-Path -LiteralPath $ReleaseDirectory).Path
$desktopRoot = $PSScriptRoot
$repoRoot = Split-Path $desktopRoot -Parent
if (-not $MakeNsis) {
    $command = Get-Command makensis.exe -ErrorAction SilentlyContinue
    if ($command) { $MakeNsis = $command.Source }
    else {
        $cached = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'output\setup-tools') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            $candidate = Join-Path $_.FullName 'makensis.exe'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { Get-Item -LiteralPath $candidate }
        })
        if ($cached.Count -eq 1) { $MakeNsis = $cached[0].FullName }
    }
}
if (-not $MakeNsis -or -not (Test-Path -LiteralPath $MakeNsis -PathType Leaf)) {
    throw 'NSIS compiler not found. Pass -MakeNsis with the path to portable NSIS 3 makensis.exe (https://nsis.sourceforge.io/Download).'
}
if ((Split-Path $releaseRoot -Leaf) -notmatch '^Zhiyue-Portable-Windows-x64-v(\d+\.\d+\.\d+)$') {
    throw 'Use the versioned portable directory produced by desktop/build.ps1.'
}
$version = $Matches[1]
$metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $releaseRoot 'StudyReview.exe'))
if ($metadata.ProductName -ne '知页' -or $metadata.ProductVersion -ne $version -or $metadata.FileVersion -ne "$version.0") {
    throw 'The portable directory name and executable product/version must match.'
}
$rootFiles = @('StudyReview.exe', 'StudyReview.exe.config', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll', '使用说明.txt')
foreach ($name in $rootFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $releaseRoot $name) -PathType Leaf)) { throw ('Missing payload file: ' + $name) }
}
$files = @(Get-ChildItem -LiteralPath $releaseRoot -File -Recurse | Sort-Object FullName)
foreach ($entry in @(Get-ChildItem -LiteralPath $releaseRoot -Recurse -Force)) {
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ('Linked files/directories are not allowed: ' + $entry.FullName) }
    $relative = $entry.FullName.Substring($releaseRoot.Length + 1)
    if ($entry.PSIsContainer) {
        if ($relative -ne 'www' -and -not $relative.StartsWith('www\')) { throw ('Unexpected payload directory: ' + $relative) }
    } elseif ($rootFiles -notcontains $relative -and -not $relative.StartsWith('www\')) {
        throw ('Unexpected payload file: ' + $relative)
    }
    if ($entry.Name -match '^(workspace\.json($|\.)|editor-draft(-[a-f0-9]{32})?\.json$|\.zhiyue-ai$|\.automatic-update-check$|\.env($|\.))') { throw 'Private workspace/draft/config files cannot be packaged.' }
}
if (-not (Test-Path -LiteralPath (Join-Path $releaseRoot 'www\index.html'))) { throw 'Missing www/index.html.' }
$buildRoot = Split-Path $releaseRoot -Parent
$scratch = Join-Path $repoRoot ('output\installer-' + (Split-Path $buildRoot -Leaf) + '-v' + $version)
New-Item -ItemType Directory -Path $scratch -Force | Out-Null
function Escape-Nsis([string]$value) { $value.Replace('$', '$$').Replace('"', '$\"') }
$install = @()
$remove = @()
$validateInstall = @()
$validateRemove = @()
$lastDirectory = $null
foreach ($file in $files) {
    $relative = $file.FullName.Substring($releaseRoot.Length + 1)
    $directory = Split-Path $relative -Parent
    if ($directory -ne $lastDirectory) {
        $suffix = $(if ($directory) { '\' + (Escape-Nsis $directory) } else { '' })
        $install += 'SetOutPath "$INSTDIR' + $suffix + '"'
        $lastDirectory = $directory
    }
    $install += 'File "' + (Escape-Nsis $file.FullName) + '"'
    $validateInstall += 'Push "$INSTDIR\' + (Escape-Nsis $relative) + '"'
    $validateInstall += 'Call CheckPayloadPath'
    $validateRemove += 'Push "$INSTDIR\' + (Escape-Nsis $relative) + '"'
    $validateRemove += 'Call un.CheckPayloadPath'
    $remove += 'Delete "$INSTDIR\' + (Escape-Nsis $relative) + '"'
    $remove += 'Push "$INSTDIR\' + (Escape-Nsis $relative) + '"'
    $remove += 'Call un.CheckFileRemoved'
}
$directories = @(Get-ChildItem -LiteralPath $releaseRoot -Directory -Recurse | Sort-Object { $_.FullName.Length } -Descending)
foreach ($directory in $directories) {
    $remove += 'RMDir "$INSTDIR\' + (Escape-Nsis $directory.FullName.Substring($releaseRoot.Length + 1)) + '"'
}
$installFile = Join-Path $scratch 'payload.nsh'
$removeFile = Join-Path $scratch 'remove.nsh'
$validateInstallFile = Join-Path $scratch 'validate-install.nsh'
$validateRemoveFile = Join-Path $scratch 'validate-remove.nsh'
$utf8 = [Text.UTF8Encoding]::new($true)
[IO.File]::WriteAllLines($installFile, $install, $utf8)
[IO.File]::WriteAllLines($removeFile, $remove, $utf8)
[IO.File]::WriteAllLines($validateInstallFile, $validateInstall, $utf8)
[IO.File]::WriteAllLines($validateRemoveFile, $validateRemove, $utf8)
$output = Join-Path $buildRoot 'Zhiyue-Setup-Windows-x64.exe'
& $MakeNsis /V3 "/DPAYLOAD=$releaseRoot" "/DPAYLOAD_INCLUDE=$installFile" "/DREMOVE_INCLUDE=$removeFile" "/DVALIDATE_INSTALL_INCLUDE=$validateInstallFile" "/DVALIDATE_REMOVE_INCLUDE=$validateRemoveFile" "/DOUTPUT=$output" "/DVERSION=$version" (Join-Path $desktopRoot 'installer\zhiyue.nsi')
if ($LASTEXITCODE -ne 0) { throw 'NSIS build failed.' }
$hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText(($output + '.sha256'), ($hash + '  ' + (Split-Path $output -Leaf) + "`r`n"), [Text.UTF8Encoding]::new($false))
[PSCustomObject]@{ Installer = $output; Bytes = (Get-Item -LiteralPath $output).Length; SHA256 = $hash } | ConvertTo-Json
