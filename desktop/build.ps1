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
    dotnet build (Join-Path $desktopRoot 'tests\ReadingExportTests.csproj') -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw '阅读版导出检查构建失败。' }
    & (Join-Path $desktopRoot 'tests\bin\Release\net48\ReadingExportTests.exe')
    if ($LASTEXITCODE -ne 0) { throw '阅读版导出检查未通过。' }
    dotnet build (Join-Path $desktopRoot 'tests\ReadingImportTests.csproj') -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw '阅读版导入检查构建失败。' }
    & (Join-Path $desktopRoot 'tests\bin\Release\net48\ReadingImportTests.exe')
    if ($LASTEXITCODE -ne 0) { throw '阅读版导入检查未通过。' }
    dotnet build (Join-Path $desktopRoot 'tests\RichBodyTests.csproj') -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw '富文本正文检查构建失败。' }
    & (Join-Path $desktopRoot 'tests\bin\Release\net48\RichBodyTests.exe')
    if ($LASTEXITCODE -ne 0) { throw '富文本正文检查未通过。' }
    dotnet build (Join-Path $desktopRoot 'tests\AiTests.csproj') -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw 'AI 测试构建失败。' }
    & (Join-Path $desktopRoot 'tests\bin\Release\net48\AiTests.exe')
    if ($LASTEXITCODE -ne 0) { throw 'AI 测试未通过。' }
    dotnet build (Join-Path $desktopRoot 'tests\UpdateCheckTests.csproj') -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw '更新检查测试构建失败。' }
    & (Join-Path $desktopRoot 'tests\bin\Release\net48\UpdateCheckTests.exe')
    if ($LASTEXITCODE -ne 0) { throw '更新检查测试未通过。' }
}
dotnet build (Join-Path $desktopRoot 'StudyReview.Desktop.csproj') -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw '桌面应用构建失败。' }

$compiled = Join-Path $desktopRoot 'bin\Release\net48'
$version = [Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $compiled 'StudyReview.exe')).ProductVersion
$buildRoot = Join-Path $desktopRoot ('dist\' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
$releaseRoot = Join-Path $buildRoot ('Zhiyue-Portable-Windows-x64-v' + $version)
New-Item -ItemType Directory -Path $releaseRoot | Out-Null
foreach ($name in @('StudyReview.exe','StudyReview.exe.config','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll')) {
    Copy-Item -LiteralPath (Join-Path $compiled $name) -Destination $releaseRoot
}
$loader = Join-Path $compiled 'runtimes\win-x64\native\WebView2Loader.dll'
if (-not (Test-Path -LiteralPath $loader)) { $loader = Join-Path $compiled 'WebView2Loader.dll' }
if (-not (Test-Path -LiteralPath $loader)) { throw '缺少WebView2Loader.dll。' }
Copy-Item -LiteralPath $loader -Destination $releaseRoot
Copy-Item -LiteralPath (Join-Path $desktopRoot 'www') -Destination $releaseRoot -Recurse
$notice = @'
知页 v{VERSION} · Windows x64

完整解压 ZIP，双击 StudyReview.exe，保留同目录文件及 www 文件夹。
支持 Windows 10 或更新版本的 x64 系统。
便携 ZIP 需预装 .NET Framework 4.8 和 WebView2 Runtime；ZIP 不自动安装依赖。
也可使用同版本 Zhiyue-Setup-Windows-x64.exe 安装版，安装时会逐项检查依赖。
只对缺少或版本不足的依赖，征得同意后从微软官网下载、验证签名并安装，需联网；.NET 可能需要管理员许可或重启。
安装包不会自动重启；若提示需要重启，请重启电脑后重新运行安装包。
在“帮助 → 检查更新”可开启每日检查提醒、下载并校验新版。官方发布页为 https://github.com/Actionqaq/zhiyue-noted/releases/latest
更新前请备份，退出其他知页窗口和已连接知页的外部 AI 客户端。安装器显示现有版本和目标版本，确认后更新或重装；遇到更高版本会停止。无法识别旧程序时可另选空目录，独立保存的本地笔记会继续沿用。
安装版完成后从开始菜单打开知页；便携版继续直接打开 StudyReview.exe。
安装版目录中的 zhiyue-install.ini 是卸载身份标记，请保留；遇到路径链接、文件占用或权限问题时会停止操作。
知页安装器不修改环境变量、默认程序或防火墙规则；经同意补装或升级的微软共享运行环境属于系统变更。
运行环境就绪后可离线使用，无须 Java、MySQL 或另行启动服务。

编辑：选中文字后设置格式；Ctrl+V 粘贴图片或点击“＋ 图片”。点击图片，拖动四角等比缩放，也可输入宽度。
选中文字会显示快捷排版工具；段落菜单预览标题样式，更多格式中用色块选颜色。点击“大纲”按标题跳转，可随时收起。
图片排版可选嵌入、左右环绕、自由摆放；自由摆放时直接拖动图片，按 Esc 取消、Ctrl+Z 撤销。
自由摆放的位置固定于正文区域，可以覆盖文字，上方文字增删后不会自动跟随段落移动。
阅读时点“编辑”可继续修改选中的文字或当前段落；Ctrl+S 保存并继续写，“保存并返回”回到刚编辑的位置。
阅读正文时 Ctrl+F 查当前笔记，Enter / Shift+Enter 切换命中，Esc 关闭；在笔记列表中 Ctrl+F 查找笔记。
Ctrl+N 新建，Ctrl+P 快速查找，Ctrl+E 原地编辑。已有笔记停笔后自动保存正文，新笔记可保留多份独立草稿。封面和关联需按 Ctrl+S 保存。
误删后可撤销或从回收站找回。使用回收站、公式、表格或代码块后，知识库会升级到格式 4，旧版无法打开，请提前备份。
更多格式支持离线 LaTeX 公式、代码块和表格，常用 Markdown 标记后按空格可快捷排版。
AI 菜单中，当前笔记助手使用自填服务，发送前可预览。外部 AI 默认关闭，支持全库只读或可提议，建议需审阅确认才写入。
按 F1 查看快捷键。F2 编辑标题或文件夹名称，Ctrl+Shift+N 建文件夹，Ctrl+D 收藏，Ctrl+Enter 保存并返回。
Ctrl+Shift+F 可带入选中文字搜索全库，F3 和 Shift+F3 跳转正文命中，Alt+← 返回来源笔记。
只有聚焦笔记行时 Delete 才会把它移入回收站。撤销提示还在时可按 Ctrl+Z 恢复，输入框内 Ctrl+Z 仍用于撤销编辑。
点击顶部“外观”可隐藏复习、选择工具栏按钮，或调整阅读字号、行距和正文宽度。按 Esc 取消，点“应用到当前库”记住设置。
布局：拖动目录、笔记列表的分隔线调宽；编辑窗口右下角可调大小，双击拖动处恢复默认，尺寸会自动记住。
首次保存富文本或富草稿会升级数据格式，请继续使用本版或更新版本，旧版无法打开。

数据：%LOCALAPPDATA%\StudyReviewAssistant\workspace
查看或备份：点击“本地保存”查看数据目录，选择“备份或换电脑”保存整库备份。
分享：选择“导出阅读版”或“本地保存 → 发给别人阅读”，保存 HTML 后可用浏览器离线阅读。
导入：从“文件 → 导入知识库 HTML…”选择新版知页 HTML，预览后确认；内容放进新文件夹，保留原有笔记。
关系图：通过“当前画布”切换顶层文件夹或全局图，各画布单独保存排布和视野，共用本地笔记。
导入文件最多 32 MiB；普通网页或旧版知页 HTML 不支持。HTML 不包含复习记录、画布位置和草稿，不能替代备份。
迁移时先退出软件，再复制完整数据目录；只复制软件不会带走笔记。

运行环境下载：
.NET：https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48
WebView2：https://developer.microsoft.com/microsoft-edge/webview2/consumer/
'@
Set-Content -LiteralPath (Join-Path $releaseRoot '使用说明.txt') -Value ($notice.Replace('{VERSION}', $version)) -Encoding UTF8
$zip = Join-Path $buildRoot 'Zhiyue-Portable-Windows-x64.zip'
Compress-Archive -LiteralPath $releaseRoot -DestinationPath $zip
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText(($zip + '.sha256'), ($hash + '  ' + (Split-Path $zip -Leaf) + "`r`n"), [Text.UTF8Encoding]::new($false))
$size = (Get-ChildItem -LiteralPath $releaseRoot -File -Recurse | Measure-Object Length -Sum).Sum
[PSCustomObject]@{Executable=(Join-Path $releaseRoot 'StudyReview.exe'); Archive=$zip; UnpackedBytes=$size; ZipBytes=(Get-Item -LiteralPath $zip).Length; SHA256=$hash} | ConvertTo-Json
