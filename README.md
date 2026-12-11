# 知页（Zhiyue）

Windows 本地笔记软件：用文件夹整理笔记，用关系图连接知识。支持搜索、封面、深浅主题和独立复习模式，数据离线保存在本机。

**[下载知页 · Windows 发行页](https://github.com/Actionqaq/zhiyue-noted/releases)**　[直接下载 v0.1.2 预览版安装包](https://github.com/Actionqaq/zhiyue-noted/releases/download/v0.1.2/Zhiyue-Setup-Windows-x64-v0.1.2.exe)

支持 Windows 10/11 x64。进入发行页，打开要安装的版本，在 **Assets** 中点击名称以 `Zhiyue-Setup` 开头的 `.exe`。下载后双击安装，从开始菜单打开「知页」。首次正式版发布前，可直接使用上面的预览版。仓库为私有时，下载需要先登录有访问权限的 GitHub 账号。

首个正式版发布并设为 **Latest** 后，可收藏这两个固定入口：**[最新正式版安装包](https://github.com/Actionqaq/zhiyue-noted/releases/latest/download/Zhiyue-Setup-Windows-x64.exe)** · [最新正式版便携 ZIP](https://github.com/Actionqaq/zhiyue-noted/releases/latest/download/Zhiyue-Portable-Windows-x64.zip)。以后地址保持相同；预发布版始终可在发行页单独选择。

## 安装与更新

首次使用推荐安装版，它会检查本机运行环境。使用便携版时请完整解压下载的 ZIP。GitHub 的 **Code → Download ZIP** 提供的是项目源码。

- **安装版**：运行 `Zhiyue-Setup-Windows-x64.exe`（旧版文件名含版本号或日期）。安装包逐项检查 [.NET Framework 4.8](https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48)（或更高版本）与 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/consumer/)（114 或更高版本），**已有且满足要求的依赖不下载、不重复安装**；缺少或版本不足时，征得同意后从微软官网下载并验证签名。首次补装需联网，.NET 安装可能要求管理员许可或重启；不会自动重启，提示重启后请重启并重新运行安装包。安装完成可从开始菜单打开知页。
- **便携版**：完整解压便携 ZIP，双击 `StudyReview.exe`，保留同目录 DLL、配置与 `www/`。便携版需先具备上述运行环境。

安装版默认放在当前用户的 `%LOCALAPPDATA%\Programs\Zhiyue`。发现目标位置已有知页时，先询问是否更新，默认“不更新”；请先退出正在运行的知页。更新与卸载保留独立数据目录中的笔记、图片和草稿，不卸载共享运行环境。安装版和便携版默认读取同一数据目录，切换版本前仍建议备份。

从 v0.1.2 安装包起，确认窗口会显示识别到的旧版本和即将安装的版本。同版本可重新安装。遇到更高版本时请换用相同或更新的安装包；遇到无法识别的本地试验版时，请改选空文件夹，安装后仍会使用原来的默认笔记目录。

从 v0.1.3 起，选择 **帮助 → 检查更新**，即可查看当前版本和 GitHub 上最新的正式版。只有手动检查时才会联系 GitHub。仓库私有或尚无正式版时，可打开官方发行页查看预发布版；断网时仍可照常写笔记。需要更新时，先从发行页下载安装包，保存正在编辑的笔记，再退出知页运行安装包。

安装器不修改系统环境变量、默认程序或防火墙规则。缺少依赖时，经同意执行的微软安装器会安装或升级相应共享运行环境，不能将此理解为“系统零改动”。安装与卸载不能同时运行；遇到路径链接、文件占用或权限问题会停止，卸载也会核对安装标记与实际路径，避免在错误位置删除文件。请保留程序目录中的 `zhiyue-install.ini`。

知页程序与安装包目前未做发布者数字签名；微软依赖安装器的签名会单独验证。可使用随安装包发布的 `.sha256` 文件核对下载是否完整。

运行环境就绪后可离线使用，无须 Java、MySQL、Node.js 或另行启动后端服务。

常用操作：阅读正文时，按 `Ctrl+F` 查找当前笔记，用 Enter / Shift+Enter 跳到下一处或上一处，Esc 关闭。焦点在目录或笔记列表时，`Ctrl+F` 搜索笔记列表。关系视图中同一快捷键查找节点。

从 v0.1.2 起，选中父文件夹后，即使笔记都在下一级，也可以从列表空状态直接查看子文件夹里符合筛选的笔记。进入「复习」，先回想，再点「展开正文」，用「记住了」或「再看一次」记录结果。答完本轮即可只重练标记为待巩固的篇目；单纯翻页不会记录结果。

左上角可分别收起或展开目录、笔记列表。目录和笔记列表之间、列表和正文之间的分隔线支持拖动调宽；笔记编辑与文件夹属性窗口可拖动右下角调整大小。尺寸会在本机记住，双击拖动处恢复默认。分隔线获得焦点后可用左右键微调，弹窗右下角可用方向键调整宽高，按 Enter 恢复默认。窗口变小时自动限制尺寸，保留原有偏好；窄屏继续使用列表与正文切换。

阅读笔记时，顶部操作栏随正文滚动保持可见；点击“定位”会展开左侧目录并找到当前笔记，保留搜索条件。左侧目录在笔记、关系和复习视图中都支持右键操作，编辑保存后留在原视图。长文件夹标题最多显示两行，悬停可查看完整名称。

关系图顶部的“当前画布”可切换知识范围：每个顶层文件夹（包括导入的知识库）拥有独立画布，包含其中的全部子文件夹和笔记；未归类笔记单独查看。“全部内容（全局）”用于跨库查看。各画布分别保存横向、纵向位置及视野、折叠状态，共用同一份本地笔记数据。从某个文件夹进入关系视图，会打开它所属的顶层画布；从“全部笔记”进入时沿用上次选择。

关系图可“按层级整理”或“按关联整理”。后者按笔记关联形成自然分组与分支，文件夹归属作辅助牵引，节点之间保留间距；整理结束后节点保持静止。搜索、整理和“居中全部”只作用于当前画布；整理不改变文件夹归属或关联，局部与全局画布的排布也互不影响。跨画布关联仍然保留，可在全局图或笔记属性中查看。首次使用独立画布沿用旧版已保存的节点位置；移动笔记或文件夹后，所属画布会跟随顶层文件夹变化。“恢复整理前”可还原本次整理前的位置，继续拖动、切换方向或画布、离开关系视图或重新读取后不再提供此恢复。密集关系仍可能存在交叉线。

搜索支持空格分隔关键词、引号内完整短语，以及英文大小写和英数全半角匹配。按 Enter 打开首条结果，在正文中用“上一处 / 下一处”定位命中；分类数量跟随当前搜索范围，筛选标签可单独清除，“搜索全部”可扩大文件夹范围。

选中文字后可在附近的小工具条加粗、斜体、加下划线、高亮或链接笔记；按 Esc 收起小工具条。段落样式菜单直接显示三级标题效果，文字颜色和底色可选色块、恢复默认或自定义；字号、颜色、对齐等在“更多格式”中。点击“大纲”可按标题定位长文，大纲可随时收起，不改变正文宽度。

正文支持 `Ctrl+V` 粘贴图片，也可点“＋ 图片”选择 PNG/JPEG。点击图片后可拖动四角等比缩放，或输入 5%–100% 的宽度；排版可选嵌入正文、左右文字环绕、自由摆放。自由摆放可直接拖动图片，位置固定于正文区域，可覆盖文字；上方文字增删后不会自动跟随段落移动。拖动时按 Esc 取消，`Ctrl+Z` 撤销。网页中的远程图片需单独复制图片本身或先保存到本机。

从阅读页点“编辑”可接着修改选中的文字或屏幕中的段落。点击“保存”或按 `Ctrl+S` 后可继续写，“保存并返回”会回到刚刚编辑的位置。标题旁显示正式保存状态；草稿已保留时，未正式保存的修改仍会标为“未保存”。同一次运行中重开同一篇笔记会恢复上次的编辑光标、滚动及格式展开状态；编辑属性会直接定位到设置。

正文上方点击“添加笔记链接”，搜索并点击目标即可插入；选中的词语会作为链接文字，未选中时使用目标标题。保存后在阅读界面点击词语即可跳转，“返回引用处”恢复来源和阅读位置。链接按笔记编号绑定，目标改名仍有效；删除目标后显示失效提示。正文引用不会自动增加关系图连线，旧版正文链接仍可使用。

## 数据与备份

默认数据目录：

```text
%LOCALAPPDATA%\StudyReviewAssistant\workspace
```

点击 **本地保存** 可查看数据目录，并按用途选择操作。也可从 **文件** 菜单选择「导出阅读版」或「备份知识库」。软件与笔记分开存放，迁移时请携带知识库备份。

分享时点击顶部「导出阅读版」或 **本地保存 → 发给别人阅读**，选择当前笔记、当前文件夹（含子文件夹）或整个知识库，保存为单个 HTML 文件。对方用浏览器即可离线阅读目录、正文排版、正文图片、封面与已导出笔记之间的跳转。范围外的关联不会自动带出其他笔记；只导出已保存内容。

导入时点击顶部“导入”，或 **文件 → 导入知识库 HTML…**，选择新版知页导出的 HTML，检查预览数量后确认。笔记、分类、文件夹、封面和范围内关联会追加到新的独立文件夹；原有内容保留，正文链接自动对应到新编号。支持单文件最多 32 MiB，较大的知识库可按文件夹分别导出。旧版知页阅读 HTML、普通网页与其他软件 HTML 暂不支持。HTML 不包含复习记录、画布位置和草稿，不能替代整库备份。

换电脑前，在原机选择 **本地保存 → 备份或换电脑**，选一个知识库以外的位置，把生成的整个备份文件夹带到新机。在新机打开知页，在「本地保存」查看数据目录，然后退出知页。将原数据目录改名留存，在原位置建立同名空目录，再把备份文件夹里的全部内容复制进去。再次打开知页后，可核对笔记、复习记录和图片。主题、分栏等界面偏好保存在各自电脑上。

编辑后仍需正式保存；正文草稿会保留格式和已插入图片，不包含尚未保存的封面与关联变动，也不能代替备份。删除操作不能在界面中撤销。

首次保存富文本笔记或草稿后，数据格式升级为版本 2；使用自定义图片宽度、环绕或自由摆放后升级为版本 3。应继续使用支持该格式的新版程序，旧程序会拒绝打开，以避免丢失排版。含富文本的 HTML 也需新版知页导入，浏览器阅读不受影响。正文附件暂不自动清理，取消插图后可能留下未引用文件；迁移和备份时请保留完整 `assets/`。

## 开发与构建

技术栈：C#、.NET Framework 4.8、WinForms、WebView2；本地 JSON 与附件存储。页面通过消息桥接调用 C#，程序不监听 HTTP 端口。

### 发布 Windows 更新

1. 在 `desktop/StudyReview.Desktop.csproj` 更新 `<Version>` 并提交。为要发布的提交打上同版本的附注标签，将面向用户的更新说明写入标签正文。例如，项目版本为 `0.1.4` 时使用 `git tag -a v0.1.4 -m "本版更新说明"`。
2. 推送提交和标签，如 `git push --atomic origin main v0.1.4`。GitHub Actions 会核对版本、运行测试，在 Windows 上生成安装包、便携包和两份 SHA-256 文件，并创建含附件的 **Draft**。在仓库的 **Actions** 标签页可查看进度和失败的步骤。
3. 等待 Actions 成功后，打开 **Releases** 中的草稿，核对更新说明与四个附件，再点击 **Publish release**。正式推出时取消 **Pre-release** 并设为 **Latest**；试用版勾选 **Pre-release**。应用内检查跟随最新正式版。

如果标签已经推送，但 Actions 中没有运行记录，可在 **Actions → Draft Windows release → Run workflow** 选择 `main`，输入已有的版本标签。上传中断后也可重跑同一次 Actions，补齐缺少的附件。如果 GitHub 返回 502 并留下零字节、状态为 `starter` 的附件，请先核对草稿和文件名，只移除该占位附件，再重跑。已上传的完整附件会保留。

### 本地构建

```text
desktop/
├── App.cs / AppDialog.cs     窗口、消息桥接、备份和对话框
├── FileStore.cs              本地数据读写
├── www/                     笔记、关系图和复习界面
├── Assets/                  应用图标
├── tests/                   存储、导入导出与前端逻辑检查
├── installer/               运行依赖检测与 Windows 安装器
├── build.ps1                构建便携 ZIP
└── build-installer.ps1       从便携发布目录生成安装 EXE
```

开发机需安装 .NET SDK 和 .NET Framework 4.8 Developer / Targeting Pack，首次还原依赖需连接 NuGet。在仓库根目录执行：

```powershell
.\desktop\build.ps1
```

脚本运行存储和导入导出检查、构建 Release，并在 `desktop/dist/` 生成程序目录与 ZIP。检查已通过且未改相关逻辑时，可加 `-SkipTests` 跳过重复检查。图标来源与导出方式见 [图标说明](desktop/Assets/README.md)。

生成安装版还需 [NSIS 3 Unicode 编译器](https://nsis.sourceforge.io/Download)，可解压官方 ZIP 使用，无须安装到系统。将下面路径替换为本次生成的发布目录与 `makensis.exe`：

```powershell
.\desktop\build-installer.ps1 -ReleaseDirectory '.\desktop\dist\<本次构建目录>\Zhiyue-Portable-Windows-x64-v<版本号>' -MakeNsis 'D:\Tools\NSIS\makensis.exe'
```

安装包 `Zhiyue-Setup-Windows-x64.exe`、便携包 `Zhiyue-Portable-Windows-x64.zip` 和各自的 SHA256 文件放在同一次构建的目录下。只打包程序文件，不包含默认数据目录。依赖决策检查：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File desktop/tests/InstallerTests.ps1`；这些检查通过模拟状态和安装结果验证，不会安装或卸载本机依赖。

原生安装检查可运行 `desktop/tests/InstallerNativeTests.ps1 -MakeNsis <编译器路径>`；文件安装与卸载检查可运行 `desktop/tests/InstallerPayloadTests.ps1 -MakeNsis <编译器路径> -ReleaseDirectory <发布目录>`。后者需先构建安装包、且本机依赖已齐全；检查只在 `output/` 使用隔离数据，不注册真实卸载项、不创建开始菜单快捷方式。

签名拒绝、文件操作边界、安装身份及并发检查分别见 `InstallerSignatureTests.ps1`、`InstallerFileSafetyTests.ps1`、`InstallerIdentityTests.ps1`、`InstallerConcurrencyTests.ps1`（后面三项同样传入 `-MakeNsis`）。隔离检查不能替代干净 Windows 上的真实依赖安装、UAC 与重启验证。

搜索规则检查可使用 Node.js 内置测试运行器：`node --test desktop/tests/search-utils.test.mjs`，不需要安装 npm 依赖。
正文链接解析检查：`node --test desktop/tests/note-links.test.mjs`。
富文本规则检查：`node --test desktop/tests/rich-body.test.mjs`。
关系布局检查：`node --test desktop/tests/graph-related-layout.test.mjs`。
画布范围检查：`node --test desktop/tests/graph-scopes.test.mjs`。

人工验证可在解压后的程序目录指定独立测试数据，避免操作个人笔记：

```powershell
.\StudyReview.exe --data-dir 'D:\StudyReviewDemo'
```

在该目录创建、编辑、归档和关联测试笔记，退出后用同一命令重开，核对内容与关系是否保留；删除验证仅使用测试数据。

## 当前范围与来源

正文支持轻量富文本、内部笔记链接和插图。以下是单篇笔记、单张图片的限制，不是整个知识库的总容量：

| 项目 | 上限 | 计入内容 |
| --- | --- | --- |
| 单篇正文 | 1 MiB | 文字、链接等文本内容，不含图片文件本身 |
| 单篇排版数据 | 4 MiB，且不超过 20,000 个片段 | 文字、格式、图片引用及位置信息，不含图片文件本身 |
| 单张正文图片或封面 | 5 MiB | PNG/JPEG 图片文件，另存在 `assets/` 附件目录 |

文字和排版数据按 UTF-8 字节计算。界面的“正文容量”不统计图片文件大小，也不代表知识库总占用；实际磁盘占用还包括图片附件、备份和草稿。例如，插入 3 张各 2 MiB 的图片，会额外占用约 6 MiB 磁盘空间。

尚未实现 Word 文档分页或 DOCX 导入、完整 Markdown 渲染、Obsidian 导入和云同步，也不会自动导入旧 Java 版数据库。

桌面源码起源于 [study-review-assistant](https://github.com/Actionqaq/study-review-assistant) 的 `desktop/` 目录，基于提交 [`e6e28ce`](https://github.com/Actionqaq/study-review-assistant/commit/e6e28ce1c19fdd7c90e918bf919ec40ad7106269) 独立维护，早期历史保留在来源仓库。

Actionqaq 提供产品方向、交互需求和使用反馈；实现、排查、部分验证及文档使用 OpenAI Codex 辅助。详细学习记录保留在项目外的知识库。

[WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4258.31) 等第三方组件遵循各自许可。编辑器使用 [Quill 2.0.3](https://quilljs.com/docs/quickstart)，脚本、样式和 BSD 许可随程序保存在 `www/vendor/`，运行时无需联网。
