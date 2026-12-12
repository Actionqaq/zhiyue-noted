using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace StudyReviewDesktop
{
    internal sealed class AiProposal
    {
        public string id = null, title = null, revision, mode, oldText, newText;
        public long noteId;
    }

    internal static class AiNotes
    {
        const int TextLimit = 16000;
        internal const string RevisionConflict = "笔记内容或属性已变化，请重新读取后再提出修改。";

        internal static string Revision(FileStore.Note note)
        {
            // The JSON array fixes the field order and distinguishes null from empty text.
            var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            string value = json.Serialize(new object[] { note.id, note.question, note.answer, note.richBody, note.category, note.chapterId });
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
        }

        internal static void ValidateEdit(FileStore.Note note, string revision, string mode, string oldText, string newText)
        {
            if (Revision(note) != revision) throw new InvalidDataException(RevisionConflict);
            EditedFields(note, new[] { new AiProposal { noteId = note.id, revision = revision, mode = mode, oldText = oldText, newText = newText } });
        }

        static void ValidateCharacters(string text)
        {
            if (text == null) return;
            for (int i = 0; i < text.Length; i++) {
                char ch = text[i];
                if (char.IsSurrogate(ch)) {
                    if (!char.IsSurrogatePair(text, i)) throw new InvalidDataException("文本包含不完整的 Unicode 字符。");
                    i++;
                } else if (char.IsControl(ch) && ch != '\n' && ch != '\r' && ch != '\t') {
                    throw new InvalidDataException("文本包含不支持的控制字符。");
                }
            }
        }

        static void CheckLegacyLinks(string before, string after, int start, int oldLength)
        {
            int shift = after.Length - before.Length;
            using (var updated = ReadingImport.Links(after).GetEnumerator()) {
                foreach (var original in ReadingImport.Links(before)) {
                    if (original.start < start + oldLength && original.end > start)
                        throw new InvalidDataException("原文包含已有的笔记链接，请选取链接以外的文字。");
                    int offset = original.start >= start + oldLength ? shift : 0;
                    if (!updated.MoveNext() || updated.Current.start != original.start + offset || updated.Current.end != original.end + offset
                        || updated.Current.id != original.id || updated.Current.label != original.label)
                        throw new InvalidDataException("这项文字修改会改变已有的正文链接，请在笔记编辑器中操作。");
                }
                if (updated.MoveNext()) throw new InvalidDataException("请在笔记编辑器中添加正文链接。");
            }
        }

        static void ValidateText(string mode, string oldText, string newText)
        {
            if (mode != "append" && mode != "replace") throw new InvalidDataException("只支持追加或替换正文。");
            if (string.IsNullOrWhiteSpace(newText) || newText.Length > TextLimit || (oldText?.Length ?? 0) > TextLimit)
                throw new InvalidDataException("新文字不能为空，原文与新文字各限 16000 个字符。");
            ValidateCharacters(oldText);
            ValidateCharacters(newText);
            bool append = mode == "append";
            if (append && !string.IsNullOrEmpty(oldText)) throw new InvalidDataException("追加时请留空原文。");
            if (!append && (string.IsNullOrWhiteSpace(oldText) || newText == oldText))
                throw new InvalidDataException("替换需要明确的原文，且新文字应与原文不同。");
        }

        internal static List<(AiProposal edit, int start)> Plan(FileStore.Note note, IReadOnlyList<AiProposal> edits)
        {
            if (edits.Count == 0) throw new InvalidDataException("请先勾选要写入的建议。");
            var changes = new List<(AiProposal edit, int start)>();
            foreach (var edit in edits) {
                if (edit.noteId != note.id || edit.revision != edits[0].revision)
                    throw new InvalidDataException("只能合并同一篇笔记同一版本的建议。");
                ValidateText(edit.mode, edit.oldText, edit.newText);
                if (edit.mode == "replace") changes.Add((edit, RichBody.FindUniqueText(note.answer, edit.oldText)));
            }
            // Positions refer to the original text. Work backwards so earlier offsets stay valid.
            changes.Sort((a, b) => b.start.CompareTo(a.start));
            for (int i = 1; i < changes.Count; i++)
                if (changes[i].start + changes[i].edit.oldText.Length > changes[i - 1].start)
                    throw new InvalidDataException("勾选的替换范围重叠，请取消其中一条。");
            foreach (var edit in edits.Where(e => e.mode == "append")) changes.Add((edit, note.answer.Length));
            return changes;
        }

        internal static Dictionary<string, object> EditedFields(FileStore.Note note, IReadOnlyList<AiProposal> edits)
        {
            string answer = note.answer, richBody = note.richBody;
            foreach (var change in Plan(note, edits)) {
                var edit = change.edit;
                bool append = edit.mode == "append";
                int start = append ? answer.Length : change.start;
                string before = answer;
                answer = append ? answer + "\n" + edit.newText : answer.Remove(start, edit.oldText.Length).Insert(start, edit.newText);
                if (richBody != null) {
                    richBody = RichBody.EditText(richBody, append, edit.oldText, edit.newText);
                    // Escaped labels and link markup can put unique matches at different positions.
                    if (RichBody.ToAnswer(richBody) != answer)
                        throw new InvalidDataException("修改与已读取的原文位置或链接格式不一致，请重新选取文字。");
                } else CheckLegacyLinks(before, answer, start, append ? 0 : edit.oldText.Length);
            }
            if (Encoding.UTF8.GetByteCount(answer) > FileStore.NoteBodyLimit) throw new InvalidDataException("修改后正文超过 1 MiB 上限。");
            return new Dictionary<string, object> {
                { "question", note.question }, { "answer", answer }, { "category", note.category }, { "richBody", richBody }
            };
        }
    }

    public partial class FileStore
    {
        internal Note SavedAiNote(long noteId)
        {
            lock (gate) {
                var n = state.notes.Find(item => item.id == noteId);
                return n == null ? null : new Note { id = n.id, question = n.question, answer = n.answer, richBody = n.richBody, category = n.category, chapterId = n.chapterId };
            }
        }

        public ApiResponse ApplyAiEdit(long noteId, string revision, string mode, string oldText, string newText) =>
            ApplyAiEdits(new[] { new AiProposal { noteId = noteId, revision = revision, mode = mode, oldText = oldText, newText = newText } });

        internal ApiResponse ApplyAiEdits(IReadOnlyList<AiProposal> edits)
        {
            lock (gate) {
                if (edits.Count == 0) return Reply(400, new { message = "请先勾选建议。" });
                long noteId = edits[0].noteId;
                Note note = state.notes.Find(n => n.id == noteId);
                if (note == null) return Reply(404, new { message = "目标笔记不存在。" });
                if (AiNotes.Revision(note) != edits[0].revision) return Reply(409, new { message = AiNotes.RevisionConflict });
                try {
                    ApiResponse draft = ReadEditorDraft(noteId);
                    if (draft.status != 204 && !(draft.body is EditorDraft))
                        return Reply(409, new { message = "草稿暂时无法读取，请先在知页处理草稿。" });
                    if (draft.body is EditorDraft saved && saved.noteId == noteId)
                        return Reply(409, new { message = "此笔记有未正式保存的草稿，请先恢复并保存或丢弃草稿。" });
                    var fields = AiNotes.EditedFields(note, edits);
                    // Handle re-enters the same lock and commits a cloned workspace only upon success.
                    return Handle("PUT", "/cards/" + noteId.ToString(CultureInfo.InvariantCulture), fields);
                } catch (InvalidDataException error) { return Reply(400, new { message = error.Message }); }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) {
                    return Reply(500, new { message = "无法检查本地文件，修改未完成。" });
                }
            }
        }
    }
}
