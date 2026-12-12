using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace StudyReviewDesktop
{
    public class ApiResponse { public int status; public object body; }

    public partial class FileStore
    {
        const int CoverLimit = 5 * 1024 * 1024;
        internal const int NoteBodyLimit = 1024 * 1024;
        const int DraftBodyLimit = 2 * 1024 * 1024;
        // A baseline contains JSON-escaped text; leave room for editing an oversized draft.
        const int DraftBaselineLimit = 8 * 1024 * 1024;
        readonly object gate = new object();
        readonly string directory;
        readonly string dataFile;
        readonly string draftFile;
        readonly string assets;
        static JavaScriptSerializer Serializer() => new JavaScriptSerializer { MaxJsonLength = 128 * 1024 * 1024, RecursionLimit = 100 };
        readonly JavaScriptSerializer json = Serializer();
        Workspace state;

        public FileStore(string directory)
        {
            this.directory = Path.GetFullPath(directory);
            dataFile = Path.Combine(this.directory, "workspace.json");
            draftFile = Path.Combine(this.directory, "editor-draft.json");
            assets = Path.Combine(this.directory, "assets");
            state = ReadSavedSnapshot(this.directory);
            Directory.CreateDirectory(this.directory);
            Directory.CreateDirectory(assets);
        }

        internal static Workspace ReadSavedSnapshot(string directory)
        {
            string file = Path.Combine(Path.GetFullPath(directory), "workspace.json");
            try {
                // Keep one generation open while the desktop can atomically replace its file.
                using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var reader = new StreamReader(stream, Encoding.UTF8)) {
                    var workspace = Serializer().Deserialize<Workspace>(reader.ReadToEnd());
                    ValidateLoaded(workspace);
                    return workspace;
                }
            } catch (FileNotFoundException) { return NewWorkspace(); }
            catch (DirectoryNotFoundException) { return NewWorkspace(); }
            catch (Exception error) when (error is ArgumentException || error is InvalidOperationException || error is FormatException || error is OverflowException || error is InvalidDataException) {
                throw new InvalidDataException("知识库文件损坏或版本不受支持，已保留原文件。请从 workspace.json.bak 恢复备份。", error);
            }
        }

        public ApiResponse Handle(string method, string path, object body)
        {
            lock (gate) {
                var createdAssets = new List<string>();
                try {
                    if (string.IsNullOrEmpty(path) || !path.StartsWith("/", StringComparison.Ordinal)) Fail(400, "命令路径无效");
                    // Reads and regular 600 ms draft writes do not need a copy of all notes and trash.
                    var pending = new Lazy<Workspace>(() => json.Deserialize<Workspace>(json.Serialize(state)));
                    bool changed = false;
                    ApiResponse result = Dispatch(pending, method, path, body, ref changed, createdAssets);
                    if (changed) {
                        var next = pending.Value;
                        next.version = Math.Max(next.version, next.notes.Select(n => RichBody.StorageVersion(n.richBody)).DefaultIfEmpty(1).Max());
                        Persist(next);
                        var previous = state;
                        state = next;
                        // The backup JSON still references the previous cover, so keep both generations.
                        var keep = new HashSet<string>(CoverFiles(next).Concat(CoverFiles(previous)), StringComparer.OrdinalIgnoreCase);
                        try {
                            foreach (string file in Directory.GetFiles(assets)) {
                                string name = Path.GetFileName(file);
                                if (Regex.IsMatch(name, "^[a-f0-9]{32}\\.(png|jpg)$") && !keep.Contains(name)) TryDelete(file);
                            }
                        } catch (IOException) { } catch (UnauthorizedAccessException) { } catch (System.Security.SecurityException) { }
                    }
                    return new ApiResponse { status = result.status, body = result.body == null ? null : json.DeserializeObject(json.Serialize(result.body)) };
                } catch (CommandError error) {
                    foreach (string file in createdAssets) TryDelete(file);
                    return Reply(error.Status, new { message = error.Message });
                } catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) {
                    foreach (string file in createdAssets) TryDelete(file);
                    return Reply(500, new { message = "本地文件读写失败，未确认保存。" + error.Message });
                }
            }
        }

        public ApiResponse PrepareReadingExport(object body)
        {
            lock (gate) {
                try {
                    var input = Fields(body);
                    string scope = Text(input, "scope", 10);
                    IEnumerable<Note> selected;
                    var selectedFolders = new HashSet<long>();
                    string title;
                    if (scope == "note") {
                        Note note = FindNote(state, RequiredId(input, "noteId"));
                        selected = new[] { note }; title = note.question;
                    } else if (scope == "folder") {
                        long? id = OptionalId(input, "folderId", true);
                        title = id.HasValue ? FindFolder(state, id.Value).name : "未归类笔记";
                        var included = new HashSet<long>();
                        if (id.HasValue) {
                            var children = state.folders.Where(f => f.parentId.HasValue).ToLookup(f => f.parentId.Value);
                            var pending = new Queue<long>(); pending.Enqueue(id.Value);
                            while (pending.Count > 0) {
                                long current = pending.Dequeue(); included.Add(current);
                                foreach (var child in children[current]) pending.Enqueue(child.id);
                            }
                            selectedFolders.UnionWith(included);
                        }
                        selected = state.notes.Where(n => id.HasValue ? n.chapterId.HasValue && included.Contains(n.chapterId.Value) : !n.chapterId.HasValue);
                    } else if (scope == "all") { selected = state.notes; title = "我的知识库"; selectedFolders.UnionWith(state.folders.Select(f => f.id)); }
                    else { Fail(400, "导出范围应为 note、folder 或 all"); return null; }

                    var snapshot = new ReadingSnapshot { title = title };
                    var contentFolders = new HashSet<long>(selectedFolders);
                    var folders = state.folders.ToDictionary(f => f.id);
                    foreach (var note in selected.OrderBy(n => n.id)) {
                        snapshot.notes.Add(new Note { id = note.id, question = note.question, answer = note.answer, category = note.category, chapterId = note.chapterId, richBody = note.richBody });
                        var path = new List<string>();
                        for (long? cursor = note.chapterId; cursor.HasValue; cursor = folders[cursor.Value].parentId) { path.Add(folders[cursor.Value].name); selectedFolders.Add(cursor.Value); }
                        path.Reverse(); snapshot.folderPaths[note.id] = path.Count == 0 ? "未归类" : string.Join(" / ", path);
                    }
                    foreach (long id in selectedFolders.ToList())
                        for (long? parent = folders[id].parentId; parent.HasValue; parent = folders[parent.Value].parentId) selectedFolders.Add(parent.Value);
                    snapshot.folders = state.folders.Where(f => selectedFolders.Contains(f.id)).Select(f => new Folder { id=f.id,parentId=f.parentId,name=f.name,description=contentFolders.Contains(f.id)?f.description:null,position=f.position }).ToList();
                    var ids = new HashSet<long>(snapshot.notes.Select(n => n.id));
                    foreach (var relation in state.relations.Where(r => ids.Contains(r.sourceId) || ids.Contains(r.targetId)))
                        snapshot.relations.Add(new Relation { sourceId = relation.sourceId, targetId = relation.targetId });
                    foreach (var cover in state.covers.Where(c => ids.Contains(c.cardId))) {
                        string file = Path.Combine(assets, cover.file);
                        if (!File.Exists(file)) { snapshot.missingCovers.Add(cover.cardId); continue; }
                        byte[] bytes = File.ReadAllBytes(file);
                        if (bytes.Length > CoverLimit) { snapshot.missingCovers.Add(cover.cardId); continue; }
                        snapshot.coverDataUrls[cover.cardId] = "data:" + cover.contentType + ";base64," + Convert.ToBase64String(bytes);
                    }
                    foreach (string name in snapshot.notes.SelectMany(n => RichBody.ImageIds(n.richBody)).Distinct(StringComparer.Ordinal)) {
                        string file = Path.Combine(assets, name);
                        if (!File.Exists(file)) continue;
                        byte[] bytes = File.ReadAllBytes(file);
                        if (bytes.Length > CoverLimit) continue;
                        snapshot.bodyImageDataUrls[name] = "data:" + (name.EndsWith(".png", StringComparison.Ordinal) ? "image/png" : "image/jpeg") + ";base64," + Convert.ToBase64String(bytes);
                    }
                    return Reply(200, snapshot);
                } catch (CommandError error) { return Reply(error.Status, new { message = error.Message }); }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) {
                    return Reply(500, new { message = "无法读取导出内容：" + error.Message });
                }
            }
        }

        public sealed class ReadingSnapshot
        {
            public string title;
            public List<Note> notes = new List<Note>();
            public List<Folder> folders = new List<Folder>();
            public List<Relation> relations = new List<Relation>();
            public Dictionary<long, string> folderPaths = new Dictionary<long, string>();
            public Dictionary<long, string> coverDataUrls = new Dictionary<long, string>();
            public HashSet<long> missingCovers = new HashSet<long>();
            public Dictionary<string, string> bodyImageDataUrls = new Dictionary<string, string>();
        }

        sealed class ImportImage { public byte[] bytes; public string contentType; }
        static Dictionary<long,ImportImage> ValidateImport(ReadingImport.Document document, out Dictionary<string,ImportImage> bodyImages)
        {
            bodyImages = new Dictionary<string, ImportImage>(StringComparer.Ordinal);
            if (document == null || document.format != "zhiyue-html" || document.version < 1 || document.version > 4) Fail(400,"不支持此知页数据版本。");
            if (string.IsNullOrWhiteSpace(document.title) || document.title.Length > 500) Fail(400,"知识库标题不能为空或超过 500 字符。");
            if (document.notes == null || document.folders == null || document.relations == null || document.covers == null || document.notes.Count > 10000 || document.folders.Count > 10000 || document.relations.Count > 10000 || document.covers.Count > 10000) Fail(400,"导入列表无效或超过 10000 项。");
            if (document.notes.Any(n=>n==null||n.id<=0||n.id>9007199254740991L) || document.folders.Any(f=>f==null||f.id<=0||f.id>9007199254740991L)) Fail(400,"导入编号无效。");
            if (document.folders.Select(f=>f.id).Distinct().Count()!=document.folders.Count) Fail(400,"文件夹编号重复。");
            var folders=document.folders.ToDictionary(f=>f.id);
            foreach(var folder in document.folders) {
                var visited=new HashSet<long>();long? parent=folder.id;
                while(parent.HasValue) {
                    if(!folders.ContainsKey(parent.Value)||!visited.Add(parent.Value)||visited.Count>128) Fail(400,"文件夹父级不存在、形成循环或超过 128 层。");
                    parent=folders[parent.Value].parentId;
                }
            }
            var imported=NewWorkspace();imported.version=document.version;imported.notes=document.notes;imported.folders=document.folders;imported.relations=document.relations;
            imported.nextIds.note=document.notes.Select(n=>n.id).DefaultIfEmpty(0).Max()+1;
            imported.nextIds.folder=document.folders.Select(f=>f.id).DefaultIfEmpty(0).Max()+1;
            try { ValidateLoaded(imported); } catch(InvalidDataException error) { Fail(400,error.Message); }
            var ids=new HashSet<long>(document.notes.Select(n=>n.id));
            var images=new Dictionary<long,ImportImage>();
            foreach(var cover in document.covers) {
                if(cover==null||!ids.Contains(cover.noteId)||images.ContainsKey(cover.noteId)||cover.dataUrl==null) Fail(400,"封面引用缺失、重复或无效。");
                byte[] bytes=DecodeCover(cover.dataUrl,out string type);images.Add(cover.noteId,new ImportImage{bytes=bytes,contentType=type});
            }
            var bodyAssets = document.bodyImages ?? new List<ReadingImport.BodyImage>();
            if (bodyAssets.Count > 10000 || (document.version == 1 && bodyAssets.Count != 0)) Fail(400, "正文图片列表无效或版本不支持。");
            var referenced = new HashSet<string>(document.notes.SelectMany(n => RichBody.ImageIds(n.richBody)), StringComparer.Ordinal);
            foreach (var image in bodyAssets) {
                if (image == null || !RichBody.IsImageId(image.id) || bodyImages.ContainsKey(image.id) || !referenced.Contains(image.id) || image.dataUrl == null) Fail(400, "正文图片引用缺失、重复或无效。");
                byte[] bytes = DecodeCover(image.dataUrl, out string type);
                if (image.id.EndsWith(".png", StringComparison.Ordinal) != (type == "image/png")) Fail(400, "正文图片扩展名与格式不一致。");
                bodyImages.Add(image.id, new ImportImage { bytes = bytes, contentType = type });
            }
            foreach (string name in referenced) if (!bodyImages.ContainsKey(name)) Fail(400, "导入内容缺少正文图片，请重新导出完整文件。");
            return images;
        }

        public ApiResponse ValidateReadingImport(ReadingImport.Document document)
        {
            try { ValidateImport(document, out _); return Reply(200); }
            catch(CommandError error) { return Reply(error.Status,new{message=error.Message}); }
        }

        public ApiResponse ImportReading(ReadingImport.Document document)
        {
            lock(gate) {
                var createdAssets=new List<string>();
                try {
                    var images=ValidateImport(document, out var bodyImages);
                    var next=json.Deserialize<Workspace>(json.Serialize(state));
                    string title=document.title.Trim();if(title.Length>100)title=title.Substring(0,char.IsHighSurrogate(title[99])?99:100);
                    long rootId=Allocate(ref next.nextIds.folder);
                    int position=next.folders.Where(f=>!f.parentId.HasValue).Select(f=>f.position).DefaultIfEmpty(0).Max();
                    if(position==int.MaxValue)Fail(409,"顶层文件夹顺序已超出范围。");
                    next.folders.Add(new Folder{id=rootId,name=title,position=position+1});
                    var folderIds=new Dictionary<long,long>();var noteIds=new Dictionary<long,long>();
                    foreach(var folder in document.folders)folderIds.Add(folder.id,Allocate(ref next.nextIds.folder));
                    foreach(var note in document.notes)noteIds.Add(note.id,Allocate(ref next.nextIds.note));
                    var bodyImageIds = bodyImages.ToDictionary(image => image.Key, image => "body-" + Guid.NewGuid().ToString("N") + (image.Value.contentType == "image/png" ? ".png" : ".jpg"), StringComparer.Ordinal);
                    if(rootId>9007199254740991L||folderIds.Values.Any(id=>id>9007199254740991L)||noteIds.Values.Any(id=>id>9007199254740991L))Fail(409,"知识库编号已超出界面支持范围，无法安全导入。");
                    foreach(var folder in document.folders)next.folders.Add(new Folder{id=folderIds[folder.id],parentId=folder.parentId.HasValue?folderIds[folder.parentId.Value]:rootId,name=folder.name,description=folder.description,position=folder.position});
                    foreach(var note in document.notes) {
                        string richBody = RichBody.MapReferences(note.richBody, noteIds, bodyImageIds);
                        string answer=richBody == null ? ReadingImport.MapLinks(note.answer,noteIds) : RichBody.ToAnswer(richBody);
                        if(Encoding.UTF8.GetByteCount(answer)>NoteBodyLimit)Fail(400,"重映射链接后正文超过 1 MiB，请先拆分该笔记。");
                        next.notes.Add(new Note{id=noteIds[note.id],chapterId=note.chapterId.HasValue?folderIds[note.chapterId.Value]:rootId,question=note.question,answer=answer,category=note.category,richBody=richBody});
                    }
                    foreach(var relation in document.relations) {
                        long a=noteIds[relation.sourceId],b=noteIds[relation.targetId];
                        next.relations.Add(new Relation{sourceId=Math.Min(a,b),targetId=Math.Max(a,b)});
                    }
                    foreach(var image in images) {
                        string name=Guid.NewGuid().ToString("N")+(image.Value.contentType=="image/png"?".png":".jpg"),path=Path.Combine(assets,name);
                        createdAssets.Add(path);WriteFile(path,image.Value.bytes);
                        next.covers.Add(new Cover{cardId=noteIds[image.Key],file=name,contentType=image.Value.contentType});
                    }
                    foreach (var image in bodyImages) {
                        string path = Path.Combine(assets, bodyImageIds[image.Key]);
                        createdAssets.Add(path); WriteFile(path, image.Value.bytes);
                    }
                    next.version = Math.Max(next.version, next.notes.Select(n => RichBody.StorageVersion(n.richBody)).DefaultIfEmpty(1).Max());
                    ValidateLoaded(next);Persist(next);state=next;
                    return Reply(201,new{folderId=rootId,noteCount=document.notes.Count,folderCount=document.folders.Count+1,relationCount=document.relations.Count});
                } catch(CommandError error) { foreach(string file in createdAssets)TryDelete(file);return Reply(error.Status,new{message=error.Message}); }
                catch(Exception error) when(error is IOException||error is UnauthorizedAccessException||error is System.Security.SecurityException||error is ArgumentException||error is InvalidOperationException) {
                    foreach(string file in createdAssets)TryDelete(file);return Reply(500,new{message="导入未保存，原知识库保持不变："+error.Message});
                }
            }
        }

        ApiResponse Dispatch(Lazy<Workspace> pending, string method, string path, object body, ref bool changed, List<string> createdAssets)
        {
            var uri = new Uri("http://workspace.local" + path);
            string route = uri.AbsolutePath.TrimEnd('/');
            var query = new System.Collections.Specialized.NameValueCollection();
            foreach (string part in uri.Query.TrimStart('?').Split('&')) {
                if (part.Length == 0) continue;
                string[] pair = part.Split(new[] { '=' }, 2);
                query[Uri.UnescapeDataString(pair[0].Replace("+", " "))] = pair.Length == 1 ? "" : Uri.UnescapeDataString(pair[1].Replace("+", " "));
            }
            string[] parts = route.Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
            if (route == "/workspace-info" && method == "GET") return Reply(200, new { dataDirectory = directory });
            if (route == "/editor-drafts" && method == "GET") return ListEditorDrafts();
            if (route == "/editor-draft" || (parts.Length == 2 && parts[0] == "editor-drafts")) {
                string file = route == "/editor-draft" ? draftFile : DraftPath(parts[1]);
                if (method == "GET") return ReadEditorDraft(file);
                if (method == "PUT") {
                    EditorDraft draft = DraftFields(Fields(body));
                    EnsureBodyImages(draft.richBody);
                    draft.savedAt = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                    PersistEditorDraft(file, draft);
                    if (state.version < draft.version) { pending.Value.version = draft.version; changed = true; }
                    return Reply(200, draft);
                }
                if (method == "DELETE") { File.Delete(file); return Reply(204); }
            }
            var next = method == "GET" ? state : pending.Value;
            if (route == "/trash" && method == "GET") {
                return Reply(200, next.trash.OrderByDescending(t => t.deletedAt, StringComparer.Ordinal).Select(t => new {
                    t.note.id, t.note.question, t.deletedAt, reviewCount = t.reviews.Count,
                    folderMissing = t.note.chapterId.HasValue && !next.folders.Any(f => f.id == t.note.chapterId)
                }).ToList());
            }
            if (parts.Length >= 2 && parts[0] == "trash") {
                long id = RouteId(parts[1]);
                var entry = next.trash.Find(t => t.note.id == id);
                if (entry == null) Fail(404, "这篇笔记已不在回收站。");
                if (parts.Length == 3 && parts[2] == "restore" && method == "POST") {
                    RestoreNote(next, entry);
                    changed = true;
                    return Reply(200, new { entry.note.id, entry.note.question, entry.note.chapterId });
                }
                if (parts.Length == 2 && method == "DELETE") {
                    next.trash.Remove(entry);
                    foreach (var other in next.trash) other.relations.RemoveAll(r => r.sourceId == id || r.targetId == id);
                    changed = true; return Reply(204);
                }
            }
            if (route == "/body-images" && method == "POST") {
                var input = Fields(body);
                if (!input.TryGetValue("dataUrl", out object raw) || !(raw is string)) Fail(400, "请提供 PNG 或 JPEG 图片。");
                byte[] bytes = DecodeCover((string)raw, out string contentType);
                string name = "body-" + Guid.NewGuid().ToString("N") + (contentType == "image/png" ? ".png" : ".jpg");
                string pathName = Path.Combine(assets, name);
                createdAssets.Add(pathName); WriteFile(pathName, bytes);
                // Keep body assets, including uploads in recoverable drafts and backup generations.
                return Reply(201, new { id = name });
            }
            if (route == "/cards" && method == "GET") return Reply(200, next.notes.OrderBy(n => n.id).ToList());
            if (route == "/cards" && method == "POST") {
                var input = Fields(body); ValidateNote(input);
                var note = new Note { id = Allocate(ref next.nextIds.note), question = (string)input["question"], answer = (string)input["answer"], category = (string)input["category"], richBody = (string)input["richBody"] };
                next.notes.Add(note); changed = true; return Reply(201, note);
            }
            if ((route == "/cards/search" || route == "/cards/by-category") && method == "GET") {
                string value = query[route.EndsWith("search", StringComparison.Ordinal) ? "keyword" : "category"];
                if (string.IsNullOrWhiteSpace(value)) Fail(400, "请输入查询内容");
                return Reply(200, next.notes.Where(n => route.EndsWith("search", StringComparison.Ordinal) ? n.question.IndexOf(value, StringComparison.Ordinal) >= 0 : n.category == value).OrderBy(n => n.id).ToList());
            }
            if (route == "/cards/by-chapter" && method == "GET") {
                long? folder = string.IsNullOrEmpty(query["chapterId"]) ? (long?)null : RouteId(query["chapterId"]);
                if (folder.HasValue) FindFolder(next, folder.Value);
                return Reply(200, next.notes.Where(n => n.chapterId == folder).OrderBy(n => n.id).ToList());
            }
            if ((route == "/chapters" || route == "/chapters/all") && method == "GET")
                return Reply(200, next.folders.Where(f => route.EndsWith("all", StringComparison.Ordinal) || f.parentId == null).OrderBy(f => f.position).ThenBy(f => f.id).ToList());
            if (route == "/chapters" && method == "POST") {
                var input = Fields(body); string name = Text(input, "name", 100), description = OptionalText(input, "description", 1000);
                long? parent = OptionalId(input, "parentId", false);
                if (parent.HasValue) FindFolder(next, parent.Value);
                int position = next.folders.Where(f => f.parentId == parent).Select(f => f.position).DefaultIfEmpty(0).Max() + 1;
                var folder = new Folder { id = Allocate(ref next.nextIds.folder), name = name, description = description, parentId = parent, position = position };
                next.folders.Add(folder); changed = true; return Reply(201, folder);
            }
            if (parts.Length == 2 && parts[0] == "chapters" && (method == "PUT" || method == "DELETE")) {
                Folder folder = FindFolder(next, RouteId(parts[1]));
                if (method == "PUT") {
                    var input = Fields(body);
                    folder.name = Text(input, "name", 100);
                    if (input.ContainsKey("description")) folder.description = OptionalText(input, "description", 1000);
                    changed = true; return Reply(200, folder);
                }
                if (next.notes.Any(n => n.chapterId == folder.id) || next.folders.Any(f => f.parentId == folder.id))
                    Fail(409, "文件夹内还有笔记或子文件夹，请先移走内容再删除");
                next.folders.Remove(folder);
                RemovePositions(next, "folder", folder.id);
                var siblings = next.folders.Where(f => f.parentId == folder.parentId).OrderBy(f => f.position).ThenBy(f => f.id).ToList();
                for (int i = 0; i < siblings.Count; i++) siblings[i].position = i + 1;
                changed = true; return Reply(204);
            }
            if (parts.Length == 3 && parts[0] == "chapters" && parts[2] == "placement" && method == "PUT") {
                Folder moving = FindFolder(next, RouteId(parts[1]));
                var input = Fields(body);
                long? parent = OptionalId(input, "parentId", true), before = OptionalId(input, "beforeId", false);
                if (parent.HasValue) FindFolder(next, parent.Value);
                var visited = new HashSet<long>();
                for (long? cursor = parent; cursor.HasValue; cursor = FindFolder(next, cursor.Value).parentId)
                    if (cursor == moving.id || !visited.Add(cursor.Value)) Fail(409, "文件夹不能移动到自身或自己的子文件夹中");
                if (before.HasValue) {
                    Folder target = FindFolder(next, before.Value);
                    if (target.id == moving.id || target.parentId != parent) Fail(400, "排序目标必须是同级的其他文件夹");
                }
                long? previous = moving.parentId;
                var targetGroup = next.folders.Where(f => f.parentId == parent && f.id != moving.id).OrderBy(f => f.position).ThenBy(f => f.id).ToList();
                int index = before.HasValue ? targetGroup.FindIndex(f => f.id == before.Value) : targetGroup.Count;
                targetGroup.Insert(index, moving);
                moving.parentId = parent;
                for (int i = 0; i < targetGroup.Count; i++) targetGroup[i].position = i + 1;
                if (previous != parent) {
                    var old = next.folders.Where(f => f.parentId == previous).OrderBy(f => f.position).ThenBy(f => f.id).ToList();
                    for (int i = 0; i < old.Count; i++) old[i].position = i + 1;
                }
                changed = true; return Reply(200, moving);
            }
            if (route == "/note-relations" && method == "GET") return Reply(200, next.relations.OrderBy(r => r.sourceId).ThenBy(r => r.targetId).ToList());
            if ((route == "/workspace-layouts" || route == "/workspace-layout") && method == "GET") {
                CanvasScope scope = ResolveCanvasScope(next, query["scope"]);
                GraphLayouts layouts = ReadCanvasLayouts(next, scope);
                if (route == "/workspace-layout") return Reply(200, SortedPositions(layouts.legacy));
                return Reply(200, new { vertical = SortedPositions(layouts.vertical), horizontal = SortedPositions(layouts.horizontal) });
            }
            bool directionalLayout = parts.Length == 2 && parts[0] == "workspace-layouts";
            if ((route == "/workspace-layout" || directionalLayout) && method == "PUT") {
                string direction = directionalLayout ? parts[1] : null;
                if (directionalLayout && direction != "vertical" && direction != "horizontal") Fail(400, "布局方向必须是 vertical 或 horizontal");
                CanvasScope scope = ResolveCanvasScope(next, query["scope"]);
                var input = Fields(body);
                if (!input.TryGetValue("nodes", out object raw) || !(raw is object[])) Fail(400, "nodes 必须是数组");
                var nodes = new List<Position>(); var keys = new HashSet<string>();
                foreach (object item in (object[])input["nodes"]) {
                    var fields = Fields(item); string kind = Text(fields, "kind", 10);
                    if (kind != "note" && kind != "folder") Fail(400, "节点类型无效");
                    long id = RequiredId(fields, "itemId");
                    if (!keys.Add(kind + ":" + id)) Fail(400, "同一批坐标不能重复节点");
                    nodes.Add(new Position { kind = kind, itemId = id, x = Coordinate(fields, "x"), y = Coordinate(fields, "y") });
                }
                foreach (Position node in nodes) {
                    if (node.kind == "note") FindNote(next, node.itemId); else FindFolder(next, node.itemId);
                    if (!scope.Contains(node)) Fail(400, "节点不属于当前关系画布");
                }
                // Freeze each existing library before a global edit can change its inherited coordinates.
                changed = SeedCanvasLayouts(next) || changed;
                List<Position> positions = next.layout;
                GraphLayouts target = next.graphLayouts;
                if (scope.key != "all") {
                    if (!next.canvasLayouts.TryGetValue(scope.key, out target)) {
                        target = ReadCanvasLayouts(next, scope);
                        next.canvasLayouts.Add(scope.key, target); changed = true;
                    }
                    positions = target.legacy;
                } else if (directionalLayout && target == null) target = next.graphLayouts = new GraphLayouts();
                if (directionalLayout) {
                    positions = direction == "vertical" ? target.vertical : target.horizontal;
                    if (positions == null) {
                        positions = new List<Position>();
                        if (direction == "vertical") target.vertical = positions; else target.horizontal = positions;
                        changed = true;
                    }
                } else if (positions == null) {
                    positions = target.legacy = new List<Position>(); changed = true;
                }
                foreach (Position node in nodes) { positions.RemoveAll(n => n.kind == node.kind && n.itemId == node.itemId); positions.Add(node); }
                changed = changed || nodes.Count > 0; return Reply(204);
            }
            if (parts.Length >= 2 && parts[0] == "cards") {
                long id = RouteId(parts[1]);
                Note note = FindNote(next, id);
                if (parts.Length == 2) {
                    if (method == "GET") return Reply(200, note);
                    if (method == "PUT") {
                        var input = Fields(body); ValidateNote(input, note);
                        note.question = (string)input["question"]; note.answer = (string)input["answer"]; note.category = (string)input["category"]; note.richBody = (string)input["richBody"];
                        changed = true; return Reply(200, note);
                    }
                    if (method == "DELETE") {
                        TrashNote(next, note);
                        changed = true; return Reply(204);
                    }
                }
                if (parts.Length == 3 && parts[2] == "chapter" && method == "PUT") {
                    long? folder = OptionalId(Fields(body), "chapterId", true);
                    if (folder.HasValue) FindFolder(next, folder.Value);
                    note.chapterId = folder; changed = true; return Reply(200, note);
                }
                if (parts.Length == 3 && parts[2] == "reviews") {
                    if (method == "GET") return Reply(200, next.reviews.Where(r => r.cardId == id).OrderByDescending(r => r.reviewedAt, StringComparer.Ordinal).ThenByDescending(r => r.id).ToList());
                    if (method == "POST") {
                        var input = Fields(body);
                        if (!input.TryGetValue("remembered", out object value) || !(value is bool)) Fail(400, "remembered 必须是 true 或 false");
                        var review = new Review { id = Allocate(ref next.nextIds.review), cardId = id, remembered = (bool)input["remembered"], reviewedAt = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss", CultureInfo.InvariantCulture) };
                        next.reviews.Add(review); changed = true; return Reply(201, review);
                    }
                }
                if (parts.Length == 4 && parts[2] == "relations" && (method == "PUT" || method == "DELETE")) {
                    long target = RouteId(parts[3]);
                    if (target == id) Fail(400, "笔记不能关联自身");
                    FindNote(next, target);
                    long sourceId = Math.Min(id, target), targetId = Math.Max(id, target);
                    Relation existing = next.relations.Find(r => r.sourceId == sourceId && r.targetId == targetId);
                    if (method == "PUT" && existing == null) { next.relations.Add(new Relation { sourceId = sourceId, targetId = targetId }); changed = true; }
                    if (method == "DELETE" && existing != null) { next.relations.Remove(existing); changed = true; }
                    return Reply(204);
                }
                if (parts.Length == 3 && parts[2] == "cover") {
                    Cover existing = next.covers.Find(c => c.cardId == id);
                    if (method == "GET") {
                        if (existing == null) return Reply(204);
                        return Reply(200, new { dataUrl = "data:" + existing.contentType + ";base64," + Convert.ToBase64String(File.ReadAllBytes(Path.Combine(assets, existing.file))) });
                    }
                    if (method == "DELETE") {
                        if (existing != null) { next.covers.Remove(existing); changed = true; }
                        return Reply(204);
                    }
                    if (method == "PUT") {
                        var input = Fields(body);
                        if (!input.TryGetValue("dataUrl", out object raw) || !(raw is string)) Fail(400, "请提供图片");
                        byte[] bytes = DecodeCover((string)input["dataUrl"], out string contentType);
                        string filename = Guid.NewGuid().ToString("N") + (contentType == "image/png" ? ".png" : ".jpg");
                        string destination = Path.Combine(assets, filename);
                        createdAssets.Add(destination); WriteFile(destination, bytes);
                        next.covers.RemoveAll(c => c.cardId == id);
                        next.covers.Add(new Cover { cardId = id, contentType = contentType, file = filename });
                        changed = true; return Reply(204);
                    }
                }
            }
            return Reply(404, new { message = "找不到此操作" });
        }

        string DraftPath(string key)
        {
            if (key == "legacy") return draftFile;
            if (!Regex.IsMatch(key, @"\A[a-f0-9]{32}\z")) Fail(400, "草稿编号无效。");
            return Path.Combine(directory, "editor-draft-" + key + ".json");
        }

        IEnumerable<string> DraftKeys()
        {
            yield return "legacy";
            foreach (string file in Directory.EnumerateFiles(directory, "editor-draft-*.json")) {
                var match = Regex.Match(Path.GetFileName(file), @"\Aeditor-draft-([a-f0-9]{32})\.json\z");
                if (match.Success) yield return match.Groups[1].Value;
            }
        }

        ApiResponse ListEditorDrafts()
        {
            var items = new List<object>();
            foreach (string key in DraftKeys()) {
                var result = ReadEditorDraft(DraftPath(key));
                if (result.body is EditorDraft draft) {
                    string excerpt = draft.answer.Length > 80 ? draft.answer.Substring(0, char.IsHighSurrogate(draft.answer[79]) ? 79 : 80) : draft.answer;
                    items.Add(new { key, draft.noteId, draft.question, excerpt, draft.savedAt });
                } else if (result.status != 204) items.Add(new { key, unreadable = true });
            }
            return Reply(200, items);
        }

        // AI writes must check all pending drafts, including the previous single-file format.
        ApiResponse ReadEditorDraft(long noteId)
        {
            foreach (string key in DraftKeys()) {
                var result = ReadEditorDraft(DraftPath(key));
                if (result.status != 204 && (!(result.body is EditorDraft draft) || draft.noteId == noteId)) return result;
            }
            return Reply(204);
        }

        ApiResponse ReadEditorDraft(string file)
        {
            try {
                var fields = Fields(json.DeserializeObject(File.ReadAllText(file, Encoding.UTF8)));
                EditorDraft draft = DraftFields(fields);
                if (fields.TryGetValue("version", out object rawVersion) && (!(rawVersion is int version) || version < draft.version || version > 4)) Fail(400, "草稿版本不受支持。");
                if (!fields.TryGetValue("savedAt", out object value) || !(value is string)
                    || !DateTime.TryParseExact((string)value, "O", CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out DateTime savedAt)
                    || savedAt.Kind != DateTimeKind.Utc) Fail(400, "草稿保存时间无效");
                draft.savedAt = (string)value;
                return Reply(200, draft);
            } catch (FileNotFoundException) { return Reply(204); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) {
                return Reply(500, new { message = "暂时无法读取这份草稿，请稍后重试。" });
            }
            catch (Exception error) when (error is CommandError || error is ArgumentException || error is InvalidOperationException || error is FormatException || error is OverflowException) {
                return Reply(500, new { message = "本地草稿文件损坏，已保留原文件；已保存的笔记不受影响。" });
            }
        }

        void PersistEditorDraft(string file, EditorDraft draft)
        {
            string temp = Path.Combine(directory, "editor-draft." + Guid.NewGuid().ToString("N") + ".tmp");
            try {
                WriteFile(temp, new UTF8Encoding(false).GetBytes(json.Serialize(draft)));
                if (File.Exists(file)) File.Replace(temp, file, null, true);
                else File.Move(temp, file);
            } finally { TryDelete(temp); }
        }

        static EditorDraft DraftFields(Dictionary<string, object> fields)
        {
            if (!fields.TryGetValue("baseline", out object baseline) || (baseline != null && (!(baseline is string) || ((string)baseline).Length > DraftBaselineLimit)))
                Fail(400, "baseline 必须是字符串或 null，且不能超出长度限制");
            string richBody = RichField(fields);
            string answer = richBody == null ? DraftText(fields, "answer", DraftBodyLimit) : RichBody.ToAnswer(richBody);
            if (answer.Length > DraftBodyLimit) Fail(400, "草稿正文超出长度限制，请拆分后继续编辑。");
            return new EditorDraft {
                noteId = OptionalId(fields, "noteId", true), folderId = OptionalId(fields, "folderId", true),
                question = DraftText(fields, "question", 500), answer = answer, richBody = richBody, version = RichBody.StorageVersion(richBody),
                category = DraftText(fields, "category", 100), baseline = (string)baseline
            };
        }

        static string DraftText(Dictionary<string, object> fields, string key, int max)
        {
            if (!fields.TryGetValue(key, out object value) || !(value is string) || ((string)value).Length > max)
                Fail(400, key + " 必须是字符串，且不能超出长度限制");
            return (string)value;
        }

        void Persist(Workspace next)
        {
            string temp = Path.Combine(directory, "workspace." + Guid.NewGuid().ToString("N") + ".tmp");
            try {
                WriteFile(temp, new UTF8Encoding(false).GetBytes(json.Serialize(next)));
                if (File.Exists(dataFile)) File.Replace(temp, dataFile, dataFile + ".bak", true);
                else File.Move(temp, dataFile);
            } finally { TryDelete(temp); }
        }

        static void WriteFile(string filename, byte[] bytes)
        {
            using (var stream = new FileStream(filename, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                stream.Write(bytes, 0, bytes.Length); stream.Flush(true);
            }
        }
        static void TryDelete(string filename) { try { if (File.Exists(filename)) File.Delete(filename); } catch (IOException) { } catch (UnauthorizedAccessException) { } catch (System.Security.SecurityException) { } }
        static ApiResponse Reply(int status, object body = null) => new ApiResponse { status = status, body = body };
        static void Fail(int status, string message) { throw new CommandError(status, message); }
        static long Allocate(ref long next) { if (next <= 0 || next >= long.MaxValue) Fail(409, "编号已超出支持范围"); return next++; }
        static Dictionary<string, object> Fields(object body) { if (!(body is Dictionary<string, object>)) Fail(400, "需要 JSON 对象"); return (Dictionary<string, object>)body; }
        static string Text(Dictionary<string, object> fields, string key, int max)
        {
            if (!fields.TryGetValue(key, out object raw) || !(raw is string text) || string.IsNullOrWhiteSpace(text) || text.Length > max) Fail(400, key + " 不能为空或超出长度限制");
            return (string)fields[key];
        }
        static string OptionalText(Dictionary<string, object> fields, string key, int max)
        {
            if (!fields.TryGetValue(key, out object raw) || raw == null) return null;
            if (!(raw is string text) || text.Length > max) Fail(400, key + " 必须是文本且不能超出长度限制");
            return (string)raw;
        }
        static string RichField(Dictionary<string, object> input)
        {
            if (!input.TryGetValue("richBody", out object raw) || raw == null) return null;
            if (!(raw is string)) Fail(400, "richBody 必须是字符串或 null。");
            try { return RichBody.Normalize((string)raw); }
            catch (InvalidDataException error) { Fail(400, error.Message); return null; }
        }
        void EnsureBodyImages(string richBody)
        {
            foreach (string name in RichBody.ImageIds(richBody)) if (!File.Exists(Path.Combine(assets, name))) Fail(400, "正文图片文件缺失，请重新插入图片后保存；编辑内容仍保留在窗口中。");
        }
        void ValidateNote(Dictionary<string, object> input, Note existing = null)
        {
            Text(input, "question", 500); Text(input, "category", 100);
            string richBody = RichField(input);
            if (!input.ContainsKey("richBody") && existing?.richBody != null && input.TryGetValue("answer", out object original) && original is string originalAnswer && originalAnswer == existing.answer) richBody = existing.richBody;
            if (richBody != null) { EnsureBodyImages(richBody); input["answer"] = RichBody.ToAnswer(richBody); }
            input["richBody"] = richBody;
            string answer = Text(input, "answer", int.MaxValue);
            int bytes = Encoding.UTF8.GetByteCount(answer);
            if (bytes > NoteBodyLimit) Fail(400, "正文超过 1 MiB 上限，多出 " + (bytes - NoteBodyLimit).ToString("N0", CultureInfo.InvariantCulture) + " 字节，请拆分为多篇笔记后保存。");
        }
        static long RouteId(string value) { if (!long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out long id) || id <= 0) Fail(400, "编号必须是正整数"); return id; }
        static long? OptionalId(Dictionary<string, object> fields, string key, bool required)
        {
            if (!fields.TryGetValue(key, out object value)) { if (required) Fail(400, "缺少 " + key); return null; }
            if (value == null) return null;
            if (!(value is int) && !(value is long)) Fail(400, key + " 必须是整数或 null");
            long id = Convert.ToInt64(value, CultureInfo.InvariantCulture);
            if (id <= 0) Fail(400, key + " 必须是正整数");
            return id;
        }
        static long RequiredId(Dictionary<string, object> fields, string key) { long? id = OptionalId(fields, key, true); if (!id.HasValue) Fail(400, key + " 不能为空"); return id.Value; }
        static double Coordinate(Dictionary<string, object> fields, string key)
        {
            if (!fields.TryGetValue(key, out object value) || !(value is int || value is long || value is double || value is decimal)) Fail(400, "坐标必须是数字");
            double number = Convert.ToDouble(value, CultureInfo.InvariantCulture);
            if (double.IsNaN(number) || double.IsInfinity(number) || number < -100000 || number > 100000) Fail(400, "坐标超出范围");
            return number;
        }
        static Note FindNote(Workspace data, long id) { Note note = data.notes.Find(n => n.id == id); if (note == null) Fail(404, "笔记不存在"); return note; }
        static Folder FindFolder(Workspace data, long id) { Folder folder = data.folders.Find(f => f.id == id); if (folder == null) Fail(404, "文件夹不存在"); return folder; }

        static byte[] DecodeCover(string dataUrl, out string contentType)
        {
            string png = "data:image/png;base64,", jpeg = "data:image/jpeg;base64,";
            string prefix = dataUrl.StartsWith(png, StringComparison.Ordinal) ? png : dataUrl.StartsWith(jpeg, StringComparison.Ordinal) ? jpeg : null;
            if (prefix == null) Fail(400, "图片仅支持 PNG 或 JPEG");
            contentType = prefix == png ? "image/png" : "image/jpeg";
            if (dataUrl.Length - prefix.Length > ((CoverLimit + 2L) / 3) * 4) Fail(413, "图片不能超过 5 MiB");
            byte[] bytes;
            try { bytes = Convert.FromBase64String(dataUrl.Substring(prefix.Length)); }
            catch (FormatException) { Fail(400, "图片编码无效"); return null; }
            if (bytes.Length > CoverLimit) Fail(413, "图片不能超过 5 MiB");
            try {
                using (var stream = new MemoryStream(bytes)) using (var image = Image.FromStream(stream, false, true)) {
                    Guid expected = prefix == png ? ImageFormat.Png.Guid : ImageFormat.Jpeg.Guid;
                    if (image.RawFormat.Guid != expected) Fail(400, "图片实际格式与声明不一致");
                    if (image.Width <= 0 || image.Height <= 0 || image.Width > 8192 || image.Height > 8192 || (long)image.Width * image.Height > 16000000) Fail(400, "图片尺寸过大");
                    using (var decoded = new Bitmap(image)) { decoded.GetPixel(0, 0); }
                }
            } catch (ArgumentException) { Fail(400, "无法解码图片"); }
            catch (OutOfMemoryException) { Fail(400, "图片无效或尺寸过大"); }
            return bytes;
        }

        static List<Position> SortedPositions(List<Position> positions) => positions?.OrderBy(p => p.kind, StringComparer.Ordinal).ThenBy(p => p.itemId).ToList();
        sealed class CanvasScope
        {
            public string key;
            public HashSet<long> notes, folders;
            public bool Contains(Position position) => key == "all" || (position.kind == "note" ? notes.Contains(position.itemId) : folders.Contains(position.itemId));
        }
        static CanvasScope ResolveCanvasScope(Workspace data, string value)
        {
            if (value == null || value == "all") return new CanvasScope { key = "all" };
            var scope = new CanvasScope { key = value, notes = new HashSet<long>(), folders = new HashSet<long>() };
            if (value == "unfiled") scope.notes.UnionWith(data.notes.Where(n => !n.chapterId.HasValue).Select(n => n.id));
            else {
                if (!value.StartsWith("folder:", StringComparison.Ordinal)) Fail(400, "画布范围必须是 all、unfiled 或 folder:编号");
                long id = RouteId(value.Substring(7)); FindFolder(data, id);
                scope.key = "folder:" + id.ToString(CultureInfo.InvariantCulture);
                var children = data.folders.Where(f => f.parentId.HasValue).ToLookup(f => f.parentId.Value);
                var pending = new Queue<long>(); pending.Enqueue(id);
                while (pending.Count > 0) {
                    long current = pending.Dequeue(); scope.folders.Add(current);
                    foreach (Folder child in children[current]) pending.Enqueue(child.id);
                }
                scope.notes.UnionWith(data.notes.Where(n => n.chapterId.HasValue && scope.folders.Contains(n.chapterId.Value)).Select(n => n.id));
            }
            return scope;
        }
        static List<Position> FilterCanvasPositions(List<Position> positions, CanvasScope scope) => positions?.Where(scope.Contains)
            .Select(p => new Position { kind = p.kind, itemId = p.itemId, x = p.x, y = p.y }).ToList();
        static GraphLayouts ReadCanvasLayouts(Workspace data, CanvasScope scope)
        {
            GraphLayouts source = data.graphLayouts;
            List<Position> legacy = data.layout;
            if (scope.key != "all" && data.canvasLayouts != null && data.canvasLayouts.TryGetValue(scope.key, out GraphLayouts saved)) {
                source = saved; legacy = saved.legacy ?? new List<Position>();
            }
            return new GraphLayouts { vertical = FilterCanvasPositions(source?.vertical, scope), horizontal = FilterCanvasPositions(source?.horizontal, scope), legacy = FilterCanvasPositions(legacy, scope) };
        }
        static bool SeedCanvasLayouts(Workspace data)
        {
            if (data.canvasLayouts == null) data.canvasLayouts = new Dictionary<string, GraphLayouts>();
            bool added = false;
            foreach (string key in data.folders.Where(f => !f.parentId.HasValue).Select(f => "folder:" + f.id.ToString(CultureInfo.InvariantCulture)).Concat(new[] { "unfiled" })) {
                if (data.canvasLayouts.ContainsKey(key)) continue;
                data.canvasLayouts.Add(key, ReadCanvasLayouts(data, ResolveCanvasScope(data, key))); added = true;
            }
            return added;
        }
        static IEnumerable<string> CoverFiles(Workspace data) =>
            data.covers.Select(c => c.file).Concat(data.trash.Where(t => t.cover != null).Select(t => t.cover.file));

        // Keep the note and its dependent records in the same atomic snapshot as the deletion.
        static void TrashNote(Workspace data, Note note)
        {
            long id = note.id;
            var entry = new TrashedNote {
                note = note, deletedAt = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture),
                reviews = data.reviews.FindAll(r => r.cardId == id),
                relations = data.relations.FindAll(r => r.sourceId == id || r.targetId == id),
                cover = data.covers.Find(c => c.cardId == id)
            };
            void Capture(string scope, List<Position> legacy, GraphLayouts layouts) {
                void Add(string direction, List<Position> list) {
                    var position = list?.Find(p => p.kind == "note" && p.itemId == id);
                    if (position != null) entry.positions.Add(new TrashedPosition { scope = scope, direction = direction, position = position });
                }
                Add("legacy", legacy);
                Add("vertical", layouts?.vertical);
                Add("horizontal", layouts?.horizontal);
            }
            Capture("all", data.layout, data.graphLayouts);
            if (data.canvasLayouts != null)
                foreach (var pair in data.canvasLayouts) Capture(pair.Key, pair.Value.legacy, pair.Value);
            data.version = Math.Max(data.version, 4); // Older writers would silently drop the trash.
            data.trash.Add(entry);
            data.notes.Remove(note);
            data.reviews.RemoveAll(r => r.cardId == id);
            data.relations.RemoveAll(r => r.sourceId == id || r.targetId == id);
            RemovePositions(data, "note", id);
            data.covers.RemoveAll(c => c.cardId == id);
        }

        static void RestoreNote(Workspace data, TrashedNote entry)
        {
            Note note = entry.note;
            data.trash.Remove(entry);
            if (note.chapterId.HasValue && !data.folders.Any(f => f.id == note.chapterId)) note.chapterId = null;
            data.notes.Add(note);
            data.reviews.AddRange(entry.reviews);
            if (entry.cover != null) data.covers.Add(entry.cover);
            foreach (Relation relation in entry.relations) {
                // If both ends were deleted, keep the edge with whichever one is still in the trash.
                long other = relation.sourceId == note.id ? relation.targetId : relation.sourceId;
                var pending = data.trash.Find(t => t.note.id == other);
                if (pending != null) pending.relations.Add(relation);
                else data.relations.Add(relation);
            }
            foreach (var saved in entry.positions) {
                GraphLayouts layouts;
                if (saved.scope == "all") {
                    if (saved.direction == "legacy") { data.layout.Add(saved.position); continue; }
                    layouts = data.graphLayouts ??= new GraphLayouts();
                } else if (data.canvasLayouts == null || !data.canvasLayouts.TryGetValue(saved.scope, out layouts)) continue;
                if (saved.direction == "vertical") (layouts.vertical ??= new List<Position>()).Add(saved.position);
                else if (saved.direction == "horizontal") (layouts.horizontal ??= new List<Position>()).Add(saved.position);
                else (layouts.legacy ??= new List<Position>()).Add(saved.position);
            }
        }

        static void RemovePositions(Workspace data, string kind, long id)
        {
            Predicate<Position> matches = p => p.kind == kind && p.itemId == id;
            data.layout.RemoveAll(matches);
            data.graphLayouts?.vertical?.RemoveAll(matches);
            data.graphLayouts?.horizontal?.RemoveAll(matches);
            if (data.canvasLayouts != null) {
                if (kind == "folder") data.canvasLayouts.Remove("folder:" + id.ToString(CultureInfo.InvariantCulture));
                foreach (GraphLayouts layouts in data.canvasLayouts.Values) {
                    layouts.vertical?.RemoveAll(matches); layouts.horizontal?.RemoveAll(matches); layouts.legacy?.RemoveAll(matches);
                }
            }
        }
        static bool ValidCoordinates(Position p) => Math.Abs(p.x) <= 100000 && Math.Abs(p.y) <= 100000;
        static void ValidatePositions(List<Position> positions, HashSet<long> notes, HashSet<long> folders, Action<bool> need)
        {
            need(positions.All(p => p != null && (p.kind == "note" ? notes.Contains(p.itemId) : p.kind == "folder" && folders.Contains(p.itemId)) && ValidCoordinates(p)));
            need(positions.Select(p => p.kind + ":" + p.itemId).Distinct().Count() == positions.Count);
        }
        static Workspace NewWorkspace() => new Workspace {
            version = 1, notes = new List<Note>(), folders = new List<Folder>(), reviews = new List<Review>(),
            relations = new List<Relation>(), layout = new List<Position>(), covers = new List<Cover>(), nextIds = new NextIds { note = 1, folder = 1, review = 1 }
        };
        static void ValidateLoaded(Workspace data)
        {
            Action<bool> need = condition => { if (!condition) throw new InvalidDataException("知识库结构或引用无效"); };
            need(data != null && data.version >= 1 && data.version <= 4 && data.notes != null && data.folders != null && data.reviews != null && data.relations != null && data.layout != null && data.covers != null && data.nextIds != null && data.trash != null);
            need(data.trash.Count == 0 || data.version >= 4);
            foreach (var entry in data.trash) {
                need(entry?.note != null && entry.reviews != null && entry.relations != null && entry.positions != null);
                need(DateTime.TryParseExact(entry.deletedAt, "O", CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out DateTime when) && when.Kind == DateTimeKind.Utc);
                long id = entry.note.id;
                need(!entry.note.chapterId.HasValue || (entry.note.chapterId > 0 && entry.note.chapterId < data.nextIds.folder));
                need(entry.cover == null || entry.cover.cardId == id);
                need(entry.reviews.All(r => r != null && r.cardId == id));
                need(entry.relations.All(r => r != null && (r.sourceId == id || r.targetId == id)));
                var keys = new HashSet<string>();
                foreach (var p in entry.positions) {
                    need(p?.position?.kind == "note" && p.position.itemId == id && ValidCoordinates(p.position));
                    need(p.scope != null && Regex.IsMatch(p.scope, @"\A(all|unfiled|folder:[1-9][0-9]*)\z"));
                    need((p.direction == "vertical" || p.direction == "horizontal" || p.direction == "legacy") && keys.Add(p.scope + ":" + p.direction));
                }
            }
            var allNotes = data.notes.Concat(data.trash.Select(t => t.note)).ToList();
            var allReviews = data.reviews.Concat(data.trash.SelectMany(t => t.reviews)).ToList();
            foreach (Note note in allNotes) if (note?.richBody != null) {
                need(data.version >= RichBody.StorageVersion(note.richBody)); note.richBody = RichBody.Normalize(note.richBody); note.answer = RichBody.ToAnswer(note.richBody);
            }
            need(allNotes.All(n => n != null && n.id > 0 && !string.IsNullOrWhiteSpace(n.question) && n.question.Length <= 500 && !string.IsNullOrWhiteSpace(n.answer) && Encoding.UTF8.GetByteCount(n.answer) <= NoteBodyLimit && !string.IsNullOrWhiteSpace(n.category) && n.category.Length <= 100));
            need(data.folders.All(f => f != null && f.id > 0 && !string.IsNullOrWhiteSpace(f.name) && f.name.Length <= 100 && (f.description == null || f.description.Length <= 1000) && f.position > 0));
            need(allReviews.All(r => r != null && r.id > 0 && DateTime.TryParseExact(r.reviewedAt, "yyyy-MM-ddTHH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out _)));
            var notes = new HashSet<long>(data.notes.Select(n => n.id)); var folders = new HashSet<long>(data.folders.Select(f => f.id));
            var allIds = new HashSet<long>(allNotes.Select(n => n.id));
            need(allIds.Count == allNotes.Count && folders.Count == data.folders.Count && allReviews.Select(r => r.id).Distinct().Count() == allReviews.Count);
            need(data.nextIds.note > allIds.DefaultIfEmpty(0).Max() && data.nextIds.folder > folders.DefaultIfEmpty(0).Max() && data.nextIds.review > allReviews.Select(r => r.id).DefaultIfEmpty(0).Max());
            need(data.notes.All(n => !n.chapterId.HasValue || folders.Contains(n.chapterId.Value)) && data.reviews.All(r => notes.Contains(r.cardId)));
            var byId = data.folders.ToDictionary(f => f.id);
            foreach (Folder folder in data.folders) {
                var visited = new HashSet<long>(); long? cursor = folder.id;
                while (cursor.HasValue) { need(byId.ContainsKey(cursor.Value) && visited.Add(cursor.Value)); cursor = byId[cursor.Value].parentId; }
            }
            need(data.relations.All(r => r != null && r.sourceId < r.targetId && notes.Contains(r.sourceId) && notes.Contains(r.targetId)));
            var relations = data.relations.Concat(data.trash.SelectMany(t => t.relations)).ToList();
            need(relations.All(r => r.sourceId < r.targetId && allIds.Contains(r.sourceId) && allIds.Contains(r.targetId)));
            need(relations.Select(r => r.sourceId + ":" + r.targetId).Distinct().Count() == relations.Count);
            ValidatePositions(data.layout, notes, folders, need);
            if (data.graphLayouts?.vertical != null) ValidatePositions(data.graphLayouts.vertical, notes, folders, need);
            if (data.graphLayouts?.horizontal != null) ValidatePositions(data.graphLayouts.horizontal, notes, folders, need);
            if (data.canvasLayouts != null) foreach (var canvas in data.canvasLayouts) {
                long id;
                need(canvas.Key == "unfiled" || (canvas.Key.StartsWith("folder:", StringComparison.Ordinal)
                    && long.TryParse(canvas.Key.Substring(7), NumberStyles.None, CultureInfo.InvariantCulture, out id)
                    && folders.Contains(id) && canvas.Key == "folder:" + id.ToString(CultureInfo.InvariantCulture)));
                need(canvas.Value != null);
                if (canvas.Value.vertical != null) ValidatePositions(canvas.Value.vertical, notes, folders, need);
                if (canvas.Value.horizontal != null) ValidatePositions(canvas.Value.horizontal, notes, folders, need);
                if (canvas.Value.legacy != null) ValidatePositions(canvas.Value.legacy, notes, folders, need);
            }
            need(data.covers.All(c => c != null && notes.Contains(c.cardId)));
            need(data.covers.Concat(data.trash.Where(t => t.cover != null).Select(t => t.cover))
                .All(c => (c.contentType == "image/png" || c.contentType == "image/jpeg") && c.file != null && Regex.IsMatch(c.file, "^[a-f0-9]{32}\\.(png|jpg)$")));
            need(data.covers.Select(c => c.cardId).Distinct().Count() == data.covers.Count);
        }

        class CommandError : Exception { public int Status; public CommandError(int status, string message) : base(message) { Status = status; } }
        public class Workspace { public int version; public List<Note> notes; public List<Folder> folders; public List<Review> reviews; public List<Relation> relations; public List<Position> layout; public GraphLayouts graphLayouts; public Dictionary<string, GraphLayouts> canvasLayouts; public List<Cover> covers; public NextIds nextIds; public List<TrashedNote> trash = new List<TrashedNote>(); }
        public class TrashedNote {
            public Note note;
            public string deletedAt;
            public List<Review> reviews;
            public List<Relation> relations;
            public Cover cover;
            public List<TrashedPosition> positions = new List<TrashedPosition>();
        }
        public class TrashedPosition { public string scope; public string direction; public Position position; }
        public class GraphLayouts { public List<Position> vertical; public List<Position> horizontal; public List<Position> legacy; }
        public class NextIds { public long note; public long folder; public long review; }
        public class Note { public long id; public string question; public string answer; public string category; public long? chapterId; public string richBody; }
        public class EditorDraft { public long? noteId; public long? folderId; public string question; public string answer; public string category; public string baseline; public string savedAt; public string richBody; public int version; }
        public class Folder { public long id; public long? parentId; public string name; public string description; public int position; }
        public class Review { public long id; public long cardId; public bool remembered; public string reviewedAt; }
        public class Relation { public long sourceId; public long targetId; }
        public class Position { public string kind; public long itemId; public double x; public double y; }
        public class Cover { public long cardId; public string contentType; public string file; }
    }
}
