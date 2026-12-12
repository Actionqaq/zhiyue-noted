    using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;
using StudyReviewDesktop;

class StorageTests
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 20000000 };
    static int checks;
    static object Body(string json) => Json.DeserializeObject(json);
    static string Send(FileStore store, string method, string path, string json, int expected)
    {
        var response = store.Handle(method, path, json == null ? null : Body(json));
        Check(response.status == expected, method + " " + path + ": " + response.status + " " + Json.Serialize(response.body));
        return Json.Serialize(response.body);
    }
    static void Check(bool condition, string message) { checks++; if (!condition) throw new Exception(message); }
    static long Id(string json) => Convert.ToInt64(((Dictionary<string, object>)Body(json))["id"]);
    static long Note(FileStore s, string title) => Id(Send(s, "POST", "/cards", "{\"question\":\"" + title + "\",\"answer\":\"Body\",\"category\":\"Java\"}", 201));
    static long Folder(FileStore s, string title, long? parent = null) => Id(Send(s, "POST", "/chapters", "{\"name\":\"" + title + "\",\"parentId\":" + (parent?.ToString() ?? "null") + "}", 201));
    static string P(long? parent, long? before = null) => "{\"parentId\":" + (parent?.ToString() ?? "null") + ",\"beforeId\":" + (before?.ToString() ?? "null") + "}";
    static string Draft(string answer = "", long? note = null, long? folder = null, string baseline = null) =>
        Json.Serialize(new { noteId = note, folderId = folder, question = "", answer = answer, category = "", baseline = baseline });
    static string ImageUrl(ImageFormat format, int width = 2)
    {
        using (var bitmap = new Bitmap(width, 2)) using (var stream = new MemoryStream()) {
            bitmap.SetPixel(0, 0, Color.CornflowerBlue); bitmap.Save(stream, format);
            return "data:image/" + (format.Guid == ImageFormat.Png.Guid ? "png" : "jpeg") + ";base64," + Convert.ToBase64String(stream.ToArray());
        }
    }
    static void FolderManagementTests(string root)
    {
        var s = new FileStore(root);
        string file = Path.Combine(root, "workspace.json");
        long first = Folder(s, "First"), empty = Folder(s, "Empty"), parent = Folder(s, "Parent"), child = Folder(s, "Rename-me", parent);
        long one = Note(s, "One"), two = Note(s, "Two");
        Send(s, "PUT", "/cards/" + one + "/chapter", "{\"chapterId\":" + child + "}", 200);
        Send(s, "POST", "/cards/" + one + "/reviews", "{\"remembered\":true}", 201);
        Send(s, "PUT", "/cards/" + one + "/relations/" + two, null, 204);
        Send(s, "PUT", "/workspace-layout", "{\"nodes\":[{\"kind\":\"folder\",\"itemId\":" + empty + ",\"x\":10,\"y\":20},{\"kind\":\"folder\",\"itemId\":" + child + ",\"x\":30,\"y\":40},{\"kind\":\"note\",\"itemId\":" + one + ",\"x\":50,\"y\":60}]}", 204);
        string before = File.ReadAllText(file);
        string renamed = Send(s, "PUT", "/chapters/" + child, "{\"name\":\"Renamed\"}", 200);
        Check(Id(renamed) == child, "Rename preserves folder ID");
        Check(before.Replace("\"name\":\"Rename-me\"", "\"name\":\"Renamed\"") == File.ReadAllText(file), "Rename changes only the name, preserving parent, order, notes and other data");
        s = new FileStore(root);
        Check(Send(s, "GET", "/chapters/all", null, 200).Contains("Renamed"), "Renamed folder survives reopen");
        Send(s, "PUT", "/chapters/" + child, Json.Serialize(new { name = new string('x', 100) }), 200);
        Send(s, "PUT", "/chapters/" + child, "{\"name\":\"Renamed\"}", 200);
        before = File.ReadAllText(file);
        foreach (string invalid in new[] { "{}", "{\"name\":null}", "{\"name\":123}", "{\"name\":\" \"}", Json.Serialize(new { name = new string('x', 101) }) })
            Send(s, "PUT", "/chapters/" + child, invalid, 400);
        Send(s, "PUT", "/chapters/999999", "{\"name\":\"Missing\"}", 404);
        Send(s, "DELETE", "/chapters/999999", null, 404);
        Send(s, "DELETE", "/chapters/" + child, null, 409);
        Send(s, "DELETE", "/chapters/" + parent, null, 409);
        Check(before == File.ReadAllText(file), "Invalid rename and nonempty/missing delete leave the entire saved workspace unchanged");
        string folders = Send(s, "GET", "/chapters/all", null, 200), layout = Send(s, "GET", "/workspace-layout", null, 200);
        using (var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(s, "PUT", "/chapters/" + child, "{\"name\":\"Must not commit\"}", 500);
            Send(s, "DELETE", "/chapters/" + empty, null, 500);
            Check(folders == Send(s, "GET", "/chapters/all", null, 200), "Failed rename/delete preserve in-memory folder names and ordering");
            Check(layout == Send(s, "GET", "/workspace-layout", null, 200), "Failed folder delete preserves in-memory layout");
            Check(before == File.ReadAllText(file), "Failed folder writes preserve the entire saved workspace");
        }
        s = new FileStore(root);
        Check(folders == Send(s, "GET", "/chapters/all", null, 200), "Failed folder writes stay unchanged after reopen");
        Send(s, "DELETE", "/chapters/" + empty, null, 204);
        var savedBefore = Json.Deserialize<FileStore.Workspace>(before);
        var savedAfter = Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file));
        Check(savedAfter.folders.All(f => f.id != empty), "Empty folder is deleted");
        Check(savedAfter.folders.Single(f => f.id == first).position == 1 && savedAfter.folders.Single(f => f.id == parent).position == 2, "Delete compacts sibling ordering without changing relative order");
        Check(Json.Serialize(savedBefore.folders.Single(f => f.id == child)) == Json.Serialize(savedAfter.folders.Single(f => f.id == child)), "Delete preserves other hierarchy levels");
        Check(savedAfter.layout.All(p => p.kind != "folder" || p.itemId != empty), "Delete removes the empty folder's graph position");
        Check(Json.Serialize(savedBefore.layout.Where(p => p.kind != "folder" || p.itemId != empty)) == Json.Serialize(savedAfter.layout), "Delete preserves all other graph positions");
        Check(Json.Serialize(savedBefore.notes) == Json.Serialize(savedAfter.notes), "Folder delete preserves notes and membership");
        Check(Json.Serialize(savedBefore.reviews) == Json.Serialize(savedAfter.reviews) && Json.Serialize(savedBefore.relations) == Json.Serialize(savedAfter.relations), "Folder delete preserves reviews and relations");
        Check(Json.Serialize(savedBefore.nextIds) == Json.Serialize(savedAfter.nextIds), "Folder delete does not reuse IDs");
        folders = Send(s, "GET", "/chapters/all", null, 200); layout = Send(s, "GET", "/workspace-layout", null, 200);
        s = new FileStore(root);
        Check(folders == Send(s, "GET", "/chapters/all", null, 200) && layout == Send(s, "GET", "/workspace-layout", null, 200), "Folder deletion, ordering and layout survive reopen");
        Send(s, "DELETE", "/chapters/" + empty, null, 404);
    }
    static void FolderPropertiesTests(string root)
    {
        var s = new FileStore(root);
        string file = Path.Combine(root, "workspace.json");
        string description = "  Java 基础知识\n接口、集合与异常  ";
        string created = Send(s, "POST", "/chapters", Json.Serialize(new { name = "Learning", parentId = (long?)null, description }), 201);
        long id = Id(created);
        var fields = (Dictionary<string, object>)Body(created);
        Check(fields.ContainsKey("description") && (string)fields["description"] == description, "Folder creation preserves its exact optional description");
        string renamed = Send(s, "PUT", "/chapters/" + id, "{\"name\":\"Renamed\"}", 200);
        fields = (Dictionary<string, object>)Body(renamed);
        Check((string)fields["description"] == description, "Legacy name-only updates retain the existing folder description");
        Check(Send(new FileStore(root), "GET", "/chapters/all", null, 200).Contains("Java 基础知识"), "Folder descriptions survive reopening storage");
        string updated = Send(s, "PUT", "/chapters/" + id, Json.Serialize(new { name = "Renamed", description = new string('x', 1000) }), 200);
        Check(((string)((Dictionary<string, object>)Body(updated))["description"]).Length == 1000, "Folder description accepts its exact length limit");
        string saved = File.ReadAllText(file), folders = Send(s, "GET", "/chapters/all", null, 200);
        foreach (string invalid in new[] { Json.Serialize(new { name = "Must not commit", description = new string('x', 1001) }), "{\"name\":\"Must not commit\",\"description\":42}", "{\"name\":\"Must not commit\",\"description\":true}" }) {
            Send(s, "PUT", "/chapters/" + id, invalid, 400);
            Send(s, "POST", "/chapters", invalid, 400);
        }
        Check(saved == File.ReadAllText(file) && folders == Send(s, "GET", "/chapters/all", null, 200), "Invalid folder descriptions leave memory, persisted properties and next IDs unchanged");
        using (var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(s, "PUT", "/chapters/" + id, "{\"name\":\"Must not commit\",\"description\":\"Must not commit\"}", 500);
            Check(saved == File.ReadAllText(file) && folders == Send(s, "GET", "/chapters/all", null, 200), "Failed folder property writes roll back both name and description");
        }
        string cleared = Send(s, "PUT", "/chapters/" + id, "{\"name\":\"Renamed\",\"description\":\"\"}", 200);
        Check((string)((Dictionary<string, object>)Body(cleared))["description"] == "", "An empty description explicitly clears the previous text");
        cleared = Send(s, "PUT", "/chapters/" + id, "{\"name\":\"Renamed\",\"description\":null}", 200);
        Check(((Dictionary<string, object>)Body(cleared))["description"] == null, "A nullable description remains compatible with optional-field clients");
        var legacy = (Dictionary<string, object>)Body(File.ReadAllText(file));
        var legacyFolder = (Dictionary<string, object>)((object[])legacy["folders"])[0];
        legacyFolder.Remove("description");
        string oldFile = Json.Serialize(legacy); File.WriteAllText(file, oldFile);
        s = new FileStore(root);
        fields = (Dictionary<string, object>)((object[])Body(Send(s, "GET", "/chapters/all", null, 200)))[0];
        Check(fields["description"] == null && oldFile == File.ReadAllText(file), "Older files without descriptions load without rewriting the workspace");
        Send(s, "PUT", "/chapters/" + id, "{\"name\":\"Legacy renamed\"}", 200);
        string clean = File.ReadAllText(file);
        var corrupt = (Dictionary<string, object>)Body(clean);
        ((Dictionary<string, object>)((object[])corrupt["folders"])[0])["description"] = new string('x', 1001);
        string invalidFile = Json.Serialize(corrupt); File.WriteAllText(file, invalidFile);
        bool rejected = false;
        try { new FileStore(root); } catch (InvalidDataException) { rejected = true; }
        Check(rejected && invalidFile == File.ReadAllText(file), "Oversized descriptions in stored data are rejected without overwriting evidence");
    }
    static void EditorDraftTests(string root)
    {
        var s = new FileStore(root);
        string file = Path.Combine(root, "workspace.json"), draftFile = Path.Combine(root, "editor-draft.json");
        Check(Send(s, "GET", "/editor-draft", null, 204) == "null", "No draft returns no body");
        Send(s, "DELETE", "/editor-draft", null, 204);
        string saved = Send(s, "PUT", "/editor-draft", Draft(), 200);
        var fields = (Dictionary<string, object>)Body(saved);
        Check((string)fields["question"] == "" && (string)fields["answer"] == "" && (string)fields["category"] == "", "Drafts accept incomplete empty text");
        Check(fields["noteId"] == null && fields["folderId"] == null && fields["baseline"] == null, "New-note draft retains nullable context");
        Check(DateTime.TryParseExact((string)fields["savedAt"], "O", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.RoundtripKind, out DateTime timestamp) && timestamp.Kind == DateTimeKind.Utc && Math.Abs((DateTime.UtcNow - timestamp).TotalSeconds) < 10, "Draft receives a current server UTC timestamp");
        Check(!File.Exists(file) && !File.Exists(file + ".bak"), "Saving a draft does not create a workspace or backup");
        s = new FileStore(root);
        Check(saved == Send(s, "GET", "/editor-draft", null, 200), "Draft survives reopening storage");
        var other = new FileStore(Path.Combine(root, "other-library"));
        Send(other, "GET", "/editor-draft", null, 204);
        long note = Note(s, "Stored note");
        Note(s, "Another note");
        byte[] workspace = File.ReadAllBytes(file), backup = File.ReadAllBytes(file + ".bak");
        DateTime workspaceWrite = File.GetLastWriteTimeUtc(file), backupWrite = File.GetLastWriteTimeUtc(file + ".bak");
        string baseline = "{\"question\":\"Stored note\",\"answer\":\"Body\",\"category\":\"Java\"}";
        string text = "  unfinished\n草稿正文\t";
        saved = Send(s, "PUT", "/editor-draft", Draft(text, 999999, 999998, baseline), 200);
        fields = (Dictionary<string, object>)Body(saved);
        Check((string)fields["answer"] == text && (string)fields["baseline"] == baseline && Convert.ToInt64(fields["noteId"]) == 999999 && Convert.ToInt64(fields["folderId"]) == 999998, "Draft preserves exact text, baseline and context even after a note or folder disappears");
        Check(workspace.SequenceEqual(File.ReadAllBytes(file)) && backup.SequenceEqual(File.ReadAllBytes(file + ".bak")) && workspaceWrite == File.GetLastWriteTimeUtc(file) && backupWrite == File.GetLastWriteTimeUtc(file + ".bak"), "Draft updates leave workspace and backup bytes and timestamps unchanged");
        foreach (string invalid in new[] {
            "null", "[]", "{}", Draft().Replace("\"noteId\":null", "\"noteId\":0"), Draft().Replace("\"noteId\":null", "\"noteId\":1.5"),
            Draft().Replace("\"folderId\":null", "\"folderId\":\"1\""), Draft().Replace("\"folderId\":null", "\"folderId\":-1"),
            Draft().Replace("\"question\":\"\"", "\"question\":null"), Draft().Replace("\"category\":\"\"", "\"category\":true"),
            Draft().Replace("\"baseline\":null", "\"baseline\":42"), Draft(new string('x', 2097153)), Draft("", null, null, new string('x', 8388609)),
            Json.Serialize(new { noteId = (long?)null, folderId = (long?)null, question = new string('x', 501), answer = "", category = "", baseline = (string)null }),
            Json.Serialize(new { noteId = (long?)null, folderId = (long?)null, question = "", answer = "", category = new string('x', 101), baseline = (string)null })
        }) Send(s, "PUT", "/editor-draft", invalid, 400);
        Check(saved == Send(s, "GET", "/editor-draft", null, 200), "Rejected drafts retain the previous recoverable draft");
        using (var locked = new FileStream(draftFile, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(s, "PUT", "/editor-draft", Draft("Must not replace"), 500);
            Send(s, "DELETE", "/editor-draft", null, 500);
            Check(saved == Send(s, "GET", "/editor-draft", null, 200), "Failed draft write/delete preserve the old draft");
        }
        s = new FileStore(root);
        Check(saved == Send(s, "GET", "/editor-draft", null, 200), "Failed draft write preserves the recoverable draft after reopen");
        Check(Directory.GetFiles(root, "*.tmp").Length == 0, "Failed draft write cleans only its temporary file");
        Send(s, "PUT", "/editor-draft", Json.Serialize(new { noteId = note, folderId = (long?)null, question = new string('x', 500), answer = new string('x', 1000000), category = new string('x', 100), baseline = new string('x', 1000000), savedAt = "spoofed" }), 200);
        fields = (Dictionary<string, object>)Body(Send(new FileStore(root), "GET", "/editor-draft", null, 200));
        Check(((string)fields["answer"]).Length == 1000000 && (string)fields["savedAt"] != "spoofed", "Draft limit boundaries remain recoverable and caller cannot supply the save time");
        string noteBefore = Send(s, "GET", "/cards/" + note, null, 200);
        foreach (string corrupt in new[] { "broken-json", "null", "[]", "{}", saved.Replace("\"savedAt\":\"", "\"savedAt\":\"invalid"), saved.Replace("\"noteId\":999999", "\"noteId\":0") }) {
            File.WriteAllText(draftFile, corrupt);
            s = new FileStore(root);
            Send(s, "GET", "/editor-draft", null, 500);
            Check(File.ReadAllText(draftFile) == corrupt, "Corrupt draft is reported without overwriting its evidence");
            Check(noteBefore == Send(s, "GET", "/cards/" + note, null, 200), "Corrupt draft does not prevent reading normal notes");
        }
        Note(s, "Created with corrupt draft");
        Check(File.ReadAllText(draftFile).Contains("\"noteId\":0"), "Normal note writes leave a corrupt draft alone");
        workspace = File.ReadAllBytes(file); backup = File.ReadAllBytes(file + ".bak");
        Send(s, "DELETE", "/editor-draft", null, 204);
        Send(s, "DELETE", "/editor-draft", null, 204);
        Send(new FileStore(root), "GET", "/editor-draft", null, 204);
        Check(!File.Exists(draftFile) && workspace.SequenceEqual(File.ReadAllBytes(file)) && backup.SequenceEqual(File.ReadAllBytes(file + ".bak")), "Discarding corrupt draft is idempotent and leaves saved notes and backup unchanged");
    }
    static void DirectionalLayoutTests(string root)
    {
        var s = new FileStore(root);
        string file = Path.Combine(root, "workspace.json");
        long note = Note(s, "Layout note"), other = Note(s, "Other note"), folder = Folder(s, "Layout folder");
        string legacyBatch = Json.Serialize(new { nodes = new[] { new { kind = "note", itemId = note, x = 12, y = 34 } } });
        Send(s, "PUT", "/workspace-layout", legacyBatch, 204);
        // Remove the optional member to exercise a real pre-directional workspace.
        var legacyFile = (Dictionary<string, object>)Body(File.ReadAllText(file));
        legacyFile.Remove("graphLayouts");
        File.WriteAllText(file, Json.Serialize(legacyFile));
        s = new FileStore(root);
        string initial = Send(s, "GET", "/workspace-layouts", null, 200);
        var result = (Dictionary<string, object>)Body(initial);
        Check(result["vertical"] == null && result["horizontal"] == null, "Legacy workspace has never-saved directional layouts");
        string legacy = Send(s, "GET", "/workspace-layout", null, 200);
        string untouched = File.ReadAllText(file);
        Check(untouched == Json.Serialize(legacyFile), "Reading legacy workspace does not migrate or overwrite positions");
        using (var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(s, "PUT", "/workspace-layouts/horizontal", "{\"nodes\":[]}", 500);
            Check(initial == Send(s, "GET", "/workspace-layouts", null, 200), "Failed first save retains never-saved direction");
        }
        Send(s, "PUT", "/workspace-layouts/horizontal", "{\"nodes\":[]}", 204);
        result = (Dictionary<string, object>)Body(Send(new FileStore(root), "GET", "/workspace-layouts", null, 200));
        Check(result["vertical"] == null && ((object[])result["horizontal"]).Length == 0, "Empty save persists initialized direction separately from never-saved direction");
        string verticalBatch = Json.Serialize(new { nodes = new[] {
            new { kind = "note", itemId = note, x = 10, y = 20 },
            new { kind = "note", itemId = other, x = 30, y = 40 },
            new { kind = "folder", itemId = folder, x = 50, y = 60 }
        } });
        string horizontalBatch = verticalBatch.Replace("\"x\":10", "\"x\":900").Replace("\"y\":20", "\"y\":800");
        Send(s, "PUT", "/workspace-layouts/vertical", verticalBatch, 204);
        Send(s, "PUT", "/workspace-layouts/horizontal", horizontalBatch, 204);
        Send(s, "PUT", "/workspace-layouts/vertical", legacyBatch, 204);
        result = (Dictionary<string, object>)Body(Send(s, "GET", "/workspace-layouts", null, 200));
        var vertical = ((object[])result["vertical"]).Cast<Dictionary<string, object>>().ToArray();
        var horizontal = ((object[])result["horizontal"]).Cast<Dictionary<string, object>>().ToArray();
        Check(vertical.Length == 3 && vertical.Single(p => (string)p["kind"] == "note" && Convert.ToInt64(p["itemId"]) == note)["x"].ToString() == "12", "Directional save patches only supplied nodes");
        Check(horizontal.Length == 3 && horizontal.Single(p => (string)p["kind"] == "note" && Convert.ToInt64(p["itemId"]) == note)["x"].ToString() == "900", "Directional patch preserves other direction");
        Check(legacy == Send(s, "GET", "/workspace-layout", null, 200), "Directional saves leave legacy coordinates intact");
        string saved = Send(s, "GET", "/workspace-layouts", null, 200), disk = File.ReadAllText(file);
        Check(saved == Send(new FileStore(root), "GET", "/workspace-layouts", null, 200), "Both directional layouts survive reopen");
        Send(s, "PUT", "/workspace-layouts/diagonal", verticalBatch, 400);
        Send(s, "PUT", "/workspace-layouts/vertical", verticalBatch.Replace("\"x\":10", "\"x\":100001"), 400);
        Send(s, "PUT", "/workspace-layouts/vertical", Json.Serialize(new { nodes = new[] {
            new { kind = "note", itemId = note, x = 999, y = 999 },
            new { kind = "note", itemId = 999999L, x = 1, y = 1 }
        } }), 404);
        Send(s, "PUT", "/workspace-layouts/vertical", Json.Serialize(new { nodes = new[] {
            new { kind = "note", itemId = note, x = 999, y = 999 },
            new { kind = "note", itemId = note, x = 1, y = 1 }
        } }), 400);
        Check(saved == Send(s, "GET", "/workspace-layouts", null, 200) && disk == File.ReadAllText(file), "Invalid directional batches leave both memory and disk unchanged");
        using (var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(s, "PUT", "/workspace-layouts/horizontal", legacyBatch, 500);
            Send(s, "DELETE", "/cards/" + note, null, 500);
            Send(s, "DELETE", "/chapters/" + folder, null, 500);
            Check(saved == Send(s, "GET", "/workspace-layouts", null, 200) && disk == File.ReadAllText(file), "Write or delete failure rolls back both directional layouts");
        }
        Check(saved == Send(new FileStore(root), "GET", "/workspace-layouts", null, 200), "Failed directional writes preserve reopened state");
        Check(Directory.GetFiles(root, "*.tmp").Length == 0, "Failed directional writes clean temporary files");
        Send(s, "DELETE", "/cards/" + note, null, 204);
        Send(s, "DELETE", "/chapters/" + folder, null, 204);
        result = (Dictionary<string, object>)Body(Send(new FileStore(root), "GET", "/workspace-layouts", null, 200));
        foreach (string direction in new[] { "vertical", "horizontal" }) {
            var remaining = ((object[])result[direction]).Cast<Dictionary<string, object>>().ToArray();
            Check(remaining.Length == 1 && (string)remaining[0]["kind"] == "note" && Convert.ToInt64(remaining[0]["itemId"]) == other, "Delete cleans " + direction + " while retaining unrelated positions");
        }
        string clean = File.ReadAllText(file);
        var corruptLayouts = new[] {
            "{\"vertical\":[null],\"horizontal\":null}",
            "{\"vertical\":[{\"kind\":\"note\",\"itemId\":999999,\"x\":0,\"y\":0}]}",
            "{\"horizontal\":[{\"kind\":\"folder\",\"itemId\":" + folder + ",\"x\":0,\"y\":0}]}",
            "{\"vertical\":[{\"kind\":\"note\",\"itemId\":" + other + ",\"x\":100001,\"y\":0}]}",
            "{\"vertical\":[{\"kind\":\"note\",\"itemId\":" + other + ",\"x\":\"NaN\",\"y\":0}]}",
            "{\"horizontal\":[{\"kind\":\"note\",\"itemId\":" + other + ",\"x\":0,\"y\":\"Infinity\"}]}",
            "{\"vertical\":[{\"kind\":\"note\",\"itemId\":" + other + ",\"x\":0,\"y\":0},{\"kind\":\"note\",\"itemId\":" + other + ",\"x\":1,\"y\":1}]}",
            "{\"vertical\":\"invalid\"}", "[]", "\"invalid\""
        };
        foreach (string corruptLayout in corruptLayouts) {
            var corrupted = (Dictionary<string, object>)Body(clean);
            corrupted["graphLayouts"] = Body(corruptLayout);
            string invalid = Json.Serialize(corrupted);
            File.WriteAllText(file, invalid);
            bool rejected = false;
            try { new FileStore(root); } catch (InvalidDataException) { rejected = true; }
            Check(rejected && File.ReadAllText(file) == invalid, "Corrupt directional layouts are rejected without overwriting evidence: " + corruptLayout);
        }
        File.WriteAllText(file, clean);
    }
    static FileStore.Position Position(string kind, long id, double x) => new FileStore.Position { kind = kind, itemId = id, x = x, y = x + 1 };
    static string LayoutBatch(params FileStore.Position[] nodes) => Json.Serialize(new { nodes = nodes });
    static void ScopedLayoutTests(string root)
    {
        var s = new FileStore(root);
        string file = Path.Combine(root, "workspace.json");
        long a = Folder(s, "Library A"), b = Folder(s, "Library B"), child = Folder(s, "Child", a);
        long first = Note(s, "A note"), nested = Note(s, "Nested A note"), second = Note(s, "B note"), loose = Note(s, "Unfiled note");
        Send(s, "PUT", "/cards/" + first + "/chapter", Json.Serialize(new { chapterId = a }), 200);
        Send(s, "PUT", "/cards/" + nested + "/chapter", Json.Serialize(new { chapterId = child }), 200);
        Send(s, "PUT", "/cards/" + second + "/chapter", Json.Serialize(new { chapterId = b }), 200);
        string batch = LayoutBatch(Position("folder", a, 10), Position("folder", b, 20), Position("folder", child, 30),
            Position("note", first, 40), Position("note", nested, 50), Position("note", second, 60), Position("note", loose, 70));
        Send(s, "PUT", "/workspace-layout", batch, 204);
        Send(s, "PUT", "/workspace-layouts/vertical", batch, 204);
        Send(s, "PUT", "/workspace-layouts/horizontal", LayoutBatch(Position("note", first, 400), Position("note", second, 600)), 204);
        // Simulate an existing release, which has global positions but no scoped snapshots.
        var old = (Dictionary<string, object>)Body(File.ReadAllText(file)); old.Remove("canvasLayouts");
        File.WriteAllText(file, Json.Serialize(old)); s = new FileStore(root);
        string scopeA = "?scope=folder%3A" + a, scopeB = "?scope=folder:" + b;
        string originalA = Send(s, "GET", "/workspace-layouts" + scopeA, null, 200);
        string originalB = Send(s, "GET", "/workspace-layouts" + scopeB, null, 200);
        string originalUnfiled = Send(s, "GET", "/workspace-layouts?scope=unfiled", null, 200);
        var inherited = Json.Deserialize<FileStore.GraphLayouts>(originalA);
        Check(inherited.vertical.Count == 4 && inherited.vertical.All(p => p.kind == "folder" ? p.itemId == a || p.itemId == child : p.itemId == first || p.itemId == nested), "Folder canvas includes its root, descendants and only their notes");
        Check(Json.Deserialize<FileStore.GraphLayouts>(originalUnfiled).vertical.Single().itemId == loose, "Unfiled canvas contains only unfiled notes");
        string legacyA = Send(s, "GET", "/workspace-layout" + scopeA, null, 200);
        Check(File.ReadAllText(file) == Json.Serialize(old), "Reading missing scoped layouts does not migrate the workspace");
        string global = Send(s, "GET", "/workspace-layouts", null, 200), legacy = Send(s, "GET", "/workspace-layout", null, 200);
        Check(global == Send(s, "GET", "/workspace-layouts?scope=all", null, 200), "Explicit all retains the global layout API");
        foreach (string invalid in new[] { "", "unknown", "folder:0", "folder:-1", "folder:no" })
            Send(s, "GET", "/workspace-layouts?scope=" + invalid, null, 400);
        Send(s, "GET", "/workspace-layout?scope=folder:999999", null, 404);
        Send(s, "PUT", "/workspace-layouts/vertical" + scopeA, LayoutBatch(Position("note", second, 999)), 400);
        Send(s, "PUT", "/workspace-layouts/horizontal?scope=unfiled", LayoutBatch(Position("folder", a, 999)), 400);
        Check(File.ReadAllText(file) == Json.Serialize(old), "Invalid scopes and outside-node writes do not seed or mutate layouts");
        using (var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(s, "PUT", "/workspace-layouts/vertical" + scopeA, LayoutBatch(Position("note", first, 123)), 500);
            Check(originalA == Send(s, "GET", "/workspace-layouts" + scopeA, null, 200) && File.ReadAllText(file) == Json.Serialize(old), "Failed first scoped write rolls back snapshots and coordinates");
        }
        Send(s, "PUT", "/workspace-layouts/vertical?scope=all", LayoutBatch(Position("note", first, 9000), Position("note", second, 9001), Position("note", loose, 9002)), 204);
        Check(originalA == Send(s, "GET", "/workspace-layouts" + scopeA, null, 200)
            && originalB == Send(s, "GET", "/workspace-layouts" + scopeB, null, 200)
            && originalUnfiled == Send(s, "GET", "/workspace-layouts?scope=unfiled", null, 200), "Global rearrangement freezes all existing canvases before updating, including never-visited roots");
        Send(s, "PUT", "/workspace-layout?scope=all", LayoutBatch(Position("note", first, 8000)), 204);
        Check(legacyA == Send(s, "GET", "/workspace-layout" + scopeA, null, 200), "Global legacy writes cannot change scoped legacy seeds");
        global = Send(s, "GET", "/workspace-layouts", null, 200); legacy = Send(s, "GET", "/workspace-layout", null, 200);
        Send(s, "PUT", "/workspace-layouts/vertical" + scopeA, LayoutBatch(Position("note", first, 123)), 204);
        var changedA = Json.Deserialize<FileStore.GraphLayouts>(Send(s, "GET", "/workspace-layouts" + scopeA, null, 200));
        Check(changedA.vertical.Single(p => p.kind == "note" && p.itemId == first).x == 123 && changedA.vertical.Single(p => p.itemId == nested && p.kind == "note").x == 50, "Scoped patch moves only the supplied node");
        Check(Json.Serialize(changedA.horizontal) == Json.Serialize(inherited.horizontal), "Scoped vertical save preserves horizontal arrangement");
        Check(originalB == Send(s, "GET", "/workspace-layouts" + scopeB, null, 200) && global == Send(s, "GET", "/workspace-layouts", null, 200) && legacy == Send(s, "GET", "/workspace-layout", null, 200), "Scoped save leaves other canvases and both global APIs intact");
        string savedA = Send(s, "GET", "/workspace-layouts" + scopeA, null, 200), disk = File.ReadAllText(file);
        Check(savedA == Send(new FileStore(root), "GET", "/workspace-layouts" + scopeA, null, 200), "Scoped direction positions survive reopen");
        using (var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(s, "PUT", "/workspace-layouts/horizontal" + scopeA, LayoutBatch(Position("note", first, 777)), 500);
            Send(s, "DELETE", "/cards/" + first, null, 500);
            Check(savedA == Send(s, "GET", "/workspace-layouts" + scopeA, null, 200) && File.ReadAllText(file) == disk, "Failed scoped save and delete retain previous persisted positions");
        }
        Send(s, "PUT", "/chapters/" + child + "/placement", P(b), 200);
        Check(Json.Deserialize<FileStore.GraphLayouts>(Send(s, "GET", "/workspace-layouts" + scopeA, null, 200)).vertical.Count == 2, "Moving a subtree hides it from its former canvas");
        Send(s, "PUT", "/workspace-layouts/vertical" + scopeA, LayoutBatch(Position("note", nested, 999)), 400);
        Send(s, "PUT", "/workspace-layouts/vertical" + scopeB, LayoutBatch(Position("note", nested, 555)), 204);
        Send(s, "PUT", "/chapters/" + child + "/placement", P(a), 200);
        Check(savedA == Send(s, "GET", "/workspace-layouts" + scopeA, null, 200), "Moving a subtree back restores its prior canvas positions");
        Check(Json.Deserialize<FileStore.GraphLayouts>(Send(s, "GET", "/workspace-layouts" + scopeB, null, 200)).vertical.All(p => p.kind != "note" || p.itemId != nested), "Destination canvas filters moved-out notes too");
        Send(s, "PUT", "/chapters/" + a + "/placement", P(b), 200);
        Check(savedA == Send(new FileStore(root), "GET", "/workspace-layouts" + scopeA, null, 200), "Former root scope remains valid by folder ID after reparenting");
        Send(s, "PUT", "/chapters/" + a + "/placement", P(null), 200);
        Send(s, "DELETE", "/cards/" + first, null, 204);
        var afterDelete = Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file));
        Check(afterDelete.canvasLayouts.Values.All(c => new[] { c.vertical, c.horizontal, c.legacy }.All(list => list == null || list.All(p => p.kind != "note" || p.itemId != first))), "Note deletion cleans every scoped direction and legacy seed");
        long empty = Folder(s, "Disposable library");
        Send(s, "PUT", "/workspace-layouts/horizontal?scope=folder:" + empty, LayoutBatch(Position("folder", empty, 500)), 204);
        Send(s, "DELETE", "/chapters/" + empty, null, 204);
        Check(!Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file)).canvasLayouts.ContainsKey("folder:" + empty), "Deleting an empty library removes its scoped state");
        Send(new FileStore(root), "GET", "/workspace-layouts?scope=folder:" + empty, null, 404);
        string canvases = Json.Serialize(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file)).canvasLayouts);
        var imported = new ReadingImport.Document { format = "zhiyue-html", version = 1, title = "Imported library", folders = new List<FileStore.Folder>(),
            notes = new List<FileStore.Note> { new FileStore.Note { id = 1, question = "Imported", answer = "Body", category = "Test" } }, relations = new List<FileStore.Relation>(), covers = new List<ReadingImport.Cover>() };
        Check(s.ImportReading(imported).status == 201, "Reading import remains compatible with scoped layouts");
        Check(canvases == Json.Serialize(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file)).canvasLayouts), "Import preserves all existing canvas positions");
        string clean = File.ReadAllText(file);
        foreach (string bad in new[] { "{\"all\":{}}", "{\"folder:999999\":{}}", "{\"unfiled\":null}", "{\"unfiled\":{\"vertical\":[null]}}" }) {
            var corrupt = (Dictionary<string, object>)Body(clean); corrupt["canvasLayouts"] = Body(bad); File.WriteAllText(file, Json.Serialize(corrupt));
            bool rejected = false; try { new FileStore(root); } catch (InvalidDataException) { rejected = true; }
            Check(rejected && File.ReadAllText(file) == Json.Serialize(corrupt), "Corrupt scoped layout fails safely without replacing original data");
        }
        File.WriteAllText(file, clean);

        // Legacy-only saves retain null direction markers until a particular canvas direction is saved.
        string legacyRoot = Path.Combine(root, "legacy-only"), legacyFile = Path.Combine(legacyRoot, "workspace.json");
        var legacyStore = new FileStore(legacyRoot); long legacyNote = Note(legacyStore, "Legacy");
        Send(legacyStore, "PUT", "/workspace-layout", LayoutBatch(Position("note", legacyNote, 10)), 204);
        var legacyData = (Dictionary<string, object>)Body(File.ReadAllText(legacyFile)); legacyData.Remove("canvasLayouts"); legacyData.Remove("graphLayouts");
        File.WriteAllText(legacyFile, Json.Serialize(legacyData)); legacyStore = new FileStore(legacyRoot);
        Send(legacyStore, "PUT", "/workspace-layout", LayoutBatch(Position("note", legacyNote, 20)), 204);
        var emptyDirections = Json.Deserialize<FileStore.GraphLayouts>(Send(legacyStore, "GET", "/workspace-layouts?scope=unfiled", null, 200));
        Check(emptyDirections.vertical == null && emptyDirections.horizontal == null, "Legacy seeding keeps both directions never-saved");
        Check(Json.Deserialize<List<FileStore.Position>>(Send(legacyStore, "GET", "/workspace-layout?scope=unfiled", null, 200)).Single().x == 10, "Legacy seed retains coordinates from before the first global write");
        Send(legacyStore, "PUT", "/workspace-layouts/horizontal?scope=unfiled", "{\"nodes\":[]}", 204);
        var initialized = Json.Deserialize<FileStore.GraphLayouts>(Send(new FileStore(legacyRoot), "GET", "/workspace-layouts?scope=unfiled", null, 200));
        Check(initialized.vertical == null && initialized.horizontal.Count == 0, "Empty scoped direction save persists separately from never-saved direction");
    }
    static void LongNoteTests(string root)
    {
        var s = new FileStore(root);
        string longText = new string('汉', 22000);
        long id = Id(Send(s, "POST", "/cards", Json.Serialize(new { question = "Long note", answer = longText, category = "Test" }), 201));
        var reopened = (Dictionary<string, object>)Body(Send(new FileStore(root), "GET", "/cards/" + id, null, 200));
        Check((string)reopened["answer"] == longText, "A Chinese note beyond the old database limit survives reopening without truncation");

        // 349525 three-byte characters plus one ASCII byte is exactly 1 MiB.
        string boundary = new string('汉', 349525) + "a";
        Send(s, "PUT", "/cards/" + id, Json.Serialize(new { question = "Boundary", answer = boundary, category = "Test" }), 200);
        reopened = (Dictionary<string, object>)Body(Send(new FileStore(root), "GET", "/cards/" + id, null, 200));
        Check((string)reopened["answer"] == boundary, "The UTF-8 boundary is accepted on update and reload");
        string before = File.ReadAllText(Path.Combine(root, "workspace.json"));
        string error = Send(s, "PUT", "/cards/" + id, Json.Serialize(new { question = "Must not replace", answer = boundary + "b", category = "Test" }), 400);
        Check(error.Contains("正文") && error.Contains("1 MiB") && error.Contains("1 字节"), "Oversize feedback identifies the field, limit and excess");
        Send(s, "POST", "/cards", Json.Serialize(new { question = "Too large", answer = boundary + "😀", category = "Test" }), 400);
        Check(before == File.ReadAllText(Path.Combine(root, "workspace.json")), "Rejected long bodies neither replace a note nor allocate another note");

        string ascii = new string('x', 1048576);
        string baseline = Json.Serialize(new { question = "ASCII boundary", answer = ascii, category = "Test" });
        Send(s, "PUT", "/cards/" + id, baseline, 200);
        Send(s, "PUT", "/editor-draft", Draft(ascii + " draft", id, null, baseline), 200);
        var draft = (Dictionary<string, object>)Body(Send(new FileStore(root), "GET", "/editor-draft", null, 200));
        Check((string)draft["answer"] == ascii + " draft" && (string)draft["baseline"] == baseline, "Editing a maximum-size note keeps a recoverable draft including its baseline");
    }
    static void AiEditTests(string root)
    {
        Check(FileStore.ReadSavedSnapshot(root).notes.Count == 0 && !Directory.Exists(root), "AI read of a missing workspace creates no directory");
        var store = new FileStore(root);
        long plain = Note(store, "旧版"), target = Note(store, "目标");
        string oldAnswer = "重复 重复 [标签](note:" + target + ") 唯一";
        Send(store, "PUT", "/cards/" + plain, Json.Serialize(new { question = "旧版", answer = oldAnswer, category = "Java" }), 200);
        string dataFile = Path.Combine(root, "workspace.json"), draftFile = Path.Combine(root, "editor-draft.json");
        string persisted = File.ReadAllText(dataFile);
        DateTime modified = File.GetLastWriteTimeUtc(dataFile);
        FileStore.Note ReadNote(long id) => FileStore.ReadSavedSnapshot(root).notes.Single(n => n.id == id);
        var note = ReadNote(plain);
        string rev = AiNotes.Revision(note);
        AiNotes.ValidateEdit(note, rev, "replace", "唯一", "新词");
        Check(note.answer == oldAnswer && File.ReadAllText(dataFile) == persisted && File.GetLastWriteTimeUtc(dataFile) == modified,
            "AI preparation does not modify the note, persisted content or timestamp");
        void Reject(string mode, string original, string updated) {
            bool rejected = false;
            try { AiNotes.ValidateEdit(note, AiNotes.Revision(note), mode, original, updated); } catch (InvalidDataException) { rejected = true; }
            Check(rejected, "AI preview should reject " + mode);
            Check(store.ApplyAiEdit(note.id, AiNotes.Revision(note), mode, original, updated).status == 400, "Application rejects the same edit");
        }
        Reject("replace", "重复", "新");
        Reject("replace", "唯一", "唯一");
        Reject("replace", "标签", "另一个词");
        Reject("replace", "找不到", "新");
        Reject("append", "多余参数", "新");
        Reject("append", null, " \n ");
        Reject("append", null, new string('x', 16001));
        Reject("append", null, "危险\0字符");
        Reject("append", null, "\udc00");
        Reject("replace", "\ud800", "X");
        Reject("delete", "原文", "X");
        Check(File.ReadAllText(dataFile) == persisted, "Rejected proposals leave the entire library unchanged");
        long folder = Folder(store, "知识点");
        Send(store, "PUT", "/cards/" + plain + "/chapter", Json.Serialize(new { chapterId = folder }), 200);
        Check(store.ApplyAiEdit(plain, rev, "replace", "唯一", "新词").status == 409, "Moving a note invalidates its proposal");
        rev = AiNotes.Revision(ReadNote(plain));
        Send(store, "PUT", "/editor-draft", Draft("未保存", plain), 200);
        Check(!ReadNote(plain).answer.Contains("未保存") && store.ApplyAiEdit(plain, rev, "append", null, "草稿").status == 409, "Saved snapshot excludes draft and draft blocks apply");
        File.WriteAllText(draftFile, "invalid json");
        Check(store.ApplyAiEdit(plain, rev, "append", null, "草稿").status == 409 && File.ReadAllText(draftFile) == "invalid json", "Unreadable draft blocks without clearing");
        Send(store, "PUT", "/editor-draft", Draft("其他草稿", target), 200);
        Check(store.ApplyAiEdit(plain, rev, "replace", "唯一", "新词😀").status == 200, "Unrelated draft permits a unique legacy replacement");
        Check(store.ApplyAiEdit(plain, rev, "replace", "唯一", "新词😀").status == 409, "Reapplying an old revision conflicts");
        note = ReadNote(plain);
        Check(note.richBody == null && note.chapterId == folder && note.answer == oldAnswer.Replace("唯一", "新词😀"), "Legacy format, link, folder and target text survive");
        Check(File.ReadAllText(draftFile).Contains("其他草稿"), "Unrelated draft retained");
        Send(store, "DELETE", "/editor-draft", null, 204);

        string image = (string)((Dictionary<string, object>)Body(Send(store, "POST", "/body-images", Json.Serialize(new { dataUrl = ImageUrl(ImageFormat.Png) }), 201)))["id"];
        string rich = Json.Serialize(new { ops = new object[] {
            new { insert = "note加粗", attributes = new { bold = true } }, new { insert = "链接", attributes = new { noteLink = plain } },
            new { insert = new { image }, attributes = new { width = "60%", imageLayout = "wrap-left" } }, new { insert = "\n", attributes = new { header = 2 } }
        } });
        Send(store, "PUT", "/cards/" + target, Json.Serialize(new { question = "富文本", answer = "", category = "Java", richBody = rich }), 200);
        Send(store, "PUT", "/cards/" + target + "/relations/" + plain, null, 204);
        Send(store, "PUT", "/cards/" + target + "/cover", Json.Serialize(new { dataUrl = ImageUrl(ImageFormat.Png) }), 204);
        string cover = Send(store, "GET", "/cards/" + target + "/cover", null, 200);
        string relations = Send(store, "GET", "/note-relations", null, 200);
        using (var lockedImage = new FileStream(Path.Combine(root, "assets", image), FileMode.Open, FileAccess.Read, FileShare.None))
            note = ReadNote(target);
        Check(note.richBody.Contains(image), "Snapshot reads saved text independently of locked assets");
        Reject("replace", "note", "unique only outside projected link markup");
        Reject("replace", "粗链", "跨格式");
        Reject("replace", "[图片]", "文字");
        Reject("replace", "加粗", "跨\n行");
        Check(store.ApplyAiEdit(target, AiNotes.Revision(note), "replace", "链", "新链").status == 200, "Unique replacement within one link run succeeds");
        note = ReadNote(target);
        Check(note.richBody == RichBody.Normalize(rich.Replace("链接", "新链接")), "Replacing link label preserves target, image layout, heading and all other runs");
        Check(store.ApplyAiEdit(target, AiNotes.Revision(note), "append", "", "另起一段").status == 200, "Rich append succeeds");
        var after = ReadNote(target);
        var ops = (object[])((Dictionary<string, object>)Body(after.richBody))["ops"];
        var previous = (object[])((Dictionary<string, object>)Body(note.richBody))["ops"];
        Check(ops.Length == previous.Length + 1 && Json.Serialize(ops.Take(previous.Length)) == Json.Serialize(previous)
            && Json.Serialize(ops.Last()) == Json.Serialize(new { insert = "另起一段\n" }) && after.answer == note.answer + "\n另起一段", "Append preserves paragraph terminator/heading and adds an unformatted paragraph");
        Check(Send(store, "GET", "/cards/" + target + "/cover", null, 200) == cover && Send(store, "GET", "/note-relations", null, 200) == relations,
            "AI edits preserve cover and graph relations");

        string escaped = Json.Serialize(new { ops = new object[] {
            new { insert = "a", attributes = new { noteLink = 7 } }, new { insert = " " },
            new { insert = "[a]", attributes = new { noteLink = 9 } }, new { insert = "\n" }
        } });
        Send(store, "PUT", "/cards/" + target, Json.Serialize(new { question = "链接歧义", answer = "", category = "Java", richBody = escaped }), 200);
        note = ReadNote(target);
        Check(note.answer == @"[a](note:7) [\[a\]](note:9)", "Fixture contains a unique projected match and a different unique visible match");
        Reject("replace", "[a]", "X");
        Check(ReadNote(target).richBody == note.richBody, "Ambiguous projection leaves both linked labels untouched");

        Send(store, "PUT", "/cards/" + plain, Json.Serialize(new { question = "相同编号", answer = "intro[old](note:7)", category = "Java" }), 200);
        note = ReadNote(plain);
        Reject("replace", "intro", @"[fake](note:7)\");
        Reject("append", "", "[fake](note:7)");
        Check(store.ApplyAiEdit(plain, AiNotes.Revision(note), "replace", "intro", "longer prefix").status == 200,
            "Legacy links may shift by the exact replacement length");
    }

    static void MultipleDraftTests(string root)
    {
        var store = new FileStore(root);
        long first = Note(store, "First"), second = Note(store, "Second");
        string a = new string('a', 32), b = new string('b', 32);
        string old = Send(store, "PUT", "/editor-draft", Draft("legacy"), 200);
        string pending = Send(store, "PUT", "/editor-drafts/" + a, Draft("unfinished", first), 200);
        string another = Send(store, "PUT", "/editor-drafts/" + b, Draft("untitled"), 200);
        store = new FileStore(root);
        Check(((object[])Body(Send(store, "GET", "/editor-drafts", null, 200))).Length == 3, "List includes old and new drafts");
        Check(Send(store, "GET", "/editor-drafts/legacy", null, 200) == old, "The old draft is recoverable without migration");
        Check(Send(store, "GET", "/editor-drafts/" + a, null, 200) == pending, "Existing-note draft survives reopening");
        Check(Send(store, "GET", "/editor-drafts/" + b, null, 200) == another, "New note draft survives reopening");
        Send(store, "PUT", "/editor-drafts/not-a-key", Draft(), 400);
        Send(store, "DELETE", "/editor-drafts/workspace.json", null, 400);
        var note = Json.Deserialize<FileStore.Note>(Send(store, "GET", "/cards/" + first, null, 200));
        Check(store.ApplyAiEdit(first, AiNotes.Revision(note), "append", null, "protected").status == 409, "AI honors a matching draft even alongside other drafts");
        note = Json.Deserialize<FileStore.Note>(Send(store, "GET", "/cards/" + second, null, 200));
        Check(store.ApplyAiEdit(second, AiNotes.Revision(note), "append", null, "unrelated").status == 200, "Unrelated drafts allow an AI edit");
        string path = Path.Combine(root, "editor-draft-" + a + ".json");
        using (var locked = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(store, "PUT", "/editor-drafts/" + a, Draft("rejected"), 500);
            Send(store, "DELETE", "/editor-drafts/" + a, null, 500);
            Check(Send(store, "GET", "/editor-drafts/" + a, null, 200) == pending, "Failed overwrite and deletion preserve the original draft");
        }
        File.WriteAllText(path, "broken");
        string list = Send(store, "GET", "/editor-drafts", null, 200);
        Check(list.Contains("unreadable") && list.Contains("untitled"), "One corrupt draft does not hide the others");
        Send(store, "DELETE", "/editor-drafts/" + b, null, 204);
        Send(store, "GET", "/editor-drafts/" + b, null, 204);
        Check(File.ReadAllText(path) == "broken" && Send(store, "GET", "/editor-draft", null, 200) == old, "Discard affects only the chosen key");
        Send(store, "DELETE", "/editor-drafts/legacy", null, 204);
        Send(store, "DELETE", "/editor-drafts/" + a, null, 204);
        Check(Send(new FileStore(root), "GET", "/editor-drafts", null, 200) == "[]", "All drafts explicitly removed");
        string rich = Json.Serialize(new { ops = new object[] { new { insert = new { formula = "x^2" } }, new { insert = "\n" } } });
        string formula = Send(store, "PUT", "/editor-drafts/" + a, Json.Serialize(new {
            noteId = first, folderId = (long?)null, question = "Formula", category = "Math", richBody = rich, baseline = (string)null
        }), 200);
        Check(Send(new FileStore(root), "GET", "/editor-drafts/" + a, null, 200) == formula, "A version-four rich draft is recoverable after restart");
    }

    static void TrashTests(string root)
    {
        var store = new FileStore(root);
        string file = Path.Combine(root, "workspace.json");
        long folder = Folder(store, "Folder"), first = Note(store, "One"), second = Note(store, "Two");
        string path = "/cards/" + first, trash = "/trash/" + first;
        string card = Send(store, "PUT", path + "/chapter", Json.Serialize(new { chapterId = folder }), 200);
        string review = Send(store, "POST", path + "/reviews", "{\"remembered\":false}", 201);
        Send(store, "PUT", path + "/relations/" + second, null, 204);
        string relation = Send(store, "GET", "/note-relations", null, 200);
        Send(store, "PUT", path + "/cover", Json.Serialize(new { dataUrl = ImageUrl(ImageFormat.Png) }), 204);
        string cover = Send(store, "GET", path + "/cover", null, 200);
        string scope = "?scope=folder:" + folder;
        string[] layouts = { "/workspace-layout", "/workspace-layouts/vertical", "/workspace-layouts/horizontal" };
        int x = 10;
        foreach (string suffix in new[] { "", scope }) foreach (string layout in layouts)
            Send(store, "PUT", layout + suffix, Json.Serialize(new { nodes = new[] { new { kind = "note", itemId = first, x = ++x, y = 20 } } }), 204);
        var expected = new[] { "/workspace-layout", "/workspace-layouts", "/workspace-layout" + scope, "/workspace-layouts" + scope }
            .ToDictionary(url => url, url => Send(store, "GET", url, null, 200));
        var old = (Dictionary<string, object>)Body(File.ReadAllText(file));
        old.Remove("trash");
        string original = Json.Serialize(old);
        File.WriteAllText(file, original);
        store = new FileStore(root);
        Check(Send(store, "GET", "/trash", null, 200) == "[]" && File.ReadAllText(file) == original, "Opening a legacy library never rewrites it");
        Send(store, "DELETE", path, null, 204);
        Send(store, "GET", path, null, 404);
        Check(Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file)).version == 4, "First deletion prevents older writers from dropping trash");
        var export = (FileStore.ReadingSnapshot)store.PrepareReadingExport(Body("{\"scope\":\"all\"}")).body;
        Check(export.notes.All(n => n.id != first) && !export.coverDataUrls.ContainsKey(first), "Sharing the workspace excludes trash contents and images");
        Check(Send(store, "GET", "/trash", null, 200).Contains("One"), "Trash lists deleted items");
        long third = Note(store, "New note");
        Send(store, "POST", "/cards/" + third + "/reviews", "{\"remembered\":true}", 201);
        store = new FileStore(root);
        using (var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Send(store, "POST", trash + "/restore", null, 500);
            Send(store, "DELETE", trash, null, 500);
            Send(store, "GET", path, null, 404);
            Check(Send(store, "GET", "/trash", null, 200).Contains("One"), "Failed restore and purge retain the complete trash item");
        }
        Send(store, "POST", trash + "/restore", null, 200);
        Send(store, "POST", trash + "/restore", null, 404);
        store = new FileStore(root);
        Check(Send(store, "GET", path, null, 200) == card, "Restore keeps the original note and folder");
        Check(Send(store, "GET", path + "/reviews", null, 200) == "[" + review + "]", "Restore retains review identity and time");
        Check(Send(store, "GET", "/note-relations", null, 200) == relation, "Restore reconnects related notes");
        Check(Send(store, "GET", path + "/cover", null, 200) == cover, "Restore recovers the same cover after multiple backup rotations");
        foreach (var pair in expected) Check(Send(store, "GET", pair.Key, null, 200) == pair.Value, "Restore all layout scopes and directions " + pair.Key);
        Check(Send(store, "GET", "/cards/" + third, null, 200).Contains("New note"), "Restore preserves subsequent edits");
        Send(store, "DELETE", path, null, 204);
        Send(store, "DELETE", "/chapters/" + folder, null, 204);
        Send(store, "DELETE", "/cards/" + second, null, 204);
        Send(store, "POST", trash + "/restore", null, 200);
        store = new FileStore(root);
        Check(Send(store, "GET", path, null, 200).Contains("\"chapterId\":null"), "Missing original folder falls back to unfiled");
        Check(Send(store, "GET", "/note-relations", null, 200) == "[]", "While the other endpoint is deleted there is no active edge");
        Send(store, "POST", "/trash/" + second + "/restore", null, 200);
        Check(Send(store, "GET", "/note-relations", null, 200) == relation, "Both endpoints restored in deletion order recover one edge");
        Send(store, "DELETE", path, null, 204);
        Send(store, "DELETE", "/cards/" + second, null, 204);
        Send(store, "DELETE", "/trash/" + second, null, 204);
        store = new FileStore(root);
        Send(store, "POST", "/trash/" + second + "/restore", null, 404);
        Send(store, "POST", trash + "/restore", null, 200);
        Check(Send(store, "GET", "/note-relations", null, 200) == "[]", "Purge removes dangling edges from another trash item");
        Send(store, "DELETE", path, null, 204);
        var corrupt = Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file));
        corrupt.trash.Single().note.id = third;
        string damaged = Json.Serialize(corrupt);
        File.WriteAllText(file, damaged);
        bool rejected = false;
        try { new FileStore(root); } catch (InvalidDataException) { rejected = true; }
        Check(rejected && File.ReadAllText(file) == damaged, "Conflicting trash IDs cannot overwrite live notes");
    }

    static void Main()
    {
        string root = Path.Combine(Path.GetTempPath(), "study-review-storage-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            AiEditTests(Path.Combine(root, "ai-edits"));
            LongNoteTests(Path.Combine(root, "long-notes"));
            DirectionalLayoutTests(Path.Combine(root, "directional-layouts"));
            ScopedLayoutTests(Path.Combine(root, "scoped-layouts"));
            EditorDraftTests(Path.Combine(root, "editor-draft"));
            MultipleDraftTests(Path.Combine(root, "multiple-drafts"));
            TrashTests(Path.Combine(root, "trash"));
            FolderManagementTests(Path.Combine(root, "folder-management"));
            FolderPropertiesTests(Path.Combine(root, "folder-properties"));
            var s = new FileStore(root);
            Check(Send(s, "GET", "/cards", null, 200) == "[]", "Initial notes must be empty");
            long one = Note(s, "One"), two = Note(s, "Two");
            Send(s, "PUT", "/cards/" + one, "{\"question\":\"New title\",\"answer\":\"Changed\",\"category\":\"Java\"}", 200);
            Check(Send(s, "GET", "/cards/search?keyword=New", null, 200).Contains("New title"), "Search result");
            Send(s, "GET", "/cards/by-category?category=Java", null, 200);
            Send(s, "POST", "/cards", "{\"question\":\" \"}", 400);
            string review = Send(s, "POST", "/cards/" + one + "/reviews", "{\"remembered\":false}", 201);
            string otherReview = Send(s, "POST", "/cards/" + two + "/reviews", "{\"remembered\":true}", 201);
            long first = Folder(s, "Java"), second = Folder(s, "DB"), child = Folder(s, "String", first), sibling = Folder(s, "Collection", first);
            string card = Send(s, "PUT", "/cards/" + one + "/chapter", "{\"chapterId\":" + child + "}", 200);
            Send(s, "PUT", "/chapters/" + sibling + "/placement", P(first, child), 200);
            var ordered = (object[])Body(Send(s, "GET", "/chapters/all", null, 200));
            Check(ordered.Cast<Dictionary<string, object>>().Single(f => Convert.ToInt64(f["id"]) == sibling)["position"].ToString() == "1", "Sibling reorder");
            Send(s, "PUT", "/chapters/" + child + "/placement", P(second), 200);
            string before = Send(s, "GET", "/chapters/all", null, 200);
            Send(s, "PUT", "/chapters/" + second + "/placement", P(child), 409);
            Send(s, "PUT", "/chapters/" + first + "/placement", P(first), 409);
            Send(s, "PUT", "/chapters/" + child + "/placement", "{}", 400);
            Send(s, "PUT", "/chapters/" + child + "/placement", "{\"parentId\":\"1\"}", 400);
            Send(s, "PUT", "/chapters/" + child + "/placement", P(999999), 404);
            Check(before == Send(s, "GET", "/chapters/all", null, 200), "Invalid placement must not write");
            Check(card == Send(s, "GET", "/cards/" + one, null, 200), "Folder move preserves note");
            Send(s, "PUT", "/cards/" + two + "/relations/" + one, null, 204);
            Send(s, "PUT", "/cards/" + one + "/relations/" + two, null, 204);
            string relations = Send(s, "GET", "/note-relations", null, 200);
            Check(((object[])Body(relations)).Length == 1, "Undirected edge deduplication");
            Send(s, "DELETE", "/cards/" + two + "/relations/" + one, null, 204);
            Send(s, "DELETE", "/cards/" + one + "/relations/" + two, null, 204);
            Check(card == Send(s, "GET", "/cards/" + one, null, 200), "Removing relation preserves note");
            Send(s, "PUT", "/cards/" + two + "/relations/" + one, null, 204);
            Send(s, "PUT", "/workspace-layout", "{\"nodes\":[{\"kind\":\"note\",\"itemId\":" + one + ",\"x\":12.5,\"y\":-30},{\"kind\":\"folder\",\"itemId\":" + first + ",\"x\":0,\"y\":100000}]}", 204);
            string layout = Send(s, "GET", "/workspace-layout", null, 200);
            Send(s, "PUT", "/workspace-layout", "{\"nodes\":[{\"kind\":\"note\",\"itemId\":" + one + ",\"x\":99,\"y\":99},{\"kind\":\"note\",\"itemId\":99999,\"x\":0,\"y\":0}]}", 404);
            Send(s, "PUT", "/workspace-layout", "{\"nodes\":[{\"kind\":\"note\",\"itemId\":" + one + ",\"x\":100001,\"y\":0}]}", 400);
            Check(layout == Send(s, "GET", "/workspace-layout", null, 200), "Layout batch atomicity");
            Send(s, "GET", "/cards/" + one + "/cover", null, 204);
            Send(s, "PUT", "/cards/" + one + "/cover", Json.Serialize(new { dataUrl = ImageUrl(ImageFormat.Png) }), 204);
            string cover = Send(s, "GET", "/cards/" + one + "/cover", null, 200);
            Send(s, "PUT", "/cards/" + one + "/cover", "{\"dataUrl\":\"data:image/png;base64,YWJj\"}", 400);
            Send(s, "PUT", "/cards/" + one + "/cover", Json.Serialize(new { dataUrl = "data:image/png;base64," + Convert.ToBase64String(new byte[5 * 1024 * 1024 + 1]) }), 413);
            Check(cover == Send(s, "GET", "/cards/" + one + "/cover", null, 200), "Invalid cover retains original");
            Send(s, "PUT", "/cards/" + one + "/cover", Json.Serialize(new { dataUrl = ImageUrl(ImageFormat.Jpeg, 3) }), 204);
            cover = Send(s, "GET", "/cards/" + one + "/cover", null, 200);
            var backup = (Dictionary<string, object>)Body(File.ReadAllText(Path.Combine(root, "workspace.json.bak")));
            var backupCover = (Dictionary<string, object>)((object[])backup["covers"])[0];
            Check(File.Exists(Path.Combine(root, "assets", (string)backupCover["file"])), "Backup JSON cover remains recoverable");
            string savedBeforeDelete = File.ReadAllText(Path.Combine(root, "workspace.json"));
            using (var locked = new FileStream(Path.Combine(root, "workspace.json"), FileMode.Open, FileAccess.Read, FileShare.Read)) {
                Send(s, "PUT", "/cards/" + one, "{\"question\":\"Must not commit\",\"answer\":\"Failed write\",\"category\":\"Java\"}", 500);
                Check(card == Send(s, "GET", "/cards/" + one, null, 200), "Failed persistence preserves in-memory note");
                Send(s, "PUT", "/cards/" + one + "/cover", Json.Serialize(new { dataUrl = ImageUrl(ImageFormat.Png, 4) }), 500);
                Check(cover == Send(s, "GET", "/cards/" + one + "/cover", null, 200), "Failed persistence preserves cover");
                Send(s, "DELETE", "/cards/" + one, null, 500);
                Check(card == Send(s, "GET", "/cards/" + one, null, 200), "Failed delete preserves note");
                Check("[" + review + "]" == Send(s, "GET", "/cards/" + one + "/reviews", null, 200), "Failed delete preserves review");
                Check(relations == Send(s, "GET", "/note-relations", null, 200), "Failed delete preserves relation");
                Check(layout == Send(s, "GET", "/workspace-layout", null, 200), "Failed delete preserves layout");
                Check(cover == Send(s, "GET", "/cards/" + one + "/cover", null, 200), "Failed delete preserves cover");
                Check(savedBeforeDelete == File.ReadAllText(Path.Combine(root, "workspace.json")), "Failed delete preserves entire saved workspace");
            }
            s = new FileStore(root);
            Check(card == Send(s, "GET", "/cards/" + one, null, 200), "Note survives reopen");
            Check(layout == Send(s, "GET", "/workspace-layout", null, 200), "Layout survives reopen");
            Check(relations == Send(s, "GET", "/note-relations", null, 200), "Relation survives reopen");
            Check(cover == Send(s, "GET", "/cards/" + one + "/cover", null, 200), "Cover survives reopen");
            Check(Send(s, "GET", "/cards/" + one + "/reviews", null, 200).Contains("false"), "Review survives reopen");
            long third = Note(s, "Third");
            Check(third > two, "IDs persist");
            Send(s, "GET", "/workspace-info", null, 200);
            Send(s, "GET", "/unknown", null, 404);
            Send(s, "DELETE", "/cards/" + one + "/cover", null, 204);
            Send(s, "GET", "/cards/" + one + "/cover", null, 204);
            Send(s, "PUT", "/cards/" + one + "/cover", Json.Serialize(new { dataUrl = ImageUrl(ImageFormat.Png) }), 204);
            Send(s, "DELETE", "/reviews/" + Id(review), null, 404);
            string otherNote = Send(s, "GET", "/cards/" + two, null, 200);
            Send(s, "DELETE", "/cards/" + one, null, 204);
            Send(s, "GET", "/cards/" + one, null, 404);
            Send(s, "GET", "/cards/" + one + "/reviews", null, 404);
            Check(Send(s, "GET", "/note-relations", null, 200) == "[]", "Delete note cleans relations");
            var afterDelete = Json.Deserialize<FileStore.Workspace>(File.ReadAllText(Path.Combine(root, "workspace.json")));
            Check(afterDelete.notes.All(n => n.id != one) && afterDelete.reviews.All(r => r.cardId != one), "Delete persists note and review removal together");
            Check(afterDelete.layout.All(p => p.kind != "note" || p.itemId != one) && afterDelete.covers.All(c => c.cardId != one), "Delete cleans layout and cover references");
            Check(afterDelete.layout.Any(p => p.kind == "folder" && p.itemId == first), "Delete preserves other layout");
            Check(otherNote == Send(s, "GET", "/cards/" + two, null, 200), "Delete preserves other note");
            Check("[" + otherReview + "]" == Send(s, "GET", "/cards/" + two + "/reviews", null, 200), "Delete preserves other review");
            s = new FileStore(root);
            Send(s, "GET", "/cards/" + one, null, 404);
            Check(otherNote == Send(s, "GET", "/cards/" + two, null, 200), "Other note survives reopen after delete");
            Check("[" + otherReview + "]" == Send(s, "GET", "/cards/" + two + "/reviews", null, 200), "Other review survives reopen after delete");
            Check(Send(s, "GET", "/note-relations", null, 200) == "[]", "Deleted relation stays removed after reopen");
            Check(Json.Serialize(afterDelete.layout) == Send(s, "GET", "/workspace-layout", null, 200), "Remaining layout survives reopen after delete");
            Send(s, "DELETE", "/cards/" + third, null, 204);
            Check(File.Exists(Path.Combine(root, "workspace.json.bak")), "Backup exists");
            File.WriteAllText(Path.Combine(root, "workspace.json"), "broken-json");
            bool rejected = false;
            try { new FileStore(root); } catch (InvalidDataException) { rejected = true; }
            Check(rejected && File.ReadAllText(Path.Combine(root, "workspace.json")) == "broken-json", "Corruption must remain untouched");
            var futureData = (Dictionary<string, object>)Body(File.ReadAllText(Path.Combine(root, "workspace.json.bak")));
            futureData["version"] = 999;
            string future = Json.Serialize(futureData);
            File.WriteAllText(Path.Combine(root, "workspace.json"), future);
            rejected = false;
            try { new FileStore(root); } catch (InvalidDataException) { rejected = true; }
            Check(rejected && File.ReadAllText(Path.Combine(root, "workspace.json")) == future, "Unknown version must remain untouched");
            Console.WriteLine("PASS: " + checks + " storage assertions; isolated directory: " + root);
        } catch (Exception error) { Console.Error.WriteLine("FAIL after " + checks + " assertions: " + error); Environment.ExitCode = 1; }
    }
}
