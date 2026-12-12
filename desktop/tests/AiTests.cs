using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using StudyReviewDesktop;

internal static class AiTests
{
    static int checks;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static void Check(bool condition, string message)
    {
        checks++;
        if (!condition) throw new Exception(message);
    }
    static void Reject(Action action, string message)
    {
        try { action(); }
        catch (InvalidDataException) { Check(true, message); return; }
        throw new Exception(message);
    }

    static long Note(FileStore store, string title, string answer, string richBody = null)
    {
        var result = store.Handle("POST", "/cards", Json.DeserializeObject(Json.Serialize(new { question = title, answer, richBody, category = "私人分类" })));
        Check(result.status == 201, "Create test note");
        return Convert.ToInt64(((Dictionary<string, object>)result.body)["id"]);
    }

    static void Review(string root, FileStore store, long id, long other)
    {
        string file = Path.Combine(root, "workspace.json");
        string original = File.ReadAllText(file);
        var note = store.SavedAiNote(id);
        var revision = AiNotes.Revision(note);
        AiProposal Edit(string oldText, string newText) => new AiProposal {
            noteId = id, revision = revision, title = note.question, mode = oldText == "" ? "append" : "replace", oldText = oldText, newText = newText
        };
        AiProposal a = Edit("基础定义", "定义"), b = Edit("边界", "基础定义与边界"), overlap = Edit("定义是", "定义为");
        var stale = Edit("", "过期内容");
        stale.revision = new string('0', 64);
        var unrelated = Edit("", "另一篇");
        unrelated.noteId = other;
        Check(store.ApplyAiEdits(new[] { a, overlap }).status == 400, "Overlapping ranges fail");
        Check(store.ApplyAiEdits(new[] { a, stale }).status == 400, "Mixed versions fail");
        Check(store.ApplyAiEdits(new[] { a, unrelated }).status == 400, "Mixed notes fail");
        Check(store.ApplyAiEdits(new[] { a, Edit("", "[new](note:8)") }).status == 400, "Invalid final proposal fails the batch");
        Check(File.ReadAllText(file) == original, "No partial writes");

        using (var dialog = new AiReviewDialog(new List<AiProposal> { a, b, overlap, stale }, store, false)) {
            var layout = dialog.Controls.OfType<TableLayoutPanel>().Single();
            var choices = layout.Controls.OfType<ComboBox>().Single();
            var list = layout.Controls.OfType<CheckedListBox>().Single();
            var apply = layout.Controls.OfType<FlowLayoutPanel>().Single().Controls.OfType<Button>().Single(x => x.Text == "写入勾选项");
            Check(choices.Items.Count == 2 && list.Items.Count == 3 && !apply.Enabled, "Group by revision, opt-in only");
            list.SetItemChecked(0, true);
            list.SetItemChecked(1, true);
            Check(apply.Enabled && dialog.Selected.SequenceEqual(new[] { a, b }), "Two independent proposals can be accepted together");
            list.SetItemChecked(2, true);
            Check(!apply.Enabled, "Conflicting selections blocked before writing");
            choices.SelectedIndex = 1;
            list.SetItemChecked(0, true);
            Check(list.Items.Count == 1 && !apply.Enabled, "Stale group blocked on sight");
        }
        var batch = new[] { a, Edit("", "先追加"), b, Edit("", "再追加") };
        Check(store.ApplyAiEdits(batch).status == 200, "Batch applied");
        Check(File.ReadAllText(file + ".bak") == original, "Exactly one workspace commit");
        var result = FileStore.ReadSavedSnapshot(root).notes.Single(n => n.id == id);
        Check(result.answer == "定义是什么？基础定义与边界在哪里？\n先追加\n再追加", "Replace original positions and preserve append order");
        Check(store.ApplyAiEdits(batch).status == 409, "Stale revision blocked");

        var rich = Note(store, "富文本", "", "{\"ops\":[{\"insert\":\"甲乙\",\"attributes\":{\"bold\":true}},{\"insert\":\"丙丁\\n\"}]}");
        note = store.SavedAiNote(rich);
        id = rich;
        revision = AiNotes.Revision(note);
        Check(store.ApplyAiEdits(new[] { Edit("甲", "开头"), Edit("丁", "末尾"), Edit("", "补充") }).status == 200, "Rich batch");
        var updated = store.SavedAiNote(rich);
        Check(updated.answer == "开头乙丙末尾\n补充" && updated.richBody.Contains("\"bold\":true"), "Formatting preserved");
    }

    static void Permissions(string root, FileStore store, long id)
    {
        Check(AiWorkspace.Access(root) == AiAccess.Off, "Closed by default");
        var args = new Dictionary<string, object> { { "noteId", id }, { "revision", AiNotes.Revision(store.SavedAiNote(id)) }, { "mode", "append" }, { "newText", "补充" } };
        AiWorkspace.SetAccess(root, AiAccess.ReadOnly);
        Check(AiWorkspace.Call(root, "read_note", args) != null, "Read-only read");
        Reject(() => AiWorkspace.Call(root, "propose_edit", args), "Read-only blocks writes");
        Check(AiWorkspace.PendingCount(root) == 0, "No pending edits");
        AiWorkspace.SetAccess(root, AiAccess.Propose);
        AiWorkspace.Call(root, "propose_edit", args);
        AiWorkspace.SetAccess(root, AiAccess.Off);
        Reject(() => AiWorkspace.Call(root, "read_note", args), "Revoked access");
        var pending = AiWorkspace.Pending(root);
        Check(AiWorkspace.PendingCount(root) == 1 && pending.Count == 1, "Pending edits survive revocation");
        AiWorkspace.Remove(root, pending);
        Check(AiWorkspace.PendingCount(root) == 0, "Clear reviewed suggestions");
    }

    sealed class MockService : HttpMessageHandler
    {
        internal string Payload;
        internal string Text = "{\"choices\":[{\"message\":{\"content\":\"复习建议\"}}]}";
        internal HttpStatusCode Status = HttpStatusCode.OK;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel)
        {
            Check(request.Method == HttpMethod.Post && request.RequestUri.AbsolutePath == "/v1/chat/completions", "POST to user-selected endpoint");
            Check(request.Headers.Authorization?.ToString() == "Bearer test-only", "Key in authorization header");
            Payload = await request.Content.ReadAsStringAsync();
            return new HttpResponseMessage(Status) { Content = new StringContent(Text) };
        }
    }

    static void Assistant(string root, FileStore store, long id)
    {
        var handler = new MockService();
        var session = new AiAssistant { Endpoint = "https://test.invalid/v1/chat/completions", Model = "demo", Key = "test-only" };
        var note = store.SavedAiNote(id);
        string path = Path.Combine(root, "workspace.json"), before = File.ReadAllText(path);
        using (var client = new HttpClient(handler)) {
            string Ask() => Task.Run(() => session.AskAsync(client, note, "请总结", CancellationToken.None)).GetAwaiter().GetResult();
            Check(Ask() == "复习建议", "Read response");
            Check(handler.Payload.Contains(note.question) && handler.Payload.Contains("请总结") && handler.Payload.Contains("定义是什么"), "Only the selected content and task");
            Check(!handler.Payload.Contains("绝密") && !handler.Payload.Contains("私人分类") && !handler.Payload.Contains("test-only"), "Other note, category, draft and key excluded");
            Check(File.ReadAllText(path) == before && AiWorkspace.PendingCount(root) == 0, "No implicit changes or queueing");
            handler.Text = "bad response";
            Reject(() => Ask(), "Malformed response");
            handler.Status = HttpStatusCode.Unauthorized;
            Reject(() => Ask(), "HTTP error");
            session.Endpoint = "http://test.invalid/v1/chat/completions";
            handler.Payload = null;
            Reject(() => Ask(), "Remote cleartext blocked");
            Check(handler.Payload == null, "Rejected before sending");
        }
        using (var dialog = new AiAssistantDialog(session, note, true)) {
            var fields = dialog.Controls.OfType<TableLayoutPanel>().Single().Controls.OfType<TextBox>();
            var key = fields.Single(f => f.UseSystemPasswordChar);
            fields.Single(f => f.AccessibleName == "完整接口地址").Text = "http://localhost/v1/chat/completions";
            Check(key.Text.Length == 0 && session.Key.Length == 0, "Changing endpoint clears the previous key");
        }
    }

    static void Codex()
    {
        const string app = @"D:\Mock 笔记\StudyReview.exe", folder = @"D:\Mock & Notes\";
        var calls = new List<string>();
        bool added = AiCodex.AddIfMissing(arguments => {
            calls.Add(arguments);
            if (calls.Count == 1) return "[{\"name\":\"other\"}]";
            return calls.Count == 2 ? "added" : "[{\"name\":\"other\"},{\"name\":\"zhiyue\"}]";
        }, app, folder);
        Check(added && calls.Count == 3 && calls[0] == "mcp list --json" && calls[2] == calls[0], "Check and verify Codex configuration");
        Check(calls[1] == "mcp add zhiyue -- \"D:\\Mock 笔记\\StudyReview.exe\" --mcp --data-dir \"D:\\Mock & Notes\\\\\"", "Windows path quoting");
        calls.Clear();
        Check(!AiCodex.AddIfMissing(arguments => { calls.Add(arguments); return "[{\"name\":\"Zhiyue\"}]"; }, app, folder)
            && calls.Count == 1, "Existing server never overwritten");
        foreach (var invalid in new[] { "", "bad-json", "{}", "[{}]", "[{\"name\":false}]" }) {
            calls.Clear();
            Reject(() => AiCodex.AddIfMissing(arguments => { calls.Add(arguments); return invalid; }, app, folder), "Reject unknown output");
            Check(calls.Count == 1, "No write after malformed server list");
        }
        Reject(() => AiCodex.AddIfMissing(arguments => "[]", app, folder), "Missing server after add cannot be reported as success");
    }

    [STAThread]
    public static void Main()
    {
        string root = Path.Combine(Path.GetTempPath(), "zhiyue-ai-tests-" + Guid.NewGuid().ToString("N"));
        var store = new FileStore(root);
        try {
            long id = Note(store, "学习笔记", "基础定义是什么？边界在哪里？");
            long other = Note(store, "绝密笔记", "绝密内容");
            Review(root, store, id, other);
            Permissions(root, store, id);
            File.WriteAllText(Path.Combine(root, "editor-draft.json"), "{\"question\":\"绝密草稿\"}");
            Assistant(root, store, id);
            Codex();
            Console.WriteLine("AI tests passed: " + checks);
        } finally { Directory.Delete(root, true); }
    }
}
