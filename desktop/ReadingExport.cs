using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;

namespace StudyReviewDesktop
{
    public static class ReadingExport
    {
        static string E(string value) => WebUtility.HtmlEncode(value ?? "");

        public static string Render(FileStore.ReadingSnapshot snapshot)
        {
            var notes = snapshot.notes.ToDictionary(n => n.id);
            var html = new StringBuilder();
            html.Append("<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">")
                .Append("<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">")
                .Append("<meta name=\"color-scheme\" content=\"light dark\"><title>").Append(E(snapshot.title)).Append(" · 知页阅读版</title><style>")
                .Append("*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:24px}body{margin:0;background:#f5f7f2;color:#263d31;font:16px/1.8 system-ui,'Microsoft YaHei',sans-serif}a{color:#286547;text-underline-offset:4px}a:hover{color:#103e29}a:focus-visible{outline:3px solid #a0c9a6;outline-offset:4px}.shell{max-width:1320px;margin:auto;padding:48px 32px;display:grid;grid-template-columns:250px minmax(0,1fr);gap:44px}nav{align-self:start;position:sticky;top:24px;max-height:calc(100vh - 48px);overflow:auto;padding-right:18px}nav h2{font-size:14px;color:#62776a;letter-spacing:.12em}nav ol{padding-left:22px}nav li{margin:12px 0;overflow-wrap:anywhere}nav small{display:block;color:#62776a}header{margin-bottom:32px}h1{font-size:32px;line-height:1.3;margin:8px 0;overflow-wrap:anywhere}header p,.meta,.missing,.export-note{color:#62776a;font-size:14px}article{background:#fff;border:1px solid #d5dfd2;border-radius:18px;padding:36px;margin:0 0 28px;overflow-wrap:anywhere}article h2{font-size:27px;line-height:1.4;margin:8px 0 16px}.meta{margin-bottom:20px}.body{white-space:pre-wrap;overflow-wrap:anywhere}.cover{display:block;max-width:100%;max-height:460px;margin:20px auto 28px;border-radius:12px}.unavailable{border-bottom:1px dashed #9c8a65}.link-state{font-size:.78em;color:#7c6f52;margin-left:3px}.related{border-top:1px solid #d5dfd2;margin-top:32px;padding-top:14px}.related h3{font-size:14px;margin:0 0 8px}.related ul{padding-left:20px}.toc-back{display:inline-block;margin-top:25px;font-size:13px}footer{font-size:13px;color:#62776a}@media(prefers-color-scheme:dark){body{background:#142019;color:#e0e9df}article{background:#1c2b21;border-color:#3b5240}a{color:#afd5ae}a:hover{color:#d6f2d3}.meta,.missing,.export-note,header p,nav h2,nav small,footer{color:#acc0ae}.related{border-color:#3b5240}.link-state{color:#ccb98c}}@media(max-width:760px){.shell{display:block;padding:24px 16px}nav{position:static;max-height:none;padding:0;margin-bottom:28px}article{padding:24px}h1{font-size:28px}}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}@media print{body{background:white;color:black}.shell{display:block;padding:0}nav{position:static;max-height:none}article{border:0;border-radius:0;padding:10px 0;break-before:page}.toc-back{display:none}a{color:inherit}}")
                .Append(".rich-body{white-space:normal}.rich-body p{margin:.65em 0;white-space:pre-wrap}.rich-body h1,.rich-body h2,.rich-body h3,.rich-body li{white-space:pre-wrap}.rich-body h1{font-size:1.7em}.rich-body h2{font-size:1.4em}.rich-body h3{font-size:1.15em}.rich-body blockquote{margin:1em 0;padding:.2em 1em;border-left:3px solid #82a58b}.rich-body code{font-family:monospace;background:#80908022;border-radius:4px;padding:.1em .25em}.body-image{height:auto;max-width:100%;vertical-align:middle;border-radius:6px}")
                .Append(".rich-body table{border-collapse:collapse;width:100%;margin:1em 0}.rich-body td,.rich-body th{border:1px solid #80908080;padding:.45em .7em;white-space:pre-wrap}.rich-body pre{background:#80908016;padding:1em;border-radius:6px;white-space:pre-wrap}.rich-body pre code{background:transparent;padding:0}")
                .Append(".rich-body{container-type:inline-size}.rich-layout-root{position:relative;display:flow-root}.body-image.image-layout-wrap-left{float:left;shape-outside:inset(0);shape-margin:14px;margin-right:var(--image-wrap-gap,0)}.body-image.image-layout-wrap-right{float:right;shape-outside:inset(0);shape-margin:14px;margin-left:var(--image-wrap-gap,0)}.body-image.image-layout-overlay{position:absolute;z-index:1;margin:0}")
                .Append("</style></head><body><div class=\"shell\"><nav id=\"contents\" aria-label=\"笔记目录\"><h2>笔记目录</h2><ol>");
            foreach (var note in snapshot.notes) html.Append("<li><a href=\"#note-").Append(note.id).Append("\">").Append(E(note.question)).Append("</a><small>").Append(E(snapshot.folderPaths[note.id])).Append("</small></li>");
            html.Append("</ol></nav><main><header><div class=\"export-note\">知页 · 离线阅读版</div><h1>").Append(E(snapshot.title)).Append("</h1><p>").Append(snapshot.notes.Count).Append(" 篇笔记 · 可直接阅读、分享或打印</p><p>仅包含本次选择的已保存内容；未包含的笔记无法在此文件中跳转。</p></header>");
            if (snapshot.notes.Count == 0) html.Append("<p>本次选择的范围内没有笔记。</p>");
            var related = new Dictionary<long, List<long>>();
            foreach (var relation in snapshot.relations) {
                AddRelated(related, relation.sourceId, relation.targetId);
                AddRelated(related, relation.targetId, relation.sourceId);
            }
            foreach (var note in snapshot.notes) {
                html.Append("<article id=\"note-").Append(note.id).Append("\"><div class=\"meta\">").Append(E(snapshot.folderPaths[note.id])).Append(" · ").Append(E(note.category)).Append("</div><h2>").Append(E(note.question)).Append("</h2>");
                if (snapshot.coverDataUrls.TryGetValue(note.id, out string image)) html.Append("<img class=\"cover\" alt=\"笔记封面\" src=\"").Append(E(image)).Append("\">");
                else if (snapshot.missingCovers.Contains(note.id)) html.Append("<p class=\"missing\">封面图片缺失，本次未能导出。</p>");
                html.Append(note.richBody == null ? "<div class=\"body\">" : "<div class=\"body rich-body\">")
                    .Append(note.richBody == null ? RenderBody(note.answer, notes) : RichBody.RenderHtml(note.richBody, notes, snapshot.bodyImageDataUrls)).Append("</div>");
                if (related.TryGetValue(note.id, out List<long> links) && links.Count > 0) {
                    html.Append("<section class=\"related\"><h3>相关笔记</h3><ul>");
                    foreach (long target in links.Where(notes.ContainsKey).Distinct()) html.Append("<li><a href=\"#note-").Append(target).Append("\">").Append(E(notes[target].question)).Append("</a></li>");
                    int outside = links.Count(id => !notes.ContainsKey(id));
                    if (outside > 0) html.Append("<li class=\"missing\">").Append(outside).Append(" 篇相关笔记未包含在本次导出中。</li>");
                    html.Append("</ul></section>");
                }
                html.Append("<a class=\"toc-back\" href=\"#contents\">↑ 返回目录</a></article>");
            }
            string result = html.Append("<footer>由知页导出 · 此文件为只读分享副本，修改原知识库不会自动更新它。</footer></main></div>")
                .Append(ReadingImport.EncodeTemplate(ReadingImport.CreatePayload(snapshot))).Append("</body></html>").ToString();
            CheckSize(result); return result;
        }

        static void AddRelated(Dictionary<long, List<long>> links, long from, long to)
        {
            if (!links.TryGetValue(from, out List<long> values)) links[from] = values = new List<long>();
            values.Add(to);
        }

        static bool Escapable(char value) => value == '\\' || value == '[' || value == ']';
        static string DecodeLabel(string source, int start, int count)
        {
            var label = new StringBuilder();
            for (int i = start; i < start + count; i++) {
                if (source[i] == '\\' && i + 1 < start + count && Escapable(source[i + 1])) i++;
                label.Append(source[i]);
            }
            return label.ToString();
        }

        // Match the editor's single-pass note-links.js grammar, including escaped brackets.
        static string RenderBody(string value, Dictionary<long, FileStore.Note> notes)
        {
            string source = value ?? "";
            var output = new StringBuilder();
            int literalStart = 0, opening = -1, position = 0;
            while (position < source.Length) {
                char character = source[position];
                if (character == '\\' && position + 1 < source.Length && Escapable(source[position + 1])) { position += 2; continue; }
                if (character == '[') { opening = position++; continue; }
                if (character != ']' || opening < 0) { position++; continue; }
                int start = opening; opening = -1;
                if (position + 7 > source.Length || string.CompareOrdinal(source, position + 1, "(note:", 0, 6) != 0) { position++; continue; }
                int digits = position + 7, ending = digits;
                while (ending < source.Length && source[ending] >= '0' && source[ending] <= '9') ending++;
                if (ending == digits || ending >= source.Length || source[ending] != ')') { position = ending; continue; }
                if (!long.TryParse(source.Substring(digits, ending - digits), NumberStyles.None, CultureInfo.InvariantCulture, out long id) || id <= 0 || id > 9007199254740991L) { position = ending + 1; continue; }
                string label = DecodeLabel(source, start + 1, position - start - 1);
                if (!ReadingImport.HasLinkLabel(label)) { position = ending + 1; continue; }
                output.Append(E(source.Substring(literalStart, start - literalStart)));
                if (notes.TryGetValue(id, out FileStore.Note target)) output.Append("<a href=\"#note-").Append(id).Append("\" title=\"").Append(E(target.question)).Append("\">").Append(E(label)).Append("</a>");
                else output.Append("<span class=\"unavailable\">").Append(E(label)).Append("</span><span class=\"link-state\">（未包含或已删除）</span>");
                literalStart = ending + 1; position = literalStart;
            }
            return output.Append(E(source.Substring(literalStart))).ToString();
        }

        public static void ValidateTarget(string target, string sourceDirectory)
        {
            string full = Path.GetFullPath(target), source = Path.GetFullPath(sourceDirectory).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string extension = Path.GetExtension(full);
            if (!extension.Equals(".html", StringComparison.OrdinalIgnoreCase) && !extension.Equals(".htm", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("请使用 .html 或 .htm 文件名保存阅读版。");
            if (full.StartsWith(source + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("请选择知识库数据目录以外的位置保存阅读版。");
        }

        public static void WriteFile(string html, string target, string sourceDirectory)
        {
            CheckSize(html);
            ValidateTarget(target, sourceDirectory);
            string full = Path.GetFullPath(target);
            string temp = Path.Combine(Path.GetDirectoryName(full), ".zhiyue-" + Guid.NewGuid().ToString("N") + ".tmp");
            try {
                File.WriteAllText(temp, html, new UTF8Encoding(false));
                if (File.Exists(full)) File.Replace(temp, full, null);
                else File.Move(temp, full);
            } finally { if (File.Exists(temp)) File.Delete(temp); }
        }
        static void CheckSize(string html)
        {
            if (Encoding.UTF8.GetByteCount(html) > ReadingImport.FileLimit) throw new InvalidDataException("阅读版超过 32 MiB，无法完整回导。请按文件夹或单篇分别导出，或减少图片大小。");
        }
    }
}
