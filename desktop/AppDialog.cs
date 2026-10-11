using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace StudyReviewDesktop
{
    // Shared by browser confirmations and native application notices.
    internal sealed class AppDialog : Form
    {
        private readonly bool dark;
        private readonly TextBox input;

        internal string InputText => input?.Text ?? "";

        internal AppDialog(string title, string message, bool dark, bool canCancel, string acceptText = "确定", string defaultText = null)
        {
            this.dark = dark;
            Text = title + " · 知页";
            Font = new Font("Microsoft YaHei UI", 10F);
            AutoScaleMode = AutoScaleMode.Dpi;
            BackColor = ColorTranslator.FromHtml(dark ? "#1c2520" : "#ffffff");
            ForeColor = ColorTranslator.FromHtml(dark ? "#dce9df" : "#293b30");
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterParent;
            Padding = new Padding(28);

            const int width = 500;
            var content = new Label
            {
                Text = message, AutoSize = true, UseMnemonic = false, Font = Font,
                MaximumSize = new Size(width - SystemInformation.VerticalScrollBarWidth - 6, 0),
                BackColor = BackColor, ForeColor = ForeColor, Location = Point.Empty,
                TabStop = false, AccessibleName = "提示内容"
            };
            // Measure the same control that renders the text, including its real line spacing.
            int textHeight = Math.Max(65, Math.Min(300, content.GetPreferredSize(content.MaximumSize).Height + 4));
            ClientSize = new Size(width + 56, 56 + 44 + textHeight + (defaultText == null ? 0 : 48) + 66);

            var heading = new Label
            {
                Text = title, AutoSize = false, Location = new Point(28, 24), Size = new Size(width, 32),
                Font = new Font(Font.FontFamily, 15F, FontStyle.Bold), ForeColor = ForeColor
            };
            Controls.Add(heading);
            var contentPanel = new Panel
            {
                AutoScroll = true, BackColor = BackColor,
                Location = new Point(28, 76), Size = new Size(width, textHeight),
                TabStop = false
            };
            contentPanel.Controls.Add(content);
            Controls.Add(contentPanel);
            if (defaultText != null)
            {
                input = new TextBox
                {
                    Text = defaultText, Location = new Point(28, 76 + textHeight + 8), Width = width,
                    BackColor = ColorTranslator.FromHtml(dark ? "#243129" : "#f7faf4"), ForeColor = ForeColor,
                    BorderStyle = BorderStyle.FixedSingle, AccessibleName = "输入内容", TabIndex = 0
                };
                Controls.Add(input);
            }

            var actions = new FlowLayoutPanel
            {
                FlowDirection = FlowDirection.RightToLeft, WrapContents = false,
                Location = new Point(28, ClientSize.Height - 66), Size = new Size(width, 40)
            };
            var accept = new ThemeButton(acceptText, dark, true)
            {
                DialogResult = DialogResult.OK, TabIndex = 2, Margin = new Padding(10, 0, 0, 0)
            };
            actions.Controls.Add(accept);
            AcceptButton = accept;
            ThemeButton cancel = null;
            if (canCancel)
            {
                cancel = new ThemeButton("取消", dark, false) { DialogResult = DialogResult.Cancel, TabIndex = 1, Margin = Padding.Empty };
                actions.Controls.Add(cancel);
                CancelButton = cancel;
            }
            else CancelButton = accept;
            Controls.Add(actions);
            // Enter without deliberately changing focus must not confirm a destructive action.
            if (canCancel && defaultText == null) AcceptButton = cancel;
            Shown += (sender, e) =>
            {
                if (input != null) { input.Focus(); input.SelectAll(); }
                else if (cancel != null) cancel.Focus();
                else accept.Focus();
            };
        }

        internal static DialogResult Show(IWin32Window owner, string message, string title, bool dark = false, bool canCancel = false, string acceptText = "确定")
        {
            using (var dialog = new AppDialog(title, message, dark, canCancel, acceptText))
            {
                if (owner == null) dialog.StartPosition = FormStartPosition.CenterScreen;
                return owner == null ? dialog.ShowDialog() : dialog.ShowDialog(owner);
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int enabled = dark ? 1 : 0;
            try { DwmSetWindowAttribute(Handle, 20, ref enabled, sizeof(int)); }
            catch (DllNotFoundException) { }
            catch (EntryPointNotFoundException) { }
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

        private sealed class ThemeButton : Button
        {
            private readonly Color normal;
            private readonly Color hover;
            private readonly Color focus;
            private bool hovered;
            private bool pressed;

            internal ThemeButton(string text, bool dark, bool primary)
            {
                Text = text;
                Size = new Size(Math.Max(88, TextRenderer.MeasureText(text, SystemFonts.MessageBoxFont).Width + 32), 38);
                FlatStyle = FlatStyle.Flat;
                FlatAppearance.BorderSize = 0;
                normal = ColorTranslator.FromHtml(primary ? (dark ? "#88c99b" : "#245138") : (dark ? "#2c4734" : "#d6e7d7"));
                hover = ColorTranslator.FromHtml(primary ? (dark ? "#afe1bc" : "#123b25") : (dark ? "#3c6244" : "#b9d6c0"));
                focus = ColorTranslator.FromHtml(dark ? "#a2dcaf" : "#43865b");
                ForeColor = ColorTranslator.FromHtml(primary ? (dark ? "#122d1b" : "#ffffff") : (dark ? "#b2e4bf" : "#245c3b"));
                BackColor = normal;
                Cursor = Cursors.Hand;
                SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
            }

            protected override void OnMouseEnter(EventArgs e) { hovered = true; Invalidate(); base.OnMouseEnter(e); }
            protected override void OnMouseLeave(EventArgs e) { hovered = false; pressed = false; Invalidate(); base.OnMouseLeave(e); }
            protected override void OnMouseDown(MouseEventArgs e) { pressed = true; Invalidate(); base.OnMouseDown(e); }
            protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }
            protected override void OnPaint(PaintEventArgs e)
            {
                e.Graphics.Clear(Parent.BackColor);
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                var bounds = new Rectangle(1, 1, Width - 3, Height - 3);
                if (pressed) bounds.Inflate(-1, -1);
                using (var path = new GraphicsPath())
                {
                    const int diameter = 12;
                    path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
                    path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
                    path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
                    path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
                    path.CloseFigure();
                    using (var brush = new SolidBrush(hovered || pressed ? hover : normal)) e.Graphics.FillPath(brush, path);
                    if (Focused) using (var pen = new Pen(focus, 2)) e.Graphics.DrawPath(pen, path);
                }
                TextRenderer.DrawText(e.Graphics, Text, Font, bounds, ForeColor, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }
        }
    }
}
