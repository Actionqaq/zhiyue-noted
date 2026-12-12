using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using StudyReviewDesktop;

class RichBodyTests
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 50000000 };
    static int checks;
    static void Check(bool ok, string message) { checks++; if (!ok) throw new Exception(message); }
    static object Body(object value) => Json.DeserializeObject(Json.Serialize(value));
    static Dictionary<string, object> Send(FileStore store, string method, string path, object body, int status)
    {
        var result = store.Handle(method, path, body == null ? null : Body(body));
        Check(result.status == status, method + " " + path + ": " + result.status + " " + Json.Serialize(result.body));
        return result.body as Dictionary<string, object>;
    }
    static string Delta(params object[] ops) => Json.Serialize(new { ops });
    static object Text(string value, object attributes = null) => attributes == null ? (object)new { insert = value } : new { insert = value, attributes };
    static object Note(string richBody, string answer = "untrusted projection") => new { question = "富文本", answer, category = "测试", richBody };
    static string Picture()
    {
        using (var bitmap = new Bitmap(2, 2)) using (var stream = new MemoryStream()) {
            bitmap.Save(stream, ImageFormat.Png); return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
        }
    }
    static void FloatingImages(string root)
    {
        string path = Path.Combine(root, "floating"), filename = Path.Combine(path, "workspace.json");
        var store = new FileStore(path);
        string imageId = (string)Send(store, "POST", "/body-images", new { dataUrl = Picture() }, 201)["id"];
        string oldImage = Delta(new { insert = new { image = imageId }, attributes = new { width = "50.0%", imageLayout = "inline" } }, Text("\n"));
        var saved = Send(store, "POST", "/cards", Note(oldImage), 201);
        Check(((string)saved["richBody"]).Contains("\"width\":\"50%\"") && !((string)saved["richBody"]).Contains("imageLayout"), "Legacy widths and inline layout normalize without a format upgrade");
        Check(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(filename)).version == 2, "Old image formatting remains version two");
        string original = File.ReadAllText(filename);
        Send(new FileStore(path), "GET", "/cards", null, 200);
        Check(File.ReadAllText(filename) == original, "Reading version two never rewrites or upgrades the file");

        string floating = Delta(Text("正文\n"), new { insert = new { image = imageId }, attributes = new { width = "50.5%", imageLayout = "overlay", imageX = 90, imageY = 240.25 } }, Text("\n"));
        saved = Send(store, "PUT", "/cards/1", Note(floating), 200);
        Check(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(filename)).version == 3, "Custom image layouts explicitly upgrade the workspace to version three");
        Check((string)Send(new FileStore(path), "GET", "/cards/1", null, 200)["richBody"] == (string)saved["richBody"], "Floating image geometry survives restart");
        string stable = File.ReadAllText(filename);
        foreach (object attributes in new object[] {
            new { width = "4.9%" }, new { width = "100.1%" }, new { width = "50.55%" }, new { width = 50 },
            new { width = "50%;position:fixed" }, new { imageLayout = "outside" }, new { imageX = 0 },
            new { imageLayout = "wrap-left", imageY = 1 }, new { imageLayout = "overlay", imageX = -1 },
            new { imageLayout = "overlay", imageX = 100.1 }, new { imageLayout = "overlay", imageY = 100001 },
            new { imageLayout = "overlay", imageY = -0.1 }, new { imageLayout = "overlay", imageY = "10" },
            new { imageLayout = "overlay", imageY = true }
        }) Send(store, "PUT", "/cards/1", Note(Delta(new { insert = new { image = imageId }, attributes }, Text("\n"))), 400);
        foreach (object attributes in new object[] { new { width = "50%" }, new { imageLayout = "overlay" }, new { imageX = 1 }, new { imageY = 1 } })
            Send(store, "PUT", "/cards/1", Note(Delta(Text("文字", attributes), Text("\n"))), 400);
        Send(store, "PUT", "/cards/1", Note("{\"ops\":[{\"insert\":{\"image\":\"" + imageId + "\"},\"attributes\":{\"imageLayout\":\"overlay\",\"imageY\":1e309}}]}"), 400);
        Check(File.ReadAllText(filename) == stable, "Rejected image geometry never changes the saved workspace");
        Check(RichBody.StorageVersion(Delta(new { insert = new { image = imageId }, attributes = new { width = "5%" } })) == 3, "Custom inline widths require version three");
        Check(RichBody.Normalize(Delta(new { insert = new { image = imageId }, attributes = new { width = "100.0%", imageLayout = "overlay", imageX = 100, imageY = 100000 } })).Contains("100%"), "Geometry limits and width canonicalization accept valid boundaries");

        var snapshot = (FileStore.ReadingSnapshot)store.PrepareReadingExport(Body(new { scope = "all" })).body;
        string html = ReadingExport.Render(snapshot);
        Check(html.Contains("image-layout-overlay") && html.Contains("width:50.5%;left:49.5%;top:240.25px"), "HTML preserves image placement and clamps the image inside the body");
        Check(html.Contains("min-height:max(calc(240.25px + 50.5cqw))") && html.Contains("container-type:inline-size"), "HTML reserves full floating image height above related notes");
        var payload = ReadingImport.ParseHtml(html);
        Check(payload.version == 3 && html.Contains("data-version=\"3\""), "Floating image sharing payload declares version three");
        var receiver = new FileStore(Path.Combine(path, "imported"));
        payload.version = 2;
        Check(receiver.ValidateReadingImport(payload).status == 400 && receiver.ImportReading(payload).status == 400, "Old format labels cannot smuggle floating image content");
        payload.version = 3;
        Check(receiver.ImportReading(payload).status == 201, "Floating image reading export can be imported");
        var imported = Send(new FileStore(Path.Combine(path, "imported")), "GET", "/cards/1", null, 200);
        Check(((string)imported["richBody"]).Contains("\"imageLayout\":\"overlay\"") && ((string)imported["richBody"]).Contains("240.25"), "HTML import and restart retain floating image geometry");
        foreach (string layout in new[] { "wrap-left", "wrap-right" }) {
            string wrapped = Delta(new { insert = new { image = imageId }, attributes = new { width = "25%", imageLayout = layout } }, Text("旁边的文字\n"));
            string result = RichBody.RenderHtml(wrapped, new Dictionary<long,FileStore.Note>(), snapshot.bodyImageDataUrls);
            Check(result.Contains("image-layout-" + layout), "HTML preserves " + layout);
        }
        Send(store, "PUT", "/cards/1", Note(null, "改回纯文本"), 200);
        Check(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(filename)).version == 3 && Json.Deserialize<FileStore.Workspace>(File.ReadAllText(filename + ".bak")).version == 3, "Subsequent saves and backups never downgrade a version three workspace");

        string draftPath = Path.Combine(path, "draft-only");
        var draftStore = new FileStore(draftPath);
        string draftImage = (string)Send(draftStore, "POST", "/body-images", new { dataUrl = Picture() }, 201)["id"];
        string draftBody = floating.Replace(imageId, draftImage);
        Send(draftStore, "PUT", "/editor-draft", new { noteId = (long?)null, folderId = (long?)null, question = "浮动草稿", answer = "", category = "", richBody = draftBody, baseline = (string)null }, 200);
        Check(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(Path.Combine(draftPath, "workspace.json"))).version == 3, "Saving a floating draft also guards the workspace with version three");
        var draft = Send(new FileStore(draftPath), "GET", "/editor-draft", null, 200);
        Check(Convert.ToInt32(draft["version"]) == 3 && ((string)draft["richBody"]).Contains("240.25"), "Draft geometry and its explicit format version survive restart");
    }
    static void StudyBlocks(string root)
    {
        var path = Path.Combine(root, "study-blocks");
        var store = new FileStore(path);
        var code = new Dictionary<string, object> { { "code-block", true } };
        var formula = new { insert = new { formula = @"\frac{x}{2}" } };
        var original = Delta(Text("值为"), formula, Text("\n"), Text("if (x < 3)"), Text("\n", code),
            Text("  return x;"), Text("\n", code), Text("甲"), Text("\n", new { table = "row-a" }),
            Text("乙"), Text("\n", new { table = "row-a" }), Text("\n\n", new { table = "row-b" }), Text("结束\n"));
        var saved = Send(store, "POST", "/cards", Note(original), 201);
        var rich = (string)saved["richBody"];
        Check((string)saved["answer"] == "值为$\\frac{x}{2}$\nif (x < 3)\n  return x;\n甲\n乙\n\n\n结束", "Study blocks retain searchable text and formula source");
        Check(!RichBody.ImageIds(rich).Any(), "Formulas are not treated as images");
        Check(RichBody.StorageVersion(Delta(formula)) == 4 && RichBody.StorageVersion(Delta(Text("\n", code))) == 4 &&
            RichBody.StorageVersion(Delta(Text("\n", new { table = "row-x" }))) == 4, "All three new formats require version four");
        Check(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(Path.Combine(path, "workspace.json"))).version == 4, "New study blocks guard the workspace");
        Check((string)Send(new FileStore(path), "GET", "/cards/1", null, 200)["richBody"] == rich, "Study blocks survive reopening");
        var snapshot = (FileStore.ReadingSnapshot)store.PrepareReadingExport(Body(new { scope = "all" })).body;
        string html = ReadingExport.Render(snapshot);
        Check(html.Contains("<pre><code>if (x &lt; 3)\n  return x;</code></pre>"), "Code blocks escape HTML and preserve indentation");
        Check(html.Contains("<table><tbody><tr><td>甲</td><td>乙</td></tr><tr><td><br></td><td><br></td></tr></tbody></table>"), "Table groups rows and empty cells");
        Check(html.Contains(@"$\frac{x}{2}$"), "Formula markup contains its source");
        var payload = ReadingImport.ParseHtml(html);
        var receiver = new FileStore(Path.Combine(path, "receiver"));
        Check(payload.version == 4 && receiver.ImportReading(payload).status == 201, "Study blocks round trip via reading export");
        Check((string)Send(receiver, "GET", "/cards/1", null, 200)["richBody"] == rich, "Import preserves formulas and study blocks");
        payload.version = 3;
        Check(receiver.ValidateReadingImport(payload).status == 400, "Version three cannot contain study blocks");
        string hostile = Delta(new { insert = new { formula = "<svg onload=alert(1)>" } });
        string escaped = RichBody.RenderHtml(hostile, new Dictionary<long, FileStore.Note>(), new Dictionary<string, string>());
        Check(escaped.Contains("&lt;svg") && !escaped.Contains("<svg"), "Formula source remains inert in HTML");
        bool rejected = false;
        try { RichBody.EditText(rich, false, "frac", "sqrt"); } catch (InvalidDataException) { rejected = true; }
        Check(rejected, "Text replacements cannot split formulas");
        Check(RichBody.ToAnswer(RichBody.EditText(rich, false, "结束", "完成")).EndsWith("完成"), "Edits after formulas resolve the correct text offset");
        foreach (string invalid in new[] {
            Delta(new { insert = new { formula = " " } }), Delta(new { insert = new { formula = "a\nb" } }),
            Delta(new { insert = new { formula = new string('x', 2049) } }), Delta(new { insert = new { formula = 123 } }),
            Delta(new { insert = new { formula = "x", image = "body-00000000000000000000000000000000.png" } }),
            Delta(new { insert = new { formula = "x" }, attributes = new { noteLink = 1 } }),
            Delta(Text("\n", new { table = "<td>" })), Delta(Text("bad", new { table = "row-a" })),
            Delta(Text(new string('\n', 65), new { table = "row-a" })), Delta(Text("not a newline", code)),
            Delta(formula, Text("\n", code)), Delta(Text("link", new { noteLink = 1 }), Text("\n", code)),
            Delta(Text("\n", new Dictionary<string, object> { { "code-block", true }, { "table", "row-a" } }))
        }) Send(store, "PUT", "/cards/1", Note(invalid), 400);
        Check((string)Send(new FileStore(path), "GET", "/cards/1", null, 200)["richBody"] == rich, "Rejected new formats leave the old document intact");
    }
    static void Main()
    {
        string root = Path.Combine(Path.GetTempPath(), "zhiyue-rich-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            var store = new FileStore(root);
            string splitLink = Delta(Text("关", new { noteLink = 7, bold = true }), Text("键词", new { noteLink = 7, color = "#abc" }), Text("\n"));
            Check(RichBody.ToAnswer(splitLink) == "[关键词](note:7)", "A formatted link retains one plain-text projection");
            Check(RichBody.Normalize(splitLink).Contains("#aabbcc"), "Short colors normalize to six digits");
            string downgraded = RichBody.MapReferences(splitLink, new Dictionary<long,long>(), new Dictionary<string,string>());
            Check(RichBody.ToAnswer(downgraded) == "关键词（未包含或已删除）", "An excluded formatted link receives one downgrade marker");
            string styles = Delta(Text("加粗", new { bold = true, italic = true, underline = true, strike = true, code = true, size = "20px", background = "#ffff00" }), Text("\n", new { header = 2, align = "center" }), Text("一"), Text("\n", new { list = "ordered" }), Text("二"), Text("\n", new { list = "ordered" }), Text("引文"), Text("\n", new { blockquote = true }));
            string renderedStyles = RichBody.RenderHtml(styles, new Dictionary<long,FileStore.Note>(), new Dictionary<string,string>());
            Check(renderedStyles.Contains("<h2 style=\"text-align:center\">") && renderedStyles.Contains("font-size:20px") && renderedStyles.Contains("<strong>") && renderedStyles.Contains("<code>"), "Export retains selected inline and heading formatting");
            Check(renderedStyles.Contains("<ol><li>一</li><li>二</li></ol>") && renderedStyles.Contains("<blockquote><p>引文</p></blockquote>"), "Export emits grouped lists and quotations");
            Send(store, "POST", "/cards", new { question = "旧笔记", answer = "原样 <b>文字</b>", category = "旧" }, 201);
            string rich = Delta(Text("重点", new { bold = true, color = "#23543c" }), Text("\n", new { header = 2 }), Text("目标", new { noteLink = 1 }), Text("\n"));
            var saved = Send(store, "POST", "/cards", Note(rich), 201);
            Check((string)saved["answer"] == "重点\n[目标](note:1)", "Stored projection comes from rich content, not caller-provided answer");
            Check(saved["richBody"] is string, "Rich content is retained");
            long id = Convert.ToInt64(saved["id"]);
            var persisted = Json.Deserialize<FileStore.Workspace>(File.ReadAllText(Path.Combine(root, "workspace.json")));
            Check(persisted.version == 2, "Rich content marks workspace incompatible with older writers");
            var reopened = Send(new FileStore(root), "GET", "/cards/" + id, null, 200);
            Check((string)reopened["richBody"] == (string)saved["richBody"], "Rich formatting survives restart");
            var properties = Send(store, "PUT", "/cards/" + id, new { question = "新标题", answer = saved["answer"], category = "新分类" }, 200);
            Check((string)properties["richBody"] == (string)saved["richBody"], "Metadata-only edits preserve rich formatting");

            string before = File.ReadAllText(Path.Combine(root, "workspace.json"));
            foreach (string invalid in new[] {
                "{\"ops\":[{\"insert\":{\"image\":\"https://evil/image.png\"}}]}",
                "{\"ops\":[{\"insert\":\"x\",\"attributes\":{\"color\":\"red;background:url(x)\"}}]}",
                "{\"ops\":[{\"insert\":\"x\",\"attributes\":{\"noteLink\":0}}]}",
                "{\"ops\":[{\"insert\":\"x\",\"attributes\":{\"onclick\":\"alert(1)\"}}]}",
                "{\"ops\":[{\"insert\":\"x\",\"attributes\":{\"size\":\"999px\"}}]}",
                "{\"ops\":[{\"retain\":2}]}",
                "{\"ops\":[{\"insert\":{\"video\":\"x\"}}]}"
            }) Send(store, "PUT", "/cards/" + id, Note(invalid), 400);
            Send(store, "PUT", "/cards/" + id, Note(Delta(Enumerable.Repeat(Text(""), 20001).ToArray())), 400);
            Send(store, "PUT", "/cards/" + id, Note(Delta(Text(new string('汉', 349526)))), 400);
            Check(before == File.ReadAllText(Path.Combine(root, "workspace.json")), "Rejected rich updates preserve the saved note");

            var upload = Send(store, "POST", "/body-images", new { dataUrl = Picture() }, 201);
            string imageId = (string)upload["id"];
            Check(imageId.StartsWith("body-", StringComparison.Ordinal) && File.Exists(Path.Combine(root, "assets", imageId)), "Body image has a local asset ID");
            Send(store, "POST", "/body-images", new { dataUrl = "data:image/png;base64,YWJj" }, 400);
            string withImage = Delta(Text("<script>alert(1)</script>\n"), new { insert = new { image = imageId }, attributes = new { width = "50%" } }, Text("\n", new { align = "center" }), Text("目标", new { noteLink = 1 }), Text("\n"));
            saved = Send(store, "PUT", "/cards/" + id, Note(withImage), 200);
            Check(((string)saved["answer"]).Contains("[图片]"), "Image contributes a searchable fallback marker");
            Send(store, "POST", "/cards", Note(Delta(new { insert = new { image = "body-00000000000000000000000000000000.png" } })), 400);
            var imageOnly = Send(store, "POST", "/cards", Note(Delta(new { insert = new { image = imageId } }, Text("\n"))), 201);
            Check(((string)imageOnly["answer"]).Contains("[图片]"), "An image-only note is accepted");

            Send(store, "PUT", "/editor-draft", new { noteId = id, folderId = (long?)null, question = "未完成", answer = "stale", category = "", richBody = withImage, baseline = Json.Serialize(saved) }, 200);
            var draft = Send(new FileStore(root), "GET", "/editor-draft", null, 200);
            Check((string)draft["richBody"] == (string)saved["richBody"] && (string)draft["answer"] == (string)saved["answer"], "Draft preserves rich formatting, image IDs and authoritative projection");
            Send(store, "PUT", "/cards/1", new { question = "旧笔记改名", answer = "原样 <b>文字</b>", category = "旧" }, 200);
            Check(File.Exists(Path.Combine(root, "assets", imageId)), "Unrelated saves do not discard images referenced by drafts or backups");

            var selected = (FileStore.ReadingSnapshot)store.PrepareReadingExport(Body(new { scope = "all" })).body;
            string html = ReadingExport.Render(selected);
            Check(html.Contains("data:image/png;base64,") && html.Contains("width:50%"), "Reading export embeds images and retains their width");
            Check(html.Contains("&lt;script&gt;alert(1)&lt;/script&gt;") && !html.Contains("<script>alert(1)</script>"), "Rich export treats input text as text");
            var payload = ReadingImport.ParseHtml(html);
            Check(payload.version == 2 && html.Contains("data-version=\"2\""), "Rich reading payload explicitly declares version two");
            string destination = Path.Combine(root, "imported");
            var receiver = new FileStore(destination);
            Send(receiver, "POST", "/cards", new { question = "占位", answer = "原数据", category = "旧" }, 201);
            Check(receiver.ImportReading(payload).status == 201, "Rich reading document imports");
            var imported = Json.Deserialize<FileStore.Workspace>(File.ReadAllText(Path.Combine(destination, "workspace.json")));
            var richNote = imported.notes.Single(n => n.question == "富文本" && n.answer.Contains("<script>"));
            Check(richNote.answer.Contains("(note:2)") && richNote.richBody.Contains("body-") && !richNote.richBody.Contains(imageId), "Import remaps rich links and image IDs");
            Check(Directory.GetFiles(Path.Combine(destination, "assets"), "body-*").Length == 1, "Shared body image is imported only once");
            Check(new FileStore(destination).Handle("GET", "/cards", null).status == 200, "Imported rich document survives restart");
            string importedFile = Path.Combine(destination, "workspace.json"), stable = File.ReadAllText(importedFile);
            using (var locked = new FileStream(importedFile, FileMode.Open, FileAccess.Read, FileShare.Read))
                Check(receiver.ImportReading(payload).status == 500, "Import reports failed persistence");
            Check(File.ReadAllText(importedFile) == stable && Directory.GetFiles(Path.Combine(destination, "assets"), "body-*").Length == 1, "Failed import rolls back newly created body image files");
            var missingImages = ReadingImport.ParseHtml(html); missingImages.bodyImages.Clear();
            Check(receiver.ValidateReadingImport(missingImages).status == 400 && receiver.ImportReading(missingImages).status == 400, "Incomplete rich exports cannot silently import broken image references");
            Check(File.ReadAllText(importedFile) == stable, "Rejected rich import preserves existing notes");

            var only = (FileStore.ReadingSnapshot)store.PrepareReadingExport(Body(new { scope = "note", noteId = id })).body;
            var partial = ReadingImport.ParseHtml(ReadingExport.Render(only));
            Check(!partial.notes[0].richBody.Contains("noteLink") && partial.notes[0].answer.Contains("未包含或已删除"), "Partial exports downgrade excluded rich links");
            bool mismatch = false;
            try { ReadingImport.ParseHtml(html.Replace("data-version=\"2\"", "data-version=\"1\"")); } catch (InvalidDataException) { mismatch = true; }
            Check(mismatch, "HTML marker and document version must agree");
            string target = Path.Combine(root, "outside.html");
            bool rejected = false;
            try { ReadingExport.WriteFile(new string('x', ReadingImport.FileLimit + 1), target, Path.Combine(root, "other")); } catch (InvalidDataException) { rejected = true; }
            Check(rejected && !File.Exists(target), "Export refuses files beyond the re-import limit without writing a partial file");
            Send(store, "PUT", "/cards/" + id, Note(null, "显式改回纯文本"), 200);
            Check(Send(store, "GET", "/cards/" + id, null, 200)["richBody"] == null, "Explicit null allows a deliberate plain-text replacement");
            FloatingImages(root);
            StudyBlocks(root);
            Console.WriteLine("PASS " + checks + " rich body checks");
        } catch (Exception error) { Console.Error.WriteLine(error); Environment.ExitCode = 1; }
        finally {
            if (Path.GetFullPath(root).StartsWith(Path.GetFullPath(Path.GetTempPath()) + "zhiyue-rich-", StringComparison.OrdinalIgnoreCase)) Directory.Delete(root, true);
        }
    }
}
