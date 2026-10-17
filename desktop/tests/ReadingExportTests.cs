using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using StudyReviewDesktop;

class ReadingExportTests
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static int checks;
    static void Check(bool ok, string message) { checks++; if (!ok) throw new Exception(message); }
    static object Body(object value) => Json.DeserializeObject(Json.Serialize(value));
    static void Send(FileStore store, string method, string path, object body, int status) {
        var reply = store.Handle(method, path, body == null ? null : Body(body));
        Check(reply.status == status, method + " " + path + " " + Json.Serialize(reply.body));
    }
    static FileStore.ReadingSnapshot Select(FileStore store, object body, int expected = 200) {
        var reply = store.PrepareReadingExport(Body(body));
        Check(reply.status == expected, "export status " + reply.status);
        return reply.body as FileStore.ReadingSnapshot;
    }
    static void Main() {
        string root = Path.Combine(Path.GetTempPath(), "zhiyue-export-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            string source = Path.Combine(root, "source");
            var store = new FileStore(source);
            Send(store, "POST", "/chapters", new { name = "学习 <root>", parentId = (int?)null }, 201);
            Send(store, "POST", "/chapters", new { name = "子目录", parentId = 1 }, 201);
            Send(store, "POST", "/chapters", new { name = "私密目录", parentId = (int?)null }, 201);
            Send(store, "POST", "/cards", new { question = "来源 <script>", answer = "首行\n[集合](note:2) [保留标签](note:3) [已删](note:99) <img src=x onerror=alert(1)>", category = "Java & C#" }, 201);
            Send(store, "POST", "/cards", new { question = "集合", answer = "目标正文", category = "分类" }, 201);
            Send(store, "POST", "/cards", new { question = "私密标题", answer = "不应泄漏的正文", category = "私密分类" }, 201);
            Send(store, "POST", "/cards", new { question = "未归档", answer = "独立内容", category = "分类" }, 201);
            Send(store, "PUT", "/cards/1/chapter", new { chapterId = 1 }, 200);
            Send(store, "PUT", "/cards/2/chapter", new { chapterId = 2 }, 200);
            Send(store, "PUT", "/cards/3/chapter", new { chapterId = 3 }, 200);
            Send(store, "PUT", "/cards/1/relations/2", null, 204);
            Send(store, "PUT", "/cards/1/relations/3", null, 204);
            Send(store, "POST", "/cards/1/reviews", new { remembered = true }, 201);
            string before = File.ReadAllText(Path.Combine(source, "workspace.json"));
            var folder = Select(store, new { scope = "folder", folderId = 1 });
            Check(folder.notes.Select(n => n.id).SequenceEqual(new long[] { 1, 2 }), "folder includes descendants only");
            string html = ReadingExport.Render(folder);
            Check(html.Contains("href=\"#note-2\""), "internal body/related links use local anchors");
            Check(html.Contains("首行\n") && html.Contains("white-space:pre-wrap"), "newlines retained");
            Check(html.Contains("&lt;script&gt;") && html.Contains("&lt;img src=x onerror=alert(1)&gt;"), "user content escaped");
            Check(!html.Contains("私密标题") && !html.Contains("不应泄漏") && !html.Contains("私密目录"), "scope does not disclose unselected text");
            Check(html.Contains("保留标签") && html.Contains("未包含或已删除"), "unavailable links keep label with visible explanation");
            Check(!html.Contains("href=\"#note-99\"") && !html.Contains("href=\"#note-3\""), "unavailable target has no dead link");
            Check(html.Contains("Content-Security-Policy") && html.Contains("default-src 'none'") && !html.Contains("<script"), "offline and script-free document");
            Check(!html.Contains("remembered") && !html.Contains(source) && !html.Contains("reviewedAt"), "no private runtime/review metadata");
            Check(Select(store, new { scope = "all" }).notes.Count == 4, "all scope");
            Check(Select(store, new { scope = "folder", folderId = (int?)null }).notes.Single().id == 4, "unfiled scope");
            Check(Select(store, new { scope = "note", noteId = 2 }).notes.Single().id == 2, "note scope");
            Select(store, new { scope = "note", noteId = 99 }, 404);
            Select(store, new { scope = "folder", folderId = 99 }, 404);
            foreach (object invalid in new object[] { new { scope = "other" }, new { scope = "note" }, new { scope = "note", noteId = -1 }, new { scope = "note", noteId = 1.5 }, new { scope = "folder" } }) Select(store, invalid, 400);
            Check(before == File.ReadAllText(Path.Combine(source, "workspace.json")), "exports never write source");
            Send(store, "PUT", "/cards/2", new { question = "修改后", answer = "改写后", category = "分类" }, 200);
            Check(ReadingExport.Render(folder).Contains("目标正文"), "snapshot stable after subsequent edits");
            var plain = Select(store, new { scope = "note", noteId = 2 });
            plain.notes[0].answer = @"[a\[b\]\\c](note:2) [zero](note:0) [bad](note:9007199254740992) [web](https://x) [leading](note:0002) \[escaped](note:2)";
            string parsed = ReadingExport.Render(plain);
            Check(parsed.Contains(@"a[b]\c</a>"), "label escaping matches editor");
            Check(parsed.Contains("[zero](note:0)") && parsed.Contains("[bad](note:9007199254740992)") && parsed.Contains("[web](https://x)"), "invalid and external markup remain literal");
            Check(parsed.Contains(">leading</a>") && parsed.Contains(@"\[escaped](note:2)"), "leading zeros and escaped opening match editor");
            var image = new System.Drawing.Bitmap(2, 2);
            using (image) using (var memory = new MemoryStream()) {
                image.Save(memory, System.Drawing.Imaging.ImageFormat.Png);
                Send(store, "PUT", "/cards/1/cover", new { dataUrl = "data:image/png;base64," + Convert.ToBase64String(memory.ToArray()) }, 204);
            }
            var withCover = Select(store, new { scope = "note", noteId = 1 });
            Check(ReadingExport.Render(withCover).Contains("data:image/png;base64,"), "cover self-contained");
            string asset = Directory.GetFiles(Path.Combine(source, "assets")).Single();
            File.Delete(asset);
            Check(ReadingExport.Render(Select(store, new { scope = "note", noteId = 1 })).Contains("封面图片缺失"), "missing cover visible");
            Check(ReadingExport.Render(withCover).Contains("data:image/png;base64,"), "cover bytes captured in snapshot");
            string target = Path.Combine(root, "阅读.html");
            ReadingExport.WriteFile(html, target, source);
            Check(File.ReadAllText(target, Encoding.UTF8) == html, "UTF8 file saved");
            ReadingExport.WriteFile(parsed, target, source);
            Check(File.ReadAllText(target, Encoding.UTF8) == parsed, "atomic overwrite");
            foreach (string invalid in new[] { Path.Combine(source, "export.html"), Path.Combine(root, "workspace.json") }) {
                bool failed = false; try { ReadingExport.WriteFile(html, invalid, source); } catch (ArgumentException) { failed = true; }
                Check(failed && !File.Exists(invalid), "refuses source path and non-html suffix");
            }
            using (var locked = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                bool failed = false; try { ReadingExport.WriteFile(html, target, source); } catch (IOException) { failed = true; }
                Check(failed && File.ReadAllText(target, Encoding.UTF8) == parsed, "failed overwrite keeps previous export intact");
            }
            Check(!Directory.GetFiles(root, "*.tmp").Any(), "failed write leaves no temp files");
            Console.WriteLine("PASS " + checks + " reading export checks");
        } catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.ExitCode = 1; }
        finally { Directory.Delete(root, true); }
    }
}
