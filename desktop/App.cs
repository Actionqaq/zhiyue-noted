using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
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
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                string directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StudyReviewAssistant", "workspace");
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
        private bool exportingReading;
        private bool previewingImport;
        private bool committingImport;
        private string readingImportToken;
        private ReadingImport.Document pendingReadingImport;

        public WorkspaceWindow(string directory, int debugPort)
        {
            this.directory = Path.GetFullPath(directory);
            this.debugPort = debugPort;
            store = new FileStore(this.directory);
            Text = "学习复习助手";
            ClientSize = new Size(1360, 900);
            MinimumSize = new Size(800, 580);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(249, 249, 247);
            applicationIcon = LoadApplicationIcon();
            Icon = applicationIcon;
            view.Dock = DockStyle.Fill;
            view.DefaultBackgroundColor = BackColor;
            Controls.Add(view);
            var file = new ToolStripMenuItem("文件");
            file.DropDownItems.Add("打开数据文件夹", null, (sender, e) => Process.Start(new ProcessStartInfo(this.directory) { UseShellExecute = true }));
            file.DropDownItems.Add("备份知识库…", null, async (sender, e) => await Backup());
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
            Controls.Add(menu);
            MainMenuStrip = menu;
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
            BackColor = dark ? Color.FromArgb(27, 33, 30) : Color.FromArgb(249, 249, 247);
            view.DefaultBackgroundColor = BackColor;
            menu.BackColor = dark ? Color.FromArgb(32, 40, 37) : SystemColors.Control;
            menu.ForeColor = dark ? Color.FromArgb(232, 239, 235) : SystemColors.ControlText;
            menu.Renderer = dark ? new ToolStripProfessionalRenderer(new DarkMenuColors()) : new ToolStripProfessionalRenderer();
            foreach (ToolStripMenuItem item in menu.Items)
            {
                item.ForeColor = menu.ForeColor;
                item.DropDown.BackColor = menu.BackColor;
                item.DropDown.ForeColor = menu.ForeColor;
                foreach (ToolStripItem child in item.DropDownItems) child.ForeColor = menu.ForeColor;
            }
            if (IsHandleCreated)
            {
                int enabled = dark ? 1 : 0;
                // DWMWA_USE_IMMERSIVE_DARK_MODE uses a Win32 BOOL; an unsupported HRESULT is harmless.
                // https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwmwindowattribute
                const int useImmersiveDarkMode = 20;
                try { DwmSetWindowAttribute(Handle, useImmersiveDarkMode, ref enabled, sizeof(int)); }
                catch (DllNotFoundException) { }
                catch (EntryPointNotFoundException) { }
            }
            menu.Invalidate(true);
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

        private sealed class DarkMenuColors : ProfessionalColorTable
        {
            private readonly Color background = Color.FromArgb(32, 40, 37);
            private readonly Color hover = Color.FromArgb(53, 72, 63);
            private readonly Color border = Color.FromArgb(79, 99, 89);

            public DarkMenuColors() { UseSystemColors = false; }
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

        private async Task Backup()
        {
            using (var dialog = new FolderBrowserDialog { Description = "选择备份保存位置，将创建一个带时间的独立备份文件夹。" })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                string target = Path.Combine(dialog.SelectedPath, "StudyReview-backup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"));
                if (Path.GetFullPath(target).StartsWith(directory.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase))
                {
                    AppDialog.Show(this, "请选择知识库以外的文件夹保存备份。", "选择备份位置", darkTheme); return;
                }
                await writes.WaitAsync();
                try
                {
                    Directory.CreateDirectory(target);
                    foreach (string name in new[] { "workspace.json", "workspace.json.bak", "editor-draft.json" })
                        if (File.Exists(Path.Combine(directory, name))) File.Copy(Path.Combine(directory, name), Path.Combine(target, name));
                    string assets = Path.Combine(directory, "assets");
                    if (Directory.Exists(assets))
                    {
                        Directory.CreateDirectory(Path.Combine(target, "assets"));
                        foreach (string image in Directory.GetFiles(assets)) File.Copy(image, Path.Combine(target, "assets", Path.GetFileName(image)));
                    }
                    AppDialog.Show(this, "备份已保存到：\n" + target, "备份完成", darkTheme);
                }
                catch (Exception error) { AppDialog.Show(this, "备份未完成：" + error.Message, "备份未完成", darkTheme); }
                finally { writes.Release(); }
            }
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
