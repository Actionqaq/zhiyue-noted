using System;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace StudyReviewDesktop
{
    internal sealed class AiAssistantDialog : Form
    {
        internal AiProposal Suggestion { get; private set; }

        internal AiAssistantDialog(AiAssistant session, FileStore.Note note, bool dark)
        {
            WindowFrame.Bind(this, () => dark);
            Text = "当前笔记助手 · 知页";
            Font = new Font("Microsoft YaHei UI", 10F);
            AutoScaleMode = AutoScaleMode.Dpi;
            BackColor = SystemInformation.HighContrast ? SystemColors.Window : WindowFrame.Surface(dark);
            ForeColor = SystemInformation.HighContrast ? SystemColors.WindowText : WindowFrame.TextColor(dark);
            StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(800, 590);
            MinimumSize = new Size(670, 510);
            MinimizeBox = false;
            ShowInTaskbar = false;
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(18), ColumnCount = 2, RowCount = 10 };
            Controls.Add(layout);
            for (int i = 0; i < 2; i++) layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            for (int row = 0; row < layout.RowCount; row++)
                layout.RowStyles.Add(row == 7 ? new RowStyle(SizeType.Percent, 100) : new RowStyle(SizeType.AutoSize));
            void FullRow(Control control, int row) {
                layout.Controls.Add(control, 0, row);
                layout.SetColumnSpan(control, 2);
            }
            Label LabelFor(string text) => new Label { Text = text, UseMnemonic = false, AutoSize = true, Margin = new Padding(3, 7, 3, 4) };
            TextBox Field(string name, string value, bool preview = false) => new TextBox {
                AccessibleName = name, Text = value, Dock = DockStyle.Fill, BackColor = BackColor, ForeColor = ForeColor,
                BorderStyle = BorderStyle.FixedSingle, Multiline = preview, ReadOnly = preview,
                ScrollBars = preview ? ScrollBars.Vertical : ScrollBars.None
            };
            var endpoint = Field("完整接口地址", session.Endpoint);
            var model = Field("模型名称", session.Model);
            var key = Field("API 密钥", session.Key);
            key.UseSystemPasswordChar = true;
            FullRow(LabelFor("Chat Completions 完整地址，例如 https://example.com/v1/chat/completions"), 0);
            FullRow(endpoint, 1);
            layout.Controls.Add(LabelFor("模型名称"), 0, 2);
            layout.Controls.Add(LabelFor("API 密钥（按需填写，仅本次运行保留）"), 1, 2);
            layout.Controls.Add(model, 0, 3);
            layout.Controls.Add(key, 1, 3);
            var tasks = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Padding = new Padding(0, 6, 0, 0) };
            tasks.Controls.Add(LabelFor("任务"));
            var prompt = Field("任务", "用三到五条简明要点总结这篇笔记，保留关键条件和易错点。");
            prompt.Multiline = true;
            prompt.Height = 54;
            prompt.ScrollBars = ScrollBars.Vertical;
            void Preset(string title, string value) {
                var button = ActionButton(title, dark);
                button.Click += (sender, e) => { prompt.Text = value; prompt.Focus(); };
                tasks.Controls.Add(button);
            }
            Preset("提炼要点", prompt.Text);
            Preset("出复习题", "根据这篇笔记出三道能检验理解的复习题，先集中列题，再给简短参考答案。");
            Preset("自由提问", "");
            FullRow(tasks, 4);
            FullRow(prompt, 5);
            layout.Controls.Add(LabelFor("将发送的笔记（已保存的标题与正文）"), 0, 6);
            layout.Controls.Add(LabelFor("回答预览（可复制，确认后才写入）"), 1, 6);
            var original = Field("将发送的笔记", DisplayText(note.question + "\n\n" + note.answer), true);
            var result = Field("回答预览", "", true);
            layout.Controls.Add(original, 0, 7);
            layout.Controls.Add(result, 1, 7);
            var status = LabelFor("仅将左侧笔记和任务发送到所填服务。图片以文字占位，服务方可能收费。");
            status.Dock = DockStyle.Fill;
            FullRow(status, 8);
            var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft, AutoSize = true };
            var close = ActionButton("关闭", dark);
            close.DialogResult = DialogResult.Cancel;
            var apply = ActionButton("确认追加到文末", dark);
            apply.Enabled = false;
            var send = ActionButton("发送当前笔记", dark);
            var forget = ActionButton("清除密钥", dark);
            buttons.Controls.AddRange(new Control[] { close, apply, send, forget });
            FullRow(buttons, 9);
            CancelButton = close;
            endpoint.TextChanged += (sender, e) => { key.Clear(); session.Key = ""; };
            forget.Click += (sender, e) => { key.Clear(); session.Key = ""; };
            apply.Click += (sender, e) => DialogResult = DialogResult.OK;
            CancellationTokenSource pending = null;
            FormClosing += (sender, e) => pending?.Cancel();
            send.Click += async (sender, e) => {
                if (pending != null) { pending.Cancel(); return; }
                session.Endpoint = endpoint.Text.Trim();
                session.Model = model.Text.Trim();
                session.Key = key.Text.Trim();
                var inputs = new Control[] { endpoint, model, key, prompt, tasks, forget };
                foreach (var input in inputs) input.Enabled = false;
                apply.Enabled = false;
                result.Clear();
                send.Text = "停止请求";
                status.Text = "正在等待回答。停止请求无法撤回已发送的笔记。";
                using (var cancel = new CancellationTokenSource()) {
                    pending = cancel;
                    try {
                        string answer;
                        using (var client = AiAssistant.CreateClient())
                            answer = await session.AskAsync(client, note, prompt.Text.Trim(), cancel.Token);
                        if (IsDisposed || !Visible || cancel.IsCancellationRequested) return;
                        result.Text = DisplayText(answer);
                        var revision = AiNotes.Revision(note);
                        AiNotes.ValidateEdit(note, revision, "append", "", answer);
                        Suggestion = new AiProposal { noteId = note.id, revision = revision, mode = "append", oldText = "", newText = answer };
                        status.Text = "请核对回答。确认后会在这篇笔记末尾另起一段，关闭则保留原文。";
                        apply.Enabled = true;
                    } catch (Exception error) {
                        if (IsDisposed || !Visible) return;
                        status.Text = cancel.IsCancellationRequested ? "请求已停止。" : error is OperationCanceledException ? "等待回答超时，请稍后再试。"
                            : error is InvalidDataException ? error.Message : "请求失败，请检查网络、接口地址或密钥格式。";
                    } finally {
                        pending = null;
                        if (!IsDisposed && Visible) {
                            send.Text = "发送当前笔记";
                            foreach (var input in inputs) input.Enabled = true;
                        }
                    }
                }
            };
        }

        Button ActionButton(string text, bool dark)
        {
            var button = new Button { Text = text, AutoSize = true, FlatStyle = FlatStyle.Flat, BackColor = BackColor, ForeColor = ForeColor };
            button.FlatAppearance.BorderColor = SystemInformation.HighContrast ? SystemColors.WindowText : WindowFrame.Outline(dark);
            return button;
        }

        static string DisplayText(string text) => text.Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
    }
}
