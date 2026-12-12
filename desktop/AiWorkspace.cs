using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace StudyReviewDesktop
{
    internal enum AiAccess { Off, ReadOnly, Propose }

    internal static class AiWorkspace
    {
        const int PageSize = 6000;
        static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
        static string Inbox(string directory) => Path.Combine(directory, ".zhiyue-ai");
        static string Permission(string directory) => Path.Combine(Inbox(directory), "enabled");
        static string Canonical(string directory) => Path.GetFullPath(directory).TrimEnd(Path.DirectorySeparatorChar);

        public static AiAccess Access(string directory)
        {
            string marker = Permission(directory);
            if (!File.Exists(marker)) return AiAccess.Off;
            string value = File.ReadAllText(marker, Utf8);
            // Existing grants contain only the directory. Older builds fail closed on read-only grants.
            if (string.Equals(value, Canonical(directory), StringComparison.OrdinalIgnoreCase)) return AiAccess.Propose;
            return string.Equals(value, "read-only\n" + Canonical(directory), StringComparison.OrdinalIgnoreCase) ? AiAccess.ReadOnly : AiAccess.Off;
        }

        // The GUI and multiple AI clients may operate on the same inbox.
        static void ChangeInbox(string directory, Action change)
        {
            string key;
            using (var sha = SHA256.Create())
                key = BitConverter.ToString(sha.ComputeHash(Utf8.GetBytes(Canonical(directory).ToUpperInvariant()))).Replace("-", "");
            using (var mutex = new Mutex(false, "Local\\Zhiyue-AI-" + key)) {
                try {
                    if (!mutex.WaitOne(TimeSpan.FromSeconds(4))) throw new IOException("知页正在处理另一条建议，请稍后重试。");
                } catch (AbandonedMutexException) { } // Ownership transfers to this caller.
                try { change(); } finally { mutex.ReleaseMutex(); }
            }
        }

        public static void SetAccess(string directory, AiAccess access) => ChangeInbox(directory, () =>
        {
            if (access != AiAccess.Off) {
                Directory.CreateDirectory(Inbox(directory));
                File.WriteAllText(Permission(directory), (access == AiAccess.ReadOnly ? "read-only\n" : "") + Canonical(directory), Utf8);
            } else if (File.Exists(Permission(directory))) {
                File.Delete(Permission(directory));
            }
        });

        static void RequireAccess(string directory, bool proposing)
        {
            var access = Access(directory);
            if (access == AiAccess.Off) throw new InvalidDataException("当前知识库未开启外部 AI 接入。请在知页的“AI → 外部 AI 接入”中开启。");
            if (proposing && access != AiAccess.Propose) throw new InvalidDataException("当前知识库为只读接入，不允许提交修改建议。");
        }

        public static object Call(string directory, string name, Dictionary<string, object> args)
        {
            RequireAccess(directory, name == "propose_edit");
            var snapshot = FileStore.ReadSavedSnapshot(directory);
            if (name == "search_notes") {
                string query = Text(args, "query", 500, true).Trim();
                long after = Number(args, "afterId", 0, 9007199254740991L, 0);
                int limit = (int)Number(args, "limit", 1, 50, 20);
                var hits = snapshot.notes.Where(n => n.id > after && (Contains(n.question, query) || Contains(n.answer, query) || Contains(n.category, query)))
                    .OrderBy(n => n.id).Take(limit + 1).ToArray();
                var notes = hits.Take(limit).Select(n => new { noteId = n.id, title = n.question, category = n.category, excerpt = Excerpt(n.answer, query) }).ToArray();
                return new { notes, nextAfterId = hits.Length > limit ? (long?)notes.Last().noteId : null };
            }
            long noteId = Number(args, "noteId", 1, 9007199254740991L);
            var note = snapshot.notes.FirstOrDefault(n => n.id == noteId);
            if (note == null) throw new InvalidDataException("找不到这篇已保存的笔记。");
            if (name == "read_note") {
                int offset = (int)Number(args, "offset", 0, note.answer.Length, 0);
                if (offset < note.answer.Length && char.IsLowSurrogate(note.answer[offset]))
                    throw new InvalidDataException("offset 位于字符中间。请使用上次返回的 nextOffset。");
                int end = End(note.answer, offset, PageSize);
                return new { noteId, title = note.question, category = note.category, folderId = note.chapterId,
                    revision = AiNotes.Revision(note), body = note.answer.Substring(offset, end - offset),
                    offset, nextOffset = end < note.answer.Length ? (int?)end : null };
            }
            if (name != "propose_edit") throw new InvalidDataException("未知工具。");
            string mode = Text(args, "mode", 10);
            string revision = Text(args, "revision", 64);
            string oldText = Text(args, "oldText", 16000, true);
            string newText = Text(args, "newText", 16000);
            AiNotes.ValidateEdit(note, revision, mode, oldText, newText);
            var proposal = new AiProposal { noteId = noteId, title = note.question, revision = revision, mode = mode, oldText = oldText, newText = newText };
            var json = new JavaScriptSerializer();
            string contents = json.Serialize(proposal);
            using (var sha = SHA256.Create())
                proposal.id = BitConverter.ToString(sha.ComputeHash(Utf8.GetBytes(contents)), 0, 16).Replace("-", "").ToLowerInvariant();
            ChangeInbox(directory, () => {
                RequireAccess(directory, true);
                string dest = ProposalFile(directory, proposal.id);
                if (File.Exists(dest)) return;
                if (Directory.EnumerateFiles(Inbox(directory), "*.json").Take(100).Count() == 100)
                    throw new InvalidDataException("待审阅建议已满。请先在知页中处理已有建议。");
                string temp = Path.Combine(Inbox(directory), Guid.NewGuid().ToString("N") + ".tmp");
                try {
                    File.WriteAllText(temp, json.Serialize(proposal), Utf8);
                    File.Move(temp, dest);
                } finally { if (File.Exists(temp)) File.Delete(temp); }
            });
            return new { proposalId = proposal.id, status = "pending", message = "建议已放入知页。请打开“AI → 审阅修改建议”确认，原笔记尚未改变。" };
        }

        static bool Contains(string value, string query) => value.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0;
        static int End(string value, int start, int size)
        {
            int end = Math.Min(value.Length, start + size);
            return end < value.Length && char.IsLowSurrogate(value[end]) ? end - 1 : end;
        }
        static string Excerpt(string value, string query)
        {
            int first = Math.Max(0, value.IndexOf(query, StringComparison.OrdinalIgnoreCase) - 24);
            if (first < value.Length && char.IsLowSurrogate(value[first])) first--;
            return value.Substring(first, End(value, first, 120) - first);
        }

        static string Text(Dictionary<string, object> args, string key, int max, bool optional = false)
        {
            if (!args.TryGetValue(key, out object raw) && optional) return "";
            if (!(raw is string text) || text.Length > max) throw new InvalidDataException(key + " 需要字符串，且长度不能超过 " + max + "。");
            return text;
        }
        static long Number(Dictionary<string, object> args, string key, long min, long max, long? fallback = null)
        {
            if (!args.TryGetValue(key, out object raw) && fallback.HasValue) return fallback.Value;
            if (!(raw is int || raw is long)) throw new InvalidDataException(key + " 需要整数。");
            long value = Convert.ToInt64(raw, CultureInfo.InvariantCulture);
            if (value < min || value > max) throw new InvalidDataException(key + " 超出范围。");
            return value;
        }

        static string ProposalFile(string directory, string id)
        {
            if (!Guid.TryParseExact(id, "N", out _)) throw new InvalidDataException("建议编号无效。");
            return Path.Combine(Inbox(directory), id + ".json");
        }
        public static int PendingCount(string directory)
        {
            string inbox = Inbox(directory);
            return Directory.Exists(inbox) ? Directory.EnumerateFiles(inbox, "*.json")
                .Count(f => Guid.TryParseExact(Path.GetFileNameWithoutExtension(f), "N", out _)) : 0;
        }

        public static List<AiProposal> Pending(string directory)
        {
            var proposals = new List<AiProposal>();
            string inbox = Inbox(directory);
            if (!Directory.Exists(inbox)) return proposals;
            var json = new JavaScriptSerializer();
            foreach (var file in new DirectoryInfo(inbox).EnumerateFiles("*.json").OrderBy(f => f.CreationTimeUtc).ThenBy(f => f.Name)) {
                string id = Path.GetFileNameWithoutExtension(file.Name);
                if (!Guid.TryParseExact(id, "N", out _)) continue;
                try {
                    if (file.Length > 256 * 1024) throw new InvalidDataException();
                    var p = json.Deserialize<AiProposal>(File.ReadAllText(file.FullName, Utf8));
                    if (p?.id != id || p.noteId <= 0 || (p.mode != "append" && p.mode != "replace") || p.newText == null || p.oldText == null)
                        throw new InvalidDataException();
                    proposals.Add(p);
                } catch (FileNotFoundException) { }
                catch (Exception error) when (error is InvalidDataException || error is ArgumentException || error is InvalidOperationException) {
                    proposals.Add(new AiProposal { id = id, title = "无法读取的建议（可丢弃）", mode = "invalid", newText = "", oldText = "" });
                }
            }
            return proposals;
        }
        public static void Remove(string directory, IEnumerable<AiProposal> edits) => ChangeInbox(directory, () => {
            foreach (var edit in edits) File.Delete(ProposalFile(directory, edit.id));
        });
    }
}
