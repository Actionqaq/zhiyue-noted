using System;
using System.Diagnostics;
using System.Drawing;
using System.Net.Http;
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
        private bool dark;

        internal UpdateDialog(bool darkTheme)
        {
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
                string message = await UpdateCheck.LatestAsync(Client, current, token);
                if (!token.IsCancellationRequested) status.Text = message;
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
            catch (Exception)
            {
                if (!token.IsCancellationRequested) status.Text = "本次检查未完成。可在浏览器中查看发布页。";
            }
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
            WindowFrame.Apply(this, dark, ActiveForm == this);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !IsDisposed) { request.Cancel(); request.Dispose(); }
            base.Dispose(disposing);
        }
    }
}
