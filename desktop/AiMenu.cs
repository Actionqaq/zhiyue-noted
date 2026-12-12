using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace StudyReviewDesktop
{
    internal sealed partial class WorkspaceWindow
    {
        private readonly AiAssistant assistant = new AiAssistant();

        private ToolStripMenuItem CreateAiMenu()
        {
            var ai = new ToolStripMenuItem("AI");
            var review = new ToolStripMenuItem("审阅修改建议…");
            ai.DropDownItems.Add("当前笔记助手…", null, async (sender, e) => await AskAboutCurrentNote());
            ai.DropDownItems.Add(review);
            ai.DropDownItems.Add(new ToolStripSeparator());
            var external = new ToolStripMenuItem("外部 AI 接入");
            ai.DropDownItems.Add(external);
            var off = new ToolStripMenuItem("关闭接入");
            var read = new ToolStripMenuItem("全库只读");
            var propose = new ToolStripMenuItem("全库可读，可提交建议");
            external.DropDownItems.AddRange(new ToolStripItem[] { off, read, propose });

            void RefreshState()
            {
                if (IsDisposed || mayClose) return;
                try {
                    var access = AiWorkspace.Access(directory);
                    off.Checked = access == AiAccess.Off;
                    read.Checked = access == AiAccess.ReadOnly;
                    propose.Checked = access == AiAccess.Propose;
                    string scope = off.Checked ? "外部已关" : read.Checked ? "全库只读" : "全库可提议";
                    int count = AiWorkspace.PendingCount(directory);
                    ai.Text = "AI · " + scope + " · 待审 " + count;
                    review.Text = "审阅修改建议（" + count + "）…";
                } catch {
                    ai.Text = "AI · 状态未知";
                    review.Text = "审阅修改建议…";
                    off.Checked = read.Checked = propose.Checked = false;
                }
            }
            void SetAccess(AiAccess access)
            {
                if (access != AiAccess.Off) {
                    string consent = access == AiAccess.ReadOnly ? "只允许搜索和读取，不能提交建议。"
                        : "还可提交修改建议。你在知页勾选并确认后，修改才会写入笔记。";
                    if (AppDialog.Show(this, "本机配置的外部 AI 客户端可读取当前知识库全部已保存笔记的标题、分类和正文，可能将这些内容发送给模型服务方。草稿和图片文件不开放。\n\n"
                        + consent + "\n\n当前知识库\n" + directory, "允许外部 AI 接入", darkTheme, true,
                        access == AiAccess.ReadOnly ? "允许只读" : "允许提议") != DialogResult.OK) return;
                }
                AiWorkspace.SetAccess(directory, access);
                RefreshState();
                AppDialog.Show(this, access == AiAccess.Off ? "后续外部 AI 调用已停用，已有建议仍可审阅。"
                    : "权限已更新。首次使用请选择「AI → 连接 Codex」，其他客户端可复制 MCP 配置。已连接的客户端可重新打开会话以刷新工具列表。",
                    "外部 AI 接入", darkTheme);
            }
            off.Click += (sender, e) => RunAiMenuAction(() => SetAccess(AiAccess.Off));
            read.Click += (sender, e) => RunAiMenuAction(() => SetAccess(AiAccess.ReadOnly));
            propose.Click += (sender, e) => RunAiMenuAction(() => SetAccess(AiAccess.Propose));
            review.Click += async (sender, e) => { await ReviewAiSuggestions(); RefreshState(); };
            var connect = new ToolStripMenuItem("连接 Codex…");
            ai.DropDownItems.Add(connect);
            connect.Click += async (sender, e) => {
                if (!connect.Enabled || checkingClose || mayClose || IsDisposed) return;
                connect.Enabled = false;
                try { await ConnectCodex(); }
                finally { if (!IsDisposed) connect.Enabled = true; }
            };
            ai.DropDownItems.Add("复制 Codex 接入命令", null, (sender, e) => RunAiMenuAction(() => {
                string command = "codex mcp add zhiyue -- " + PowerShellLiteral(Application.ExecutablePath) + " --mcp --data-dir " + PowerShellLiteral(directory);
                Clipboard.SetText(command);
                AppDialog.Show(this, "已复制当前知识库的接入命令。手动执行可能替换同名配置。请确认没有名为 zhiyue 的服务后，在 PowerShell 中运行，再打开新的 Codex 会话。\n\n请在「AI → 外部 AI 接入」中选择权限。", "已复制 Codex 命令", darkTheme);
            }));
            ai.DropDownItems.Add("复制 MCP 客户端配置", null, (sender, e) => RunAiMenuAction(() => {
                var config = new { mcpServers = new { zhiyue = new { command = Application.ExecutablePath, args = new[] { "--mcp", "--data-dir", directory } } } };
                Clipboard.SetText(json.Serialize(config));
                AppDialog.Show(this, "已复制 JSON 配置。将 mcpServers 中的 zhiyue 条目加入客户端的 MCP 配置，使用标准输入输出（stdio）。\n\n请在「AI → 外部 AI 接入」中选择权限。", "已复制 MCP 配置", darkTheme);
            }));
            ai.DropDownItems.Add("如何接入和验证…", null, (sender, e) => AppDialog.Show(this,
                "只想处理一篇笔记时，选择「当前笔记助手」，无需开放全库。\n\n1. 在「外部 AI 接入」选择权限，建议先用全库只读。\n2. 选择「连接 Codex」并核对路径。其他客户端复制 MCP 配置，添加 zhiyue 服务。\n3. 新开客户端会话，试问“请在知页搜索二分查找”。\n4. 需要修改时允许提交建议，再到「审阅修改建议」核对。可随时关闭接入。\n\n当前知识库\n" + directory,
                "使用外部 AI", darkTheme));
            ai.DropDownOpening += (sender, e) => RefreshState();
            Activated += (sender, e) => RefreshState();
            var timer = new Timer { Interval = 5000 };
            timer.Tick += (sender, e) => RefreshState();
            Disposed += (sender, e) => timer.Dispose();
            timer.Start();
            RefreshState();
            return ai;
        }

        private async Task ConnectCodex()
        {
            const string fallback = "\n\n也可在 AI 菜单选择「复制 Codex 接入命令」，检查现有配置后手动接入。";
            try {
                var executable = AiCodex.FindExecutable();
                if (executable == null) throw new InvalidDataException("未在系统搜索路径中找到 codex.exe。");
                var access = AiWorkspace.Access(directory);
                string scope = access == AiAccess.Off ? "关闭，连接后仍需手动开启" : access == AiAccess.ReadOnly ? "全库只读" : "全库可读，可提交建议";
                string app = Application.ExecutablePath;
                if (AppDialog.Show(this, "将通过下列 Codex 程序检查当前用户的 MCP 服务列表。如果没有名为 zhiyue 的服务，将添加一条本机连接。保留已有配置和知识库权限。\n\n当前权限  " + scope
                    + "\n\nCodex 程序\n" + executable + "\n\n知页程序\n" + app + "\n\n目标知识库\n" + directory,
                    "连接 Codex", darkTheme, true, "检查并连接") != DialogResult.OK) return;
                bool added = await Task.Run(() => AiCodex.Connect(executable, app, directory));
                if (IsDisposed || mayClose) return;
                string result = added ? "已添加 zhiyue。请在「外部 AI 接入」核对权限，再打开新的 Codex 会话，试问“请在知页搜索二分查找”。"
                    : "Codex 已有名为 zhiyue 的服务，未覆盖。请在 Codex 的 MCP 设置中核对该服务指向的程序和知识库路径。";
                AppDialog.Show(this, result, "连接 Codex", darkTheme);
            } catch (Exception error) {
                if (IsDisposed || mayClose) return;
                string reason = error is InvalidDataException ? error.Message : "无法完成 Codex 接入。请确认程序可运行，并检查已有配置。";
                AppDialog.Show(this, reason + fallback, "未能确认 Codex 连接", darkTheme);
            }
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

        private async Task AskAboutCurrentNote()
        {
            if (checkingClose || mayClose || IsDisposed || view.CoreWebView2 == null) return;
            try {
                string selected = await view.CoreWebView2.ExecuteScriptAsync("window.workspace?.aiNoteId?.() ?? null");
                if (checkingClose || mayClose || IsDisposed) return;
                var note = long.TryParse(selected, out long id) ? store.SavedAiNote(id) : null;
                if (note == null) throw new InvalidOperationException("请先保存并打开一篇笔记，关闭编辑器或对话框后再试。");
                using (var dialog = new AiAssistantDialog(assistant, note, darkTheme)) {
                    if (dialog.ShowDialog(this) == DialogResult.OK)
                        await ApplyAiProposals(new[] { dialog.Suggestion }, false);
                }
            } catch (Exception error) {
                if (!IsDisposed) AppDialog.Show(this, error.Message, "当前笔记助手", darkTheme);
            }
        }

        private async Task ReviewAiSuggestions()
        {
            bool first = true;
            try {
                while (!checkingClose && !mayClose && !IsDisposed) {
                    var proposals = AiWorkspace.Pending(directory);
                    if (proposals.Count == 0) {
                        if (first) AppDialog.Show(this, "当前知识库没有待审阅的 AI 修改建议。", "审阅修改建议", darkTheme);
                        return;
                    }
                    first = false;
                    using (var review = new AiReviewDialog(proposals, store, darkTheme)) {
                        if (review.ShowDialog(this) != DialogResult.OK) return;
                        if (review.Discard) AiWorkspace.Remove(directory, review.Selected);
                        else await ApplyAiProposals(review.Selected, true);
                    }
                }
            } catch (Exception error) {
                if (!IsDisposed) AppDialog.Show(this, error.Message, "审阅 AI 建议", darkTheme);
            }
        }

        private async Task ApplyAiProposals(AiProposal[] proposals, bool fromInbox)
        {
            if (checkingClose || mayClose || IsDisposed || view.CoreWebView2 == null) return;
            // Keep the native window and the editor from taking new input during the commit.
            view.Enabled = false;
            menu.Enabled = false;
            bool reserved = false, applied = false;
            try {
                await writes.WaitAsync();
                try {
                    if (checkingClose || mayClose || IsDisposed) return;
                    reserved = await view.CoreWebView2.ExecuteScriptAsync("Boolean(window.workspace?.beginAiEdit?.())") == "true";
                    if (!reserved) throw new InvalidOperationException("请先完成或关闭正在进行的编辑、对话框或其他操作，再接受建议。");
                    var result = await Task.Run(() => store.ApplyAiEdits(proposals));
                    if (result.status < 200 || result.status >= 300) {
                        var body = json.DeserializeObject(json.Serialize(result.body)) as Dictionary<string, object>;
                        throw new InvalidOperationException(body != null && body.TryGetValue("message", out object detail) ? detail as string : "未能写入建议。");
                    }
                    applied = true;
                    if (fromInbox) {
                        try { AiWorkspace.Remove(directory, proposals); }
                        catch (Exception error) { throw new IOException("正文已写入，但清理建议失败。请重新打开审阅列表，丢弃对应的旧建议。\n" + error.Message, error); }
                    }
                } finally { writes.Release(); }
            } finally {
                if (!IsDisposed && view.CoreWebView2 != null) {
                    try {
                        if (reserved) await view.CoreWebView2.ExecuteScriptAsync(applied ? "void window.workspace.finishAiEdit(true)" : "void window.workspace.finishAiEdit(false)");
                    } finally { if (!checkingClose && !mayClose) { view.Enabled = true; menu.Enabled = true; } }
                }
            }
        }
    }
}
