param([switch]$SkipTests)
$ErrorActionPreference = 'Stop'
$desktopRoot = $PSScriptRoot
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'

if (-not $SkipTests) {
    dotnet build (Join-Path $desktopRoot 'tests\StorageTests.csproj') -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw '本地存储检查构建失败。' }
    & (Join-Path $desktopRoot 'tests\bin\Release\net48\StorageTests.exe')
    if ($LASTEXITCODE -ne 0) { throw '本地存储检查未通过。' }
}
dotnet build (Join-Path $desktopRoot 'StudyReview.Desktop.csproj') -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw '桌面应用构建失败。' }

$compiled = Join-Path $desktopRoot 'bin\Release\net48'
$releaseRoot = Join-Path $desktopRoot ('dist\StudyReview-Windows-x64-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $releaseRoot | Out-Null
foreach ($name in @('StudyReview.exe','StudyReview.exe.config','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll')) {
    Copy-Item -LiteralPath (Join-Path $compiled $name) -Destination $releaseRoot
}
$loader = Join-Path $compiled 'runtimes\win-x64\native\WebView2Loader.dll'
if (-not (Test-Path -LiteralPath $loader)) { $loader = Join-Path $compiled 'WebView2Loader.dll' }
if (-not (Test-Path -LiteralPath $loader)) { throw '缺少WebView2Loader.dll。' }
Copy-Item -LiteralPath $loader -Destination $releaseRoot
Copy-Item -LiteralPath (Join-Path $compiled 'www') -Destination $releaseRoot -Recurse
$notice = @'
学习复习助手 · Windows桌面版

解压完整目录，双击 StudyReview.exe。
需要 Windows x64、.NET Framework 4.8 和 Microsoft Edge WebView2 运行时。
不需要 Java、MySQL、Node.js 或启动网页服务。

笔记保存在：%LOCALAPPDATA%\StudyReviewAssistant\workspace
可以通过“文件 → 打开数据文件夹 / 备份知识库”查看或备份。
复制软件目录不会自动包含个人笔记；迁移数据时请关闭软件，再复制完整workspace目录。

本版使用本地JSON和图片附件保存，不自动读取旧Java版H2数据。
正文当前为纯文本，封面支持PNG/JPEG（最多5MB）。

WebView2 SDK由Microsoft提供，运行时由系统安装管理。
https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4258.31
https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution
'@
Set-Content -LiteralPath (Join-Path $releaseRoot '使用说明.txt') -Value $notice -Encoding UTF8
$zip = $releaseRoot + '.zip'
Compress-Archive -LiteralPath $releaseRoot -DestinationPath $zip
$size = (Get-ChildItem -LiteralPath $releaseRoot -File -Recurse | Measure-Object Length -Sum).Sum
[PSCustomObject]@{Executable=(Join-Path $releaseRoot 'StudyReview.exe'); Archive=$zip; UnpackedBytes=$size; ZipBytes=(Get-Item -LiteralPath $zip).Length} | ConvertTo-Json
