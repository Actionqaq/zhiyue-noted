using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace StudyReviewDesktop
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StudyReviewAssistant", "workspace");
            if (args.Length > 0 && args[0] == "--mcp")
            {
                try
                {
                    if (args.Length == 3 && args[1] == "--data-dir" && !string.IsNullOrWhiteSpace(args[2]))
                        directory = Path.GetFullPath(args[2]);
                    else if (args.Length != 1)
                        throw new ArgumentException("用法：StudyReview.exe --mcp [--data-dir 文件夹]");
                    return AiMcp.Run(directory);
                }
                catch (Exception error)
                {
                    using (var writer = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)))
                        writer.WriteLine(error.Message);
                    return 1;
                }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                int debugPort = 0;
                for (int i = 0; i < args.Length; i++)
                {
                    if (args[i] == "--data-dir" && i + 1 < args.Length) directory = Path.GetFullPath(args[++i]);
                    else if (args[i] == "--debug-port" && i + 1 < args.Length && int.TryParse(args[++i], out debugPort) && debugPort >= 1024 && debugPort <= 65535) { }
                    else throw new ArgumentException("参数无效。支持 --data-dir 文件夹，以及用于开发验证的 --debug-port 端口。");
                }
                string fullPath = Path.GetFullPath(directory).TrimEnd(Path.DirectorySeparatorChar).ToUpperInvariant();
                string token;
                using (var sha = SHA256.Create()) token = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(fullPath))).Replace("-", "");
                using (var instance = new Mutex(true, "Local\\StudyReview-" + token, out bool first))
                {
                    if (!first)
                    {
                        AppDialog.Show(null, "这个知识库已经打开，请切换到已有窗口。", "知识库已打开");
                        return 0;
                    }
                    try { Application.Run(new WorkspaceWindow(directory, debugPort)); }
                    finally { instance.ReleaseMutex(); }
                }
                return 0;
            }
            catch (Exception error)
            {
                AppDialog.Show(null, "暂时无法打开知识库。原数据不会被清空。\n\n" + error.Message, "无法打开知识库");
                return 1;
            }
        }
    }

    internal sealed class WorkspaceWindow : Form
    {
        private readonly string directory;
        private readonly int debugPort;
        private readonly FileStore store;
        private readonly WebView2 view = new WebView2();
        private readonly MenuStrip menu = new MenuStrip();
        private readonly Icon applicationIcon;
        private readonly SemaphoreSlim writes = new SemaphoreSlim(1, 1);
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 24 * 1024 * 1024, RecursionLimit = 100 };
        private bool mayClose;
        private bool checkingClose;
        private bool darkTheme;
        private UpdateDialog updateDialog;
        private bool exportingReading;
        private bool backingUp;
        private bool previewingImport;
        private bool committingImport;
        private string readingImportToken;
        private ReadingImport.Document pendingReadingImport;

        public WorkspaceWindow(string directory, int debugPort)
        {
            this.directory = Path.GetFullPath(directory);
            this.debugPort = debugPort;
            store = new FileStore(this.directory);
            Text = "知页";
            WindowFrame.Bind(this, () => darkTheme);
            ClientSize = new Size(1360, 900);
            MinimumSize = new Size(800, 580);
            StartPosition = FormStartPosition.CenterScreen;
            applicationIcon = LoadApplicationIcon();
            Icon = applicationIcon;
            view.Dock = DockStyle.Fill;
            Controls.Add(view);
            var file = new ToolStripMenuItem("文件");
            file.DropDownItems.Add("打开数据文件夹", null, (sender, e) => Process.Start(new ProcessStartInfo(this.directory) { UseShellExecute = true }));
            file.DropDownItems.Add("备份知识库…", null, (sender, e) => StartBackup(null));
            file.DropDownItems.Add("导出阅读版…", null, async (sender, e) => {
                if (!checkingClose && view.CoreWebView2 != null)
                    await view.CoreWebView2.ExecuteScriptAsync("window.workspace?.openReadingExport?.()");
            });
            file.DropDownItems.Add("导入知识库 HTML…", null, async (sender, e) => {
                if (!checkingClose && view.CoreWebView2 != null)
                    await view.CoreWebView2.ExecuteScriptAsync("window.workspace?.openReadingImport?.()");
            });
            file.DropDownItems.Add(new ToolStripSeparator());
            file.DropDownItems.Add("退出", null, (sender, e) => Close());
            menu.Items.Add(file);
            menu.Items.Add(CreateAiMenu());
            var help = new ToolStripMenuItem("帮助");
            help.DropDownItems.Add("检查更新…", null, (sender, e) =>
            {
                if (checkingClose || mayClose) return;
                if (updateDialog != null && !updateDialog.IsDisposed) { updateDialog.Activate(); return; }
                updateDialog = new UpdateDialog(darkTheme);
                updateDialog.Show(this);
            });
            menu.Items.Add(help);
            Controls.Add(menu);
            MainMenuStrip = menu;
            ApplyTheme(darkTheme);
            SystemColorsChanged += (sender, e) => ApplyTheme(darkTheme);
            Shown += async (sender, e) => await Initialize();
            FormClosing += async (sender, e) =>
            {
                if (mayClose || view.CoreWebView2 == null) return;
                e.Cancel = true;
                if (checkingClose) return;
                checkingClose = true;
                bool acquired = false;
                view.Enabled = false;
                menu.Enabled = false;
                try
                {
                    // Stop accepting new commands, then let every accepted write finish before closing.
                    await writes.WaitAsync();
                    acquired = true;
                    string dirty = await view.CoreWebView2.ExecuteScriptAsync("Boolean(window.workspace?.hasUnsavedChanges?.())");
                    if (dirty != "true" && dirty != "false") throw new InvalidOperationException("无法确认编辑内容是否已保存。");
                    if (dirty == "true" && AppDialog.Show(this, "当前还有未正式保存的内容。已保留的正文草稿可在下次打开时恢复；尚未保留的输入和未保存的封面可能丢失。确定关闭吗？", "关闭未保存内容", darkTheme, true, "关闭") != DialogResult.OK) return;
                    mayClose = true;
                    Close();
                }
                catch (Exception error)
                {
                    mayClose = false;
                    if (!IsDisposed) AppDialog.Show(this, "暂未关闭窗口，请确认内容已保存后再试。\n\n" + error.Message, "暂时无法关闭", darkTheme);
                }
                finally
                {
                    if (acquired) writes.Release();
                    checkingClose = false;
                    if (!IsDisposed && !mayClose) { view.Enabled = true; menu.Enabled = true; }
                }
            };
        }

        private ToolStripMenuItem CreateAiMenu()
        {
            var ai = new ToolStripMenuItem("外部 AI");
            var toggle = new ToolStripMenuItem("开启当前知识库接入…");
            ai.DropDownOpening += (sender, e) =>
            {
                try { toggle.Text = AiWorkspace.IsEnabled(directory) ? "关闭当前知识库接入" : "开启当前知识库接入…"; }
                catch { toggle.Text = "设置当前知识库接入…"; }
            };
            toggle.Click += (sender, e) => RunAiMenuAction(() =>
            {
                bool enabled = AiWorkspace.IsEnabled(directory);
                if (!enabled && AppDialog.Show(this, "接入后，本机配置的外部 AI 客户端可以读取当前知识库全部已保存笔记的标题和正文。客户端可能把这些内容发送给其使用的模型。\n\nAI 提交的正文修改建议，只有你在知页逐条接受后才会写入。\n\n当前知识库\n" + directory,
                    "允许外部 AI 接入", darkTheme, true, "开启接入") != DialogResult.OK) return;
                AiWorkspace.SetEnabled(directory, !enabled);
                AppDialog.Show(this, enabled ? "已关闭当前知识库的 AI 接入。已有建议仍可审阅。" : "已允许接入。可以从「外部 AI」菜单复制接入命令或客户端配置。",
                    enabled ? "已关闭接入" : "已开启接入", darkTheme);
            });
            ai.DropDownItems.Add(toggle);
            ai.DropDownItems.Add("复制 Codex 接入命令", null, (sender, e) => RunAiMenuAction(() =>
            {
                string command = "codex mcp add zhiyue -- " + PowerShellLiteral(Application.ExecutablePath) + " --mcp --data-dir " + PowerShellLiteral(directory);
                Clipboard.SetText(command);
                AppDialog.Show(this, "已复制当前知识库的接入命令。在 PowerShell 中粘贴并运行，再打开新的 Codex 会话。", "已复制 Codex 命令", darkTheme);
            }));
            ai.DropDownItems.Add("复制 MCP 客户端配置", null, (sender, e) => RunAiMenuAction(() =>
            {
                var config = new { mcpServers = new { zhiyue = new { command = Application.ExecutablePath, args = new[] { "--mcp", "--data-dir", directory } } } };
                Clipboard.SetText(json.Serialize(config));
                AppDialog.Show(this, "已复制包含 mcpServers 的 JSON 配置。请将其中的 zhiyue 条目加入支持标准输入输出（stdio）的 MCP 客户端。", "已复制 MCP 配置", darkTheme);
            }));
            ai.DropDownItems.Add(new ToolStripSeparator());
            ai.DropDownItems.Add("审阅修改建议…", null, async (sender, e) => await ReviewAiSuggestions());
            return ai;
        }

        private static string PowerShellLiteral(string value)
        {
            // PowerShell also recognizes these typographic apostrophes as single quotes.
            foreach (char quote in new[] { '\'', '\u2018', '\u2019', '\u201a', '\u201b' })
                value = value.Replace(quote.ToString(), new string(quote, 2));
            return "'" + value + "'";
        }

        private void RunAiMenuAction(Action action)
        {
            if (checkingClose || mayClose || IsDisposed) return;
            try { action(); }
            catch (Exception error) { AppDialog.Show(this, error.Message, "AI 接入设置未完成", darkTheme); }
        }

        private async Task ReviewAiSuggestions()
        {
            if (checkingClose || mayClose || IsDisposed) return;
            try
            {
                var proposals = AiWorkspace.Pending(directory);
                if (proposals.Count == 0)
                {
                    AppDialog.Show(this, "当前知识库没有待审阅的 AI 修改建议。", "审阅修改建议", darkTheme);
                    return;
                }
                using (var review = new AiReviewDialog(proposals, darkTheme))
                {
                    if (review.ShowDialog(this) != DialogResult.OK) return;
                    var selected = review.Selected;
                    if (review.Discard)
                        AiWorkspace.Remove(directory, selected.id);
                    else
                        await ApplyAiProposal(selected);
                }
            }
            catch (Exception error) { AppDialog.Show(this, error.Message, "审阅 AI 建议", darkTheme); }
        }

        private async Task ApplyAiProposal(AiProposal proposal)
        {
            if (checkingClose || mayClose || IsDisposed || view.CoreWebView2 == null) return;
            // Keep the native window and the editor from taking new input during the commit.
            view.Enabled = false;
            menu.Enabled = false;
            bool reserved = false, applied = false;
            try
            {
                await writes.WaitAsync();
                try
                {
                    if (checkingClose || mayClose || IsDisposed) return;
                    reserved = await view.CoreWebView2.ExecuteScriptAsync("Boolean(window.workspace?.beginAiEdit?.())") == "true";
                    if (!reserved) throw new InvalidOperationException("请先完成或关闭正在进行的编辑、对话框或其他操作，再接受建议。");
                    var result = await Task.Run(() => store.ApplyAiEdit(proposal.noteId, proposal.revision, proposal.mode, proposal.oldText, proposal.newText));
                    if (result.status < 200 || result.status >= 300)
                    {
                        var body = json.DeserializeObject(json.Serialize(result.body)) as Dictionary<string, object>;
                        throw new InvalidOperationException(body != null && body.TryGetValue("message", out object detail) ? detail as string : "未能写入此建议。");
                    }
                    applied = true;
                    try { AiWorkspace.Remove(directory, proposal.id); }
                    catch (Exception error) { throw new IOException("正文已写入，但清理这条建议失败。你可重新打开审阅列表，丢弃这条建议。\n" + error.Message, error); }
                }
                finally { writes.Release(); }
            }
            finally
            {
                if (!IsDisposed && view.CoreWebView2 != null)
                {
                    try
                    {
                        if (reserved) await view.CoreWebView2.ExecuteScriptAsync(applied ? "void window.workspace.finishAiEdit(true)" : "void window.workspace.finishAiEdit(false)");
                    }
                    finally { if (!checkingClose && !mayClose) { view.Enabled = true; menu.Enabled = true; } }
                }
            }
        }

        private static Icon LoadApplicationIcon()
        {
            using (var stream = typeof(WorkspaceWindow).Assembly.GetManifestResourceStream("StudyReviewDesktop.zhiyue.ico"))
            {
                if (stream == null) throw new InvalidOperationException("程序图标资源缺失。");
                using (var resourceIcon = new Icon(stream)) return (Icon)resourceIcon.Clone();
            }
        }

        private async Task Initialize()
        {
            try
            {
                string uiDirectory = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "www");
                if (!File.Exists(Path.Combine(uiDirectory, "index.html"))) throw new FileNotFoundException("没有找到界面文件，请解压完整的软件目录后运行。");
                string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StudyReviewAssistant", "WebView2");
                if (debugPort != 0) profile = Path.Combine(directory, ".webview-test");
                var options = new CoreWebView2EnvironmentOptions(debugPort == 0 ? "" : "--remote-debugging-port=" + debugPort);
                var environment = await CoreWebView2Environment.CreateAsync(null, profile, options);
                await view.EnsureCoreWebView2Async(environment);
                view.CoreWebView2.SetVirtualHostNameToFolderMapping("study.local", uiDirectory, CoreWebView2HostResourceAccessKind.DenyCors);
                view.CoreWebView2.SetVirtualHostNameToFolderMapping("assets.study.local", Path.Combine(directory, "assets"), CoreWebView2HostResourceAccessKind.DenyCors);
                view.CoreWebView2.Settings.AreDevToolsEnabled = debugPort != 0;
                view.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                view.CoreWebView2.Settings.IsStatusBarEnabled = false;
                view.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = false;
                view.CoreWebView2.ScriptDialogOpening += OpenScriptDialog;
                view.CoreWebView2.NewWindowRequested += (sender, e) => e.Handled = true;
                view.CoreWebView2.PermissionRequested += (sender, e) => e.State = CoreWebView2PermissionState.Deny;
                view.CoreWebView2.NavigationStarting += (sender, e) =>
                {
                    if (!e.Uri.StartsWith("https://study.local/", StringComparison.Ordinal)) e.Cancel = true;
                };
                view.CoreWebView2.WebMessageReceived += ReceiveMessage;
                view.CoreWebView2.Navigate("https://study.local/index.html");
            }
            catch (WebView2RuntimeNotFoundException)
            {
                AppDialog.Show(this, "此电脑缺少 Microsoft Edge WebView2 运行时。请从微软官方安装后重新打开。", "缺少运行时", darkTheme);
                Close();
            }
            catch (Exception error)
            {
                try { File.WriteAllText(Path.Combine(directory, "startup-error.log"), error.ToString()); } catch (IOException) { }
                AppDialog.Show(this, "界面启动失败：" + error.Message, "界面启动失败", darkTheme);
                Close();
            }
        }

        private void OpenScriptDialog(object sender, CoreWebView2ScriptDialogOpeningEventArgs e)
        {
            if (IsDisposed || Disposing || checkingClose || mayClose || !e.Uri.StartsWith("https://study.local/", StringComparison.Ordinal)) return;
            var deferral = e.GetDeferral();
            try
            {
                // A modal message loop must begin after the WebView2 callback returns.
                // https://learn.microsoft.com/microsoft-edge/webview2/concepts/threading-model
                BeginInvoke(new Action(() =>
                {
                    using (deferral)
                    {
                        if (IsDisposed || Disposing || checkingClose || mayClose) return;
                        bool alert = e.Kind == CoreWebView2ScriptDialogKind.Alert;
                        bool prompt = e.Kind == CoreWebView2ScriptDialogKind.Prompt;
                        bool deleting = !alert && e.Message.StartsWith("删除「", StringComparison.Ordinal);
                        string title = alert ? "操作提示" : prompt ? "输入内容" : deleting ? "删除笔记" : "确认操作";
                        using (var dialog = new AppDialog(title, e.Message, darkTheme, !alert, deleting ? "删除" : "确定", prompt ? e.DefaultText ?? "" : null))
                        {
                            if (dialog.ShowDialog(this) != DialogResult.OK) return;
                            if (prompt) e.ResultText = dialog.InputText;
                            e.Accept();
                        }
                    }
                }));
            }
            catch (InvalidOperationException)
            {
                // Complete without Accept if the window closes before dispatching the prompt.
                deferral.Dispose();
            }
        }

        private async void ReceiveMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (IsDisposed || Disposing || view.IsDisposed) return;
            if (!e.Source.StartsWith("https://study.local/", StringComparison.Ordinal)) return;
            object id = null;
            try
            {
                var message = json.DeserializeObject(e.WebMessageAsJson) as Dictionary<string, object>;
                if (message == null || !message.TryGetValue("id", out id)) return;
                if (checkingClose || mayClose) { Reply(id, 409, new { message = "正在关闭窗口，此操作未执行。取消关闭后可重新操作。" }); return; }
                string method = message.ContainsKey("method") ? message["method"] as string : null;
                string path = message.ContainsKey("path") ? message["path"] as string : null;
                object body = message.ContainsKey("body") ? message["body"] : null;
                if (method == null || path == null) { Reply(id, 400, new { message = "请求内容无效" }); return; }
                if (method == "POST" && path == "/backup") { StartBackup(id); return; }
                if (method == "POST" && path == "/import-reading/preview")
                {
                    if (previewingImport || committingImport) { Reply(id, 409, new { message = "已有导入操作正在进行，请完成后再试。" }); return; }
                    previewingImport = true;
                    object requestId = id;
                    try { BeginInvoke(new Action(async () => await PreviewReadingImport(requestId))); }
                    catch { previewingImport = false; throw; }
                    return;
                }
                if (method == "POST" && (path == "/import-reading/commit" || path == "/import-reading/cancel"))
                {
                    var input = body as Dictionary<string, object>;
                    string token = input != null && input.TryGetValue("token", out object rawToken) ? rawToken as string : null;
                    if (string.IsNullOrEmpty(token)) { Reply(id, 400, new { message = "缺少导入预览编号。" }); return; }
                    if (previewingImport || committingImport) { Reply(id, 409, new { message = "已有导入操作正在进行，请稍后再试。" }); return; }
                    if (path.EndsWith("/cancel", StringComparison.Ordinal)) {
                        if (string.Equals(token, readingImportToken, StringComparison.Ordinal)) { pendingReadingImport = null; readingImportToken = null; }
                        Reply(id, 200, new { cancelled = true }); return;
                    }
                    if (pendingReadingImport == null || !string.Equals(token, readingImportToken, StringComparison.Ordinal)) { Reply(id, 409, new { message = "导入预览已失效，请重新选择 HTML 文件。" }); return; }
                    committingImport = true;
                    try {
                        await writes.WaitAsync();
                        try {
                            if (checkingClose || mayClose || IsDisposed) { Reply(id, 409, new { message = "窗口正在关闭，未导入知识库。" }); return; }
                            var result = await Task.Run(() => store.ImportReading(pendingReadingImport));
                            if (result.status == 201) { pendingReadingImport = null; readingImportToken = null; }
                            Reply(id, result.status, result.body);
                        } finally { writes.Release(); }
                    } finally { committingImport = false; }
                    return;
                }
                if (method == "POST" && path == "/export-reading")
                {
                    if (exportingReading) { Reply(id, 409, new { message = "已有阅读版正在导出，请完成后再试。" }); return; }
                    exportingReading = true;
                    // Native modal dialogs must open after the WebView2 callback has returned.
                    object requestId = id;
                    try { BeginInvoke(new Action(async () => await ExportReading(requestId, body))); }
                    catch { exportingReading = false; throw; }
                    return;
                }
                if (method == "PUT" && path == "/app/theme")
                {
                    var settings = body as Dictionary<string, object>;
                    string theme = settings != null && settings.TryGetValue("theme", out object value) ? value as string : null;
                    if (theme != "dark" && theme != "light") { Reply(id, 400, new { message = "主题应为 dark 或 light" }); return; }
                    ApplyTheme(theme == "dark");
                    Reply(id, 204, null);
                    return;
                }
                await writes.WaitAsync();
                try
                {
                    var result = await Task.Run(() => store.Handle(method, path, body));
                    Reply(id, result.status, result.body);
                }
                finally { writes.Release(); }
            }
            catch (Exception error) { if (id != null) Reply(id, 500, new { message = "本地读写失败：" + error.Message }); }
        }

        private void Reply(object id, int status, object body)
        {
            if (!IsDisposed && !Disposing && !view.IsDisposed && view.CoreWebView2 != null)
                view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { id, status, body }));
        }

        private void ApplyTheme(bool dark)
        {
            if (IsDisposed || Disposing || view.IsDisposed) return;
            darkTheme = dark;
            if (updateDialog != null && !updateDialog.IsDisposed) updateDialog.ApplyTheme(dark);
            bool system = SystemInformation.HighContrast;
            BackColor = system ? SystemColors.Window : WindowFrame.Surface(dark);
            view.DefaultBackgroundColor = BackColor;
            menu.BackColor = system ? SystemColors.Menu : WindowFrame.Surface(dark);
            menu.ForeColor = system ? SystemColors.MenuText : WindowFrame.TextColor(dark);
            menu.Renderer = system ? (ToolStripRenderer)new ToolStripSystemRenderer() : new ToolStripProfessionalRenderer(new MenuColors(dark));
            foreach (ToolStripMenuItem item in menu.Items)
            {
                item.ForeColor = menu.ForeColor;
                item.DropDown.Renderer = menu.Renderer;
                item.DropDown.BackColor = menu.BackColor;
                item.DropDown.ForeColor = menu.ForeColor;
                foreach (ToolStripItem child in item.DropDownItems) child.ForeColor = menu.ForeColor;
            }
            WindowFrame.Apply(this, dark, ActiveForm == this);
            menu.Invalidate(true);
        }

        private sealed class MenuColors : ProfessionalColorTable
        {
            private readonly Color background, hover, border;

            public MenuColors(bool dark)
            {
                UseSystemColors = false;
                background = WindowFrame.Surface(dark);
                hover = dark ? Color.FromArgb(53, 72, 63) : Color.FromArgb(210, 229, 214);
                border = WindowFrame.Outline(dark);
            }
            public override Color MenuStripGradientBegin => background;
            public override Color MenuStripGradientEnd => background;
            public override Color ToolStripDropDownBackground => background;
            public override Color ImageMarginGradientBegin => background;
            public override Color ImageMarginGradientMiddle => background;
            public override Color ImageMarginGradientEnd => background;
            public override Color MenuItemSelected => hover;
            public override Color MenuItemSelectedGradientBegin => hover;
            public override Color MenuItemSelectedGradientEnd => hover;
            public override Color MenuItemPressedGradientBegin => hover;
            public override Color MenuItemPressedGradientMiddle => hover;
            public override Color MenuItemPressedGradientEnd => hover;
            public override Color MenuItemBorder => border;
            public override Color MenuBorder => border;
            public override Color SeparatorDark => border;
            public override Color SeparatorLight => background;
        }

        private async Task PreviewReadingImport(object id)
        {
            try {
                if (checkingClose || mayClose || IsDisposed) { Reply(id,409,new{message="窗口正在关闭，未打开导入文件。"});return; }
                pendingReadingImport=null;readingImportToken=null;
                string path;
                using(var dialog=new OpenFileDialog {
                    Title="选择知页导出的知识库 HTML",Filter="知页 HTML 文件 (*.html;*.htm)|*.html;*.htm",
                    CheckFileExists=true,Multiselect=false,RestoreDirectory=true
                }) {
                    if(dialog.ShowDialog(this)!=DialogResult.OK){Reply(id,200,new{cancelled=true});return;}
                    path=dialog.FileName;
                }
                var document=await Task.Run(()=>ReadingImport.ReadFile(path));
                var valid=await Task.Run(()=>store.ValidateReadingImport(document));
                if(valid.status!=200){Reply(id,valid.status,valid.body);return;}
                if(checkingClose||mayClose||IsDisposed){Reply(id,409,new{message="窗口正在关闭，未生成导入预览。"});return;}
                pendingReadingImport=document;readingImportToken=Guid.NewGuid().ToString("N");
                Reply(id,200,new{cancelled=false,token=readingImportToken,title=document.title,noteCount=document.notes.Count,
                    folderCount=document.folders.Count,relationCount=document.relations.Count,coverCount=document.covers.Count,
                    bodyImageCount=document.bodyImages?.Count??0,fileName=Path.GetFileName(path)});
            }
            catch(InvalidDataException error){Reply(id,400,new{message=error.Message});}
            catch(DecoderFallbackException){Reply(id,400,new{message="文件文字编码无效，请使用新版知页重新导出。"});}
            catch(Exception error){Reply(id,500,new{message="无法读取导入文件："+error.Message});}
            finally{previewingImport=false;}
        }

        private async Task ExportReading(object id, object body)
        {
            try
            {
                ApiResponse prepared;
                await writes.WaitAsync();
                try { prepared = await Task.Run(() => store.PrepareReadingExport(body)); }
                finally { writes.Release(); }
                if (prepared.status != 200) { Reply(id, prepared.status, prepared.body); return; }
                if (checkingClose || mayClose || IsDisposed) { Reply(id, 409, new { message = "窗口正在关闭，未导出阅读版。" }); return; }
                var snapshot = (FileStore.ReadingSnapshot)prepared.body;
                string target;
                using (var dialog = new SaveFileDialog {
                    Title = "导出知页阅读版", Filter = "HTML 阅读文件 (*.html)|*.html", DefaultExt = "html",
                    AddExtension = true, OverwritePrompt = true, CheckPathExists = true,
                    FileName = "知页阅读版-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".html"
                }) {
                    if (dialog.ShowDialog(this) != DialogResult.OK) { Reply(id, 200, new { cancelled = true }); return; }
                    target = dialog.FileName;
                }
                ReadingExport.ValidateTarget(target, directory);
                // Keep closing/backup behind the output write, but never hold this gate for the dialog.
                await writes.WaitAsync();
                try {
                    if (checkingClose || mayClose || IsDisposed) { Reply(id, 409, new { message = "窗口正在关闭，未导出阅读版。" }); return; }
                    await Task.Run(() => ReadingExport.WriteFile(ReadingExport.Render(snapshot), target, directory));
                    Reply(id, 200, new { cancelled = false, noteCount = snapshot.notes.Count, fileName = Path.GetFileName(target) });
                } finally { writes.Release(); }
            }
            catch (ArgumentException error) { Reply(id, 400, new { message = error.Message }); }
            catch (Exception error) { Reply(id, 500, new { message = "阅读版未导出：" + error.Message }); }
            finally { exportingReading = false; }
        }

        private void StartBackup(object id)
        {
            if (backingUp)
            {
                if (id != null) Reply(id, 409, new { message = "正在备份知识库，请等待备份完成。" });
                return;
            }
            backingUp = true;
            try { BeginInvoke(new Action(async () => await Backup(id))); }
            catch { backingUp = false; throw; }
        }

        private async Task Backup(object id)
        {
            try
            {
                if (checkingClose || mayClose || IsDisposed) throw new InvalidOperationException("窗口正在关闭。");
                string parent;
                using (var dialog = new FolderBrowserDialog { Description = "选择保存位置，知页将在这里创建整库备份文件夹。" })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK)
                    {
                        if (id != null) Reply(id, 200, new { cancelled = true });
                        return;
                    }
                    parent = dialog.SelectedPath;
                }
                await writes.WaitAsync();
                string target;
                try
                {
                    if (checkingClose || mayClose || IsDisposed) throw new InvalidOperationException("窗口正在关闭。");
                    target = await Task.Run(() => CopyBackup(directory, parent));
                }
                finally { writes.Release(); }
                if (id != null) Reply(id, 200, new { cancelled = false, directory = target });
                else if (!IsDisposed && !checkingClose) AppDialog.Show(this, "备份已保存到：\n" + target, "备份完成", darkTheme);
            }
            catch (Exception error)
            {
                string message = "备份未完成：" + error.Message;
                if (id != null) Reply(id, 500, new { message });
                else if (!IsDisposed && !checkingClose) AppDialog.Show(this, message, "备份未完成", darkTheme);
            }
            finally { backingUp = false; }
        }

        internal static string CopyBackup(string source, string parent)
        {
            string sourcePrefix = Path.GetFullPath(source).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string parentPrefix = Path.GetFullPath(parent).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (parentPrefix.StartsWith(sourcePrefix, StringComparison.OrdinalIgnoreCase))
                throw new IOException("请选择知识库以外的文件夹保存备份。");
            string stage = Path.Combine(parent, ".zhiyue-" + Guid.NewGuid().ToString("N") + ".tmp");
            Directory.CreateDirectory(stage);
            try
            {
                foreach (string name in new[] { "workspace.json", "workspace.json.bak", "editor-draft.json" })
                {
                    string original = Path.Combine(source, name);
                    if (File.Exists(original)) File.Copy(original, Path.Combine(stage, name));
                }
                string assets = Path.Combine(stage, "assets");
                Directory.CreateDirectory(assets);
                foreach (string image in Directory.EnumerateFiles(Path.Combine(source, "assets")))
                    File.Copy(image, Path.Combine(assets, Path.GetFileName(image)));

                string stem = Path.Combine(parent, "知页备份-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"));
                string target = stem;
                for (int i = 2; Directory.Exists(target) || File.Exists(target); i++) target = stem + "-" + i;
                Directory.Move(stage, target);
                return target;
            }
            finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            view.Dispose();
            base.OnFormClosed(e);
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (disposing) applicationIcon?.Dispose();
        }
    }
}
