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
    static void Main()
    {
        string root = Path.Combine(Path.GetTempPath(), "study-review-storage-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            FolderManagementTests(Path.Combine(root, "folder-management"));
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
            string future = File.ReadAllText(Path.Combine(root, "workspace.json.bak")).Replace("\"version\":1", "\"version\":999");
            File.WriteAllText(Path.Combine(root, "workspace.json"), future);
            rejected = false;
            try { new FileStore(root); } catch (InvalidDataException) { rejected = true; }
            Check(rejected && File.ReadAllText(Path.Combine(root, "workspace.json")) == future, "Unknown version must remain untouched");
            Console.WriteLine("PASS: " + checks + " storage assertions; isolated directory: " + root);
        } catch (Exception error) { Console.Error.WriteLine("FAIL after " + checks + " assertions: " + error); Environment.ExitCode = 1; }
    }
}
