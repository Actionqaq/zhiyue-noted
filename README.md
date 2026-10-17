# 知页（Zhiyue）

Windows 本地笔记软件：用文件夹整理笔记，用关系图连接知识。支持搜索、封面、深浅主题和独立复习模式，数据离线保存在本机。

## 启动

1. 获取编译好的 `StudyReview-Windows-x64-*.zip`，**完整解压**后双击 `StudyReview.exe`。GitHub 的 **Code → Download ZIP** 下载的是源码，不能直接运行。
2. 保留同目录的 DLL、配置文件和 `www/`，不要只复制 EXE。
3. 电脑需为 Windows x64，并已安装以下运行环境：
   - [.NET Framework 4.8 运行时](https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48)
   - [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/consumer/)

**当前程序包不内置或自动安装这两个运行环境；已具备时可解压即用、离线运行。** 无须 Java、MySQL、Node.js 或另行启动后端服务。

常用操作：编辑器中按 `Ctrl+S` 保存，按 `Ctrl+F` 查找；关系图右下角可“查找节点 / 居中全部”，右键连线可解除关联。

阅读笔记时，顶部操作栏随正文滚动保持可见；点击“定位”会展开左侧目录并找到当前笔记，保留搜索条件。左侧目录在笔记、关系和复习视图中都支持右键操作，编辑保存后留在原视图。长文件夹标题最多显示两行，悬停可查看完整名称。

关系图可“按层级整理”或“按关联整理”。后者集中排列相互连接的节点、避免节点重叠；密集关系仍可能存在交叉线。整理只改变当前方向的画布位置，不改变文件夹归属或关联；“恢复整理前”可还原本次整理前的位置，继续拖动、切换方向、离开关系视图或重新读取后不再提供此恢复。

搜索支持空格分隔关键词、引号内完整短语，以及英文大小写和英数全半角匹配。按 Enter 打开首条结果，在正文中用“上一处 / 下一处”定位命中；分类数量跟随当前搜索范围，筛选标签可单独清除，“搜索全部”可扩大文件夹范围。

编辑时在正文上方点击“添加笔记链接”，搜索并点击目标即可插入；选中的词语会作为链接文字，未选中时使用目标标题，也可展开“修改显示文字”。保存后在阅读界面点击词语即可跳转，“返回引用处”恢复来源和阅读位置。链接按笔记编号绑定，目标改名仍有效；删除目标后显示失效提示。正文引用不会自动增加关系图连线。编辑器显示 `[词语](note:编号)` 标记，搜索只匹配阅读时可见的文字。

## 数据与备份

默认数据目录：

```text
%LOCALAPPDATA%\StudyReviewAssistant\workspace
```

通过菜单 **文件 → 打开数据文件夹 / 备份知识库** 管理数据。软件与笔记分开存放，复制软件目录不会带走个人笔记。

分享时点击顶部“导出”，或 **文件 → 导出阅读版**，选择当前笔记、当前文件夹（含子文件夹）或整个知识库，保存为单个 HTML 文件。对方用浏览器即可离线阅读目录、正文、封面与已导出笔记之间的跳转。范围外的关联不会自动带出其他笔记；只导出已保存内容。

导入时点击顶部“导入”，或 **文件 → 导入知识库 HTML…**，选择新版知页导出的 HTML，检查预览数量后确认。笔记、分类、文件夹、封面和范围内关联会追加到新的独立文件夹；原有内容保留，正文链接自动对应到新编号。支持单文件最多 32 MiB，较大的知识库可按文件夹分别导出。旧版知页阅读 HTML、普通网页与其他软件 HTML 暂不支持。HTML 不包含复习记录、画布位置和草稿，不能替代整库备份。

迁移或恢复时先退出软件、保留目标目录原有数据的副本，再复制完整数据目录（包括图片附件）。知识库备份不包含主题、折叠状态等界面偏好。

编辑后仍需正式保存；文字草稿不包含尚未保存的封面与关联变动，也不能代替备份。删除操作不能在界面中撤销。

## 开发与构建

技术栈：C#、.NET Framework 4.8、WinForms、WebView2；本地 JSON 与附件存储。页面通过消息桥接调用 C#，程序不监听 HTTP 端口。

```text
desktop/
├── App.cs / AppDialog.cs     窗口、消息桥接、备份和对话框
├── FileStore.cs              本地数据读写
├── www/                     笔记、关系图和复习界面
├── Assets/                  应用图标
├── tests/                   存储、导入导出与前端逻辑检查
└── build.ps1                构建与打包
```

开发机需安装 .NET SDK 和 .NET Framework 4.8 Developer / Targeting Pack，首次还原依赖需连接 NuGet。在仓库根目录执行：

```powershell
.\desktop\build.ps1
```

脚本运行存储和导入导出检查、构建 Release，并在 `desktop/dist/` 生成程序目录与 ZIP。检查已通过且未改相关逻辑时，可加 `-SkipTests` 跳过重复检查。图标来源与导出方式见 [图标说明](desktop/Assets/README.md)。

搜索规则检查可使用 Node.js 内置测试运行器：`node --test desktop/tests/search-utils.test.mjs`，不需要安装 npm 依赖。
正文链接解析检查：`node --test desktop/tests/note-links.test.mjs`。
关系布局检查：`node --test desktop/tests/graph-related-layout.test.mjs`。

人工验证可在解压后的程序目录指定独立测试数据，避免操作个人笔记：

```powershell
.\StudyReview.exe --data-dir 'D:\StudyReviewDemo'
```

在该目录创建、编辑、归档和关联测试笔记，退出后用同一命令重开，核对内容与关系是否保留；删除验证仅使用测试数据。

## 当前范围与来源

正文使用纯文本编辑，支持内部笔记链接，每篇最多 1 MiB（按 UTF-8 计算），编辑器底部显示已用容量；封面支持 PNG/JPEG（最多 5 MiB）。尚未实现正文插图、完整 Markdown 渲染、Obsidian 导入和云同步，也不会自动导入旧 Java 版数据库。

桌面源码起源于 [study-review-assistant](https://github.com/Actionqaq/study-review-assistant) 的 `desktop/` 目录，基于提交 [`e6e28ce`](https://github.com/Actionqaq/study-review-assistant/commit/e6e28ce1c19fdd7c90e918bf919ec40ad7106269) 独立维护，早期历史保留在来源仓库。

Actionqaq 提供产品方向、交互需求和使用反馈；实现、排查、部分验证及文档使用 OpenAI Codex 辅助。详细学习记录保留在项目外的知识库。

[WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4258.31) 等第三方组件遵循各自许可。
