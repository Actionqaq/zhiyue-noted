using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;

namespace StudyReviewDesktop
{
    internal sealed class AiReviewDialog : Form
    {
        internal AiProposal[] Selected { get; private set; }
        internal bool Discard { get; private set; }

        internal AiReviewDialog(List<AiProposal> proposals, FileStore store, bool dark)
        {
            WindowFrame.Bind(this, () => dark);
            Text = "审阅 AI 修改建议 · 知页";
            Font = new Font("Microsoft YaHei UI", 10F);
            BackColor = SystemInformation.HighContrast ? SystemColors.Window : WindowFrame.Surface(dark);
            ForeColor = SystemInformation.HighContrast ? SystemColors.WindowText : WindowFrame.TextColor(dark);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(790, 530);
            MinimumSize = new Size(620, 440);
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = false;
            ShowInTaskbar = false;

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(18), ColumnCount = 2, RowCount = 7 };
            Controls.Add(layout);
            for (int i = 0; i < 2; i++) layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            for (int row = 0; row < layout.RowCount; row++)
                layout.RowStyles.Add(row == 2 || row == 4 ? new RowStyle(SizeType.Percent, row == 2 ? 42 : 58) : new RowStyle(SizeType.AutoSize));
            void FullRow(Control control, int row) {
                layout.Controls.Add(control, 0, row);
                layout.SetColumnSpan(control, 2);
            }
            var groups = proposals.GroupBy(p => new { p.noteId, p.revision }).Select(g => g.ToArray()).ToArray();
            FullRow(Caption("共 " + proposals.Count + " 条建议，按笔记和版本分组。勾选同组建议可一次写入。"), 0);
            var choices = new ComboBox {
                Dock = DockStyle.Top, DropDownStyle = ComboBoxStyle.DropDownList, AccessibleName = "笔记和版本",
                BackColor = BackColor, ForeColor = ForeColor
            };
            FullRow(choices, 1);
            foreach (var group in groups) {
                var first = group[0];
                string revision = first.revision?.Length >= 8 ? "版本 " + first.revision.Substring(0, 8) : "未知版本";
                choices.Items.Add("#" + first.noteId + "  ·  " + revision + "  ·  " + group.Length + " 条  ·  " + Brief(first.title));
            }
            var list = new CheckedListBox {
                Dock = DockStyle.Fill, IntegralHeight = false, CheckOnClick = true, AccessibleName = "勾选建议并预览",
                BackColor = BackColor, ForeColor = ForeColor, BorderStyle = BorderStyle.FixedSingle
            };
            FullRow(list, 2);
            var beforeLabel = Caption("原文");
            var before = PreviewBox("原文");
            var after = PreviewBox("建议内容");
            layout.Controls.Add(beforeLabel, 0, 3);
            layout.Controls.Add(Caption("建议内容"), 1, 3);
            layout.Controls.Add(before, 0, 4);
            layout.Controls.Add(after, 1, 4);
            var status = Caption("");
            status.Dock = DockStyle.Fill;
            FullRow(status, 5);
            var buttons = new FlowLayoutPanel {
                Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false, Padding = new Padding(0, 8, 0, 0)
            };
            var close = new Button { Text = "关闭", AutoSize = true, DialogResult = DialogResult.Cancel };
            var apply = new Button { Text = "写入勾选项", AutoSize = true };
            var discard = new Button { Text = "丢弃勾选项", AutoSize = true };
            var all = new Button { Text = "全选本组", AutoSize = true };
            foreach (var button in new[] { close, apply, discard, all }) {
                button.FlatStyle = FlatStyle.Flat;
                button.BackColor = BackColor;
                button.ForeColor = ForeColor;
                button.FlatAppearance.BorderColor = SystemInformation.HighContrast ? SystemColors.WindowText : WindowFrame.Outline(dark);
                buttons.Controls.Add(button);
            }
            FullRow(buttons, 6);

            AiProposal[] current = null;
            FileStore.Note note = null;
            string conflict = null;
            bool loading = false;
            void UpdateState(ItemCheckEventArgs change = null)
            {
                // ItemCheck fires just before CheckedIndices changes.
                Selected = current.Where((p, i) => change?.Index == i ? change.NewValue == CheckState.Checked : list.GetItemChecked(i)).ToArray();
                discard.Enabled = Selected.Length > 0;
                all.Text = Selected.Length == current.Length ? "取消全选" : "全选本组";
                apply.Enabled = false;
                if (conflict != null) { status.Text = conflict; return; }
                try {
                    AiNotes.Plan(note, Selected);
                    apply.Enabled = true;
                    status.Text = "已选 " + Selected.Length + " 条。" + (Selected.Length < current.Length
                        ? "写入后本组未选建议将过期，仍可查看和丢弃。" : "多条追加将按列表顺序写到文末。");
                } catch (InvalidDataException error) { status.Text = error.Message; }
            }
            choices.SelectedIndexChanged += (sender, e) => {
                loading = true;
                current = groups[choices.SelectedIndex];
                note = store.SavedAiNote(current[0].noteId);
                conflict = current[0].mode == "invalid" ? "建议文件损坏，只能丢弃。"
                    : note == null ? "这篇笔记已删除，无法写入。"
                    : AiNotes.Revision(note) != current[0].revision ? "此版本已过期，请让 AI 重读笔记。仍可查看和丢弃旧建议。" : null;
                list.Items.Clear();
                foreach (var item in current) {
                    string summary = item.mode == "append" ? "追加    " + Brief(item.newText)
                        : item.mode == "replace" ? "替换    " + Brief(item.oldText) + "  →  " + Brief(item.newText) : "无法读取";
                    list.Items.Add((list.Items.Count + 1) + ".  " + summary);
                }
                list.SelectedIndex = 0;
                loading = false;
                UpdateState();
            };
            list.SelectedIndexChanged += (sender, e) => {
                if (list.SelectedIndex < 0) return;
                var item = current[list.SelectedIndex];
                bool append = item.mode == "append";
                beforeLabel.Text = append ? "追加位置" : "原文";
                before.Text = append ? "在已保存的正文末尾另起一行追加。" : DisplayText(item.oldText);
                after.Text = DisplayText(item.newText);
            };
            list.ItemCheck += (sender, e) => { if (!loading) UpdateState(e); };
            all.Click += (sender, e) => {
                loading = true;
                bool select = Selected.Length != current.Length;
                for (int i = 0; i < current.Length; i++) list.SetItemChecked(i, select);
                loading = false;
                UpdateState();
            };
            apply.Click += (sender, e) => DialogResult = DialogResult.OK;
            discard.Click += (sender, e) => { Discard = true; DialogResult = DialogResult.OK; };
            choices.SelectedIndex = 0;
            CancelButton = close;
            AcceptButton = close;
            Shown += (sender, e) => list.Focus();
        }

        static Label Caption(string text) => new Label {
            Text = text, AutoSize = true, UseMnemonic = false, Margin = new Padding(3, 8, 3, 3)
        };

        TextBox PreviewBox(string name) => new TextBox {
            AccessibleName = name, Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
            WordWrap = true, BackColor = BackColor, ForeColor = ForeColor, BorderStyle = BorderStyle.FixedSingle
        };

        static string Brief(string text)
        {
            text = (text ?? "").Replace('\r', ' ').Replace('\n', ' ');
            if (text.Length <= 36) return text;
            return text.Substring(0, char.IsHighSurrogate(text[35]) ? 35 : 36) + "…";
        }

        static string DisplayText(string text) => (text ?? "").Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
    }
}
