using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Threading.Tasks;
using System.Threading;
using System.Windows.Forms;

namespace StudyReviewDesktop
{
    internal sealed class UpdateDialog : Form
    {
        private static readonly HttpClient Client = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false, UseCookies = false
        }) { Timeout = TimeSpan.FromSeconds(10), MaxResponseContentBufferSize = 512 * 1024 };

        private readonly Version current = typeof(UpdateDialog).Assembly.GetName().Version;
        private readonly CancellationTokenSource request = new CancellationTokenSource();
        private readonly Label status = new Label();
        private readonly LinkLabel releases = new LinkLabel();
        private readonly Button close = new Button();
        private readonly Button download = new Button();
        private readonly CheckBox automatic = new CheckBox();
        private readonly string preference;
        private readonly Action<byte[], UpdateCheck.Package> install;
        private UpdateCheck.Package package;
        private bool dark;
        private static readonly HttpClient Downloads = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false, UseCookies = false
        }) { Timeout = TimeSpan.FromMinutes(2), MaxResponseContentBufferSize = UpdateCheck.DownloadLimit };

        internal static async Task<Version> CheckOnStartup(string setting)
        {
            if (!File.Exists(setting)) return null;
            var current = typeof(UpdateDialog).Assembly.GetName().Version;
            if (File.GetLastWriteTimeUtc(setting) > DateTime.UtcNow.AddDays(-1)
                && Version.TryParse(File.ReadAllText(setting), out var cached))
                return cached > current ? cached : null;
            var release = await UpdateCheck.LatestAsync(Client, current, CancellationToken.None);
            if (!File.Exists(setting)) return null;
            File.WriteAllText(setting, (release.Newer ?? current).ToString());
            return release.Newer;
        }

        internal UpdateDialog(bool darkTheme, string preference, Action<byte[], UpdateCheck.Package> install)
        {
            this.preference = preference;
            this.install = install;
            Text = "检查更新 · 知页";
            Font = new Font("Microsoft YaHei UI", 10F);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MinimizeBox = MaximizeBox = ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterParent;
            Padding = new Padding(24);
            WindowFrame.Bind(this, () => dark);

            var layout = new FlowLayoutPanel
            {
                FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink, Dock = DockStyle.Fill
            };
            layout.Controls.Add(new Label
            {
                Text = "知页  v" + current.ToString(3), Font = new Font(Font.FontFamily, 15F, FontStyle.Bold),
                AutoSize = true, Margin = new Padding(0, 0, 0, 12), AccessibleName = "当前知页版本"
            });
            status.Text = "正在向 GitHub 查询最新正式版…";
            status.AutoSize = true;
            status.UseMnemonic = false;
            status.MinimumSize = new Size(430, 0);
            status.MaximumSize = new Size(430, 0);
            status.Margin = new Padding(0, 0, 0, 16);
            layout.Controls.Add(status);
            download.AutoSize = true;
            download.MinimumSize = new Size(140, 38);
            download.Margin = new Padding(0, 0, 0, 12);
            download.FlatStyle = FlatStyle.Flat;
            download.Visible = false;
            download.Click += async (sender, e) => await DownloadUpdate();
            layout.Controls.Add(download);
            automatic.Text = "启动时自动检查正式版（每天最多一次，仅提醒）";
            automatic.AutoSize = true;
            automatic.Margin = new Padding(0, 0, 0, 14);
            automatic.Checked = File.Exists(preference);
            automatic.Click += (sender, e) =>
            {
                try
                {
                    if (automatic.Checked) File.WriteAllText(preference, "");
                    else File.Delete(preference);
                }
                catch (Exception)
                {
                    automatic.Checked = File.Exists(preference);
                    status.Text = "无法保存更新偏好，仍可手动检查。";
                }
            };
            layout.Controls.Add(automatic);
            releases.Text = "在浏览器中打开 GitHub 发布页";
            releases.AutoSize = true;
            releases.Margin = new Padding(0, 0, 0, 16);
            releases.LinkClicked += (sender, args) =>
            {
                try { Process.Start(new ProcessStartInfo(UpdateCheck.ReleasesPage) { UseShellExecute = true }); }
                catch (Exception) { status.Text = "未能打开默认浏览器。发布页地址为\n" + UpdateCheck.ReleasesPage; }
            };
            layout.Controls.Add(releases);
            close.Text = "关闭";
            close.Size = new Size(88, 36);
            close.Anchor = AnchorStyles.Right;
            close.FlatStyle = FlatStyle.Flat;
            close.Click += (sender, args) => Close();
            layout.Controls.Add(close);
            CancelButton = close;
            Controls.Add(layout);
            ApplyTheme(darkTheme);
            SystemColorsChanged += (sender, args) => ApplyTheme(dark);
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            CenterToParent();
            var token = request.Token;
            try
            {
                var release = await UpdateCheck.LatestAsync(Client, current, token);
                if (token.IsCancellationRequested) return;
                status.Text = release.Message;
                if (release.Newer != null)
                {
                    bool installed = File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "zhiyue-install.ini"));
                    package = installed ? release.Installer : release.Archive;
                    if (package == null) status.Text += "\n\n未找到可校验的更新包，请前往发布页查看。";
                    else
                    {
                        download.Text = installed ? "下载并校验安装包" : "下载并校验便携版 ZIP";
                        download.Visible = true;
                    }
                }
                CenterToParent();
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
            catch (Exception)
            {
                if (!token.IsCancellationRequested) status.Text = "本次检查未完成。可在浏览器中查看发布页。";
            }
        }

        private async Task DownloadUpdate()
        {
            if (package == null || !download.Enabled) return;
            download.Enabled = false;
            var token = request.Token;
            try
            {
                status.Text = "正在从 GitHub 下载并校验更新包…\n关闭此窗口可以取消。";
                byte[] bytes = await UpdateCheck.DownloadAsync(Downloads, package, token);
                if (token.IsCancellationRequested) return;
                if (package.Name == UpdateCheck.Portable)
                {
                    using (var save = new SaveFileDialog { FileName = package.Name, Filter = "便携版 ZIP|*.zip", DefaultExt = "zip", OverwritePrompt = false })
                    {
                        do
                        {
                            if (save.ShowDialog(this) != DialogResult.OK) { status.Text = "已取消保存。"; return; }
                            if (!File.Exists(save.FileName) && string.Equals(Path.GetExtension(save.FileName), ".zip", StringComparison.OrdinalIgnoreCase)) break;
                            AppDialog.Show(this, "请选择未被占用的新 ZIP 文件名，已有文件将保留。", "更换文件名", dark);
                        } while (true);
                        UpdateCheck.SavePackage(package, bytes, save.FileName);
                    }
                    status.Text = "便携版已校验并保存。退出知页后，请解压到新文件夹，再打开其中的 StudyReview.exe。";
                    download.Visible = false;
                    return;
                }
                status.Text = "安装包已通过 SHA-256 校验。";
                if (AppDialog.Show(this, "已核对 GitHub 正式版的 SHA-256。知页安装包尚无发布者数字签名。\n\n建议先备份。请关闭其他知页窗口和正在连接知页的 AI 客户端，避免安装时占用文件。\n\n退出知页并运行安装程序吗？安装前还会要求确认。", "更新知页", dark, true, "退出并更新") != DialogResult.OK) return;
                install(bytes, package);
            }
            catch (InvalidDataException error) { if (!token.IsCancellationRequested) status.Text = error.Message; }
            catch (OperationCanceledException) { if (!token.IsCancellationRequested) status.Text = "下载超时，请稍后重试。"; }
            catch (IOException) { if (!token.IsCancellationRequested) status.Text = "保存失败。请确认空间充足并选择未被占用的新文件名。"; }
            catch (Exception) { if (!token.IsCancellationRequested) status.Text = "本次下载未完成。可以重试或前往发布页。"; }
            finally { if (!IsDisposed) download.Enabled = true; }
        }

        internal void ApplyTheme(bool darkTheme)
        {
            dark = darkTheme;
            bool system = SystemInformation.HighContrast;
            BackColor = system ? SystemColors.Window : WindowFrame.Surface(dark);
            ForeColor = system ? SystemColors.WindowText : WindowFrame.TextColor(dark);
            releases.LinkColor = system ? SystemColors.HotTrack : (dark ? Color.FromArgb(160, 218, 175) : Color.FromArgb(36, 81, 56));
            releases.ActiveLinkColor = releases.LinkColor;
            close.FlatAppearance.BorderColor = system ? SystemColors.WindowText : WindowFrame.Outline(dark);
            close.BackColor = BackColor;
            download.BackColor = releases.LinkColor;
            download.ForeColor = BackColor;
            download.FlatAppearance.BorderSize = 0;
            WindowFrame.Apply(this, dark, ActiveForm == this);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !IsDisposed) { request.Cancel(); request.Dispose(); }
            base.Dispose(disposing);
        }
    }
}
