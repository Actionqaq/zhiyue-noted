using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace StudyReviewDesktop
{
    internal sealed class AiReviewDialog : Form
    {
        internal AiProposal Selected { get; private set; }
        internal bool Discard { get; private set; }

        internal AiReviewDialog(List<AiProposal> proposals, bool dark)
        {
            WindowFrame.Bind(this, () => dark);
            Text = "审阅 AI 修改建议 · 知页";
            Font = new Font("Microsoft YaHei UI", 10F);
            BackColor = SystemInformation.HighContrast ? SystemColors.Window : WindowFrame.Surface(dark);
            ForeColor = SystemInformation.HighContrast ? SystemColors.WindowText : WindowFrame.TextColor(dark);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(720, 510);
            MinimumSize = new Size(480, 360);
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = false;
            ShowInTaskbar = false;

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(18), ColumnCount = 1, RowCount = 7 };
            Controls.Add(layout);
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            for (int row = 0; row < layout.RowCount; row++)
                layout.RowStyles.Add(row == 3 || row == 5 ? new RowStyle(SizeType.Percent, 50) : new RowStyle(SizeType.AutoSize));
            var heading = Caption("待审阅建议（" + proposals.Count + "）");
            var choices = new ComboBox
            {
                Dock = DockStyle.Top, DropDownStyle = ComboBoxStyle.DropDownList, AccessibleName = "待审阅建议",
                BackColor = BackColor, ForeColor = ForeColor
            };
            foreach (var proposal in proposals)
            {
                string type = proposal.mode == "append" ? "追加" : proposal.mode == "replace" ? "替换" : "无效建议";
                choices.Items.Add(type + " · #" + proposal.noteId + " " + (proposal.title ?? "").Replace("\r", " ").Replace("\n", " "));
            }
            var beforeLabel = Caption("原文");
            var before = PreviewBox();
            var afterLabel = Caption("拟写入的文本");
            var after = PreviewBox();
            var buttons = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false, Padding = new Padding(0, 8, 0, 0)
            };
            var close = new Button { Text = "关闭", AutoSize = true, DialogResult = DialogResult.Cancel };
            var apply = new Button { Text = "接受并写入", AutoSize = true };
            var discard = new Button { Text = "丢弃建议", AutoSize = true };
            foreach (var button in new[] { close, apply, discard })
            {
                button.FlatStyle = FlatStyle.Flat;
                button.BackColor = BackColor;
                button.ForeColor = ForeColor;
                button.FlatAppearance.BorderColor = SystemInformation.HighContrast ? SystemColors.WindowText : WindowFrame.Outline(dark);
            }
            buttons.Controls.AddRange(new Control[] { close, apply, discard });
            layout.Controls.Add(heading, 0, 0);
            layout.Controls.Add(choices, 0, 1);
            layout.Controls.Add(beforeLabel, 0, 2);
            layout.Controls.Add(before, 0, 3);
            layout.Controls.Add(afterLabel, 0, 4);
            layout.Controls.Add(after, 0, 5);
            layout.Controls.Add(buttons, 0, 6);
            choices.SelectedIndexChanged += (sender, e) =>
            {
                Selected = proposals[choices.SelectedIndex];
                bool append = Selected.mode == "append";
                apply.Enabled = append || Selected.mode == "replace";
                beforeLabel.Text = append ? "追加位置" : "提议替换的原文";
                before.AccessibleName = beforeLabel.Text;
                before.Text = append ? "在已保存的正文末尾另起一行追加。" : DisplayText(Selected.oldText);
                after.AccessibleName = afterLabel.Text;
                after.Text = DisplayText(Selected.newText);
                if (!apply.Enabled) before.Text = "无法读取这条建议。可以关闭窗口保留，也可以丢弃。";
            };
            apply.Click += (sender, e) => DialogResult = DialogResult.OK;
            discard.Click += (sender, e) => { Discard = true; DialogResult = DialogResult.OK; };
            choices.SelectedIndex = 0;
            CancelButton = close;
            AcceptButton = close;
            Shown += (sender, e) => close.Focus();
        }

        private static Label Caption(string text) => new Label
        {
            Text = text, AutoSize = true, UseMnemonic = false, Margin = new Padding(3, 8, 3, 3)
        };

        private TextBox PreviewBox() => new TextBox
        {
            Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
            WordWrap = true, BackColor = BackColor, ForeColor = ForeColor, BorderStyle = BorderStyle.FixedSingle
        };

        // Win32 edit controls use CRLF to display paragraph breaks.
        private static string DisplayText(string text) => (text ?? "").Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
    }
}
