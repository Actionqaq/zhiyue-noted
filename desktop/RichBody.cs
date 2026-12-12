using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace StudyReviewDesktop
{
    // Store a small, explicit subset of Quill's document Delta, never pasted HTML.
    public static class RichBody
    {
        public const int ByteLimit = 4 * 1024 * 1024;
        const int OperationLimit = 20000;
        static readonly HashSet<string> BooleanAttributes = new HashSet<string> { "bold", "italic", "underline", "strike", "code", "blockquote", "code-block" };
        static JavaScriptSerializer Serializer() => new JavaScriptSerializer { MaxJsonLength = ByteLimit * 2, RecursionLimit = 20 };
        static InvalidDataException Invalid(string detail) => new InvalidDataException("富文本正文无效：" + detail);
        public static bool IsImageId(string value) => value != null && Regex.IsMatch(value, "\\Abody-[a-f0-9]{32}\\.(png|jpg)\\z");
        static Dictionary<string, object> Object(object value) => value as Dictionary<string, object> ?? throw Invalid("需要对象。");
        static long LinkId(object value)
        {
            long id;
            if (value is int || value is long) id = Convert.ToInt64(value, CultureInfo.InvariantCulture);
            else if (!(value is string text) || !long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out id)) throw Invalid("笔记链接编号必须是正整数。");
            if (id <= 0 || id > 9007199254740991L) throw Invalid("笔记链接编号超出范围。");
            return id;
        }
        static string ImageWidth(object value)
        {
            if (!(value is string width) || !Regex.IsMatch(width, "\\A[0-9]{1,3}(?:\\.[0-9])?%\\z")
                || !decimal.TryParse(width.TrimEnd('%'), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out decimal number)
                || number < 5 || number > 100) throw Invalid("图片宽度应为 5% 至 100%，最多保留一位小数。");
            return number.ToString("0.#", CultureInfo.InvariantCulture) + "%";
        }
        static double ImageCoordinate(object value, double maximum)
        {
            if (!(value is int || value is long || value is decimal || value is double || value is float)) throw Invalid("图片位置必须是数字。");
            double number = Convert.ToDouble(value, CultureInfo.InvariantCulture);
            if (double.IsNaN(number) || double.IsInfinity(number) || number < 0 || number > maximum) throw Invalid("图片位置超出范围。");
            return number;
        }
        static Dictionary<string, object> Attributes(object raw, bool image)
        {
            var attrs = new Dictionary<string, object>();
            if (raw == null) return attrs;
            foreach (var entry in Object(raw)) {
                string key = entry.Key; object value = entry.Value;
                bool imageAttribute = key == "width" || key == "imageLayout" || key == "imageX" || key == "imageY";
                if (image && !imageAttribute) throw Invalid("图片只支持宽度、布局和位置属性；段落对齐应设置在换行上。");
                if (!image && imageAttribute) throw Invalid("图片属性不能用于文字。");
                if (BooleanAttributes.Contains(key)) {
                    if (!(value is bool)) throw Invalid(key + " 必须是布尔值。");
                    if ((bool)value) attrs[key] = true;
                } else if (key == "color" || key == "background") {
                    if (!(value is string color) || !Regex.IsMatch(color, "\\A#(?:[a-fA-F0-9]{3}|[a-fA-F0-9]{6})\\z")) throw Invalid("颜色必须使用十六进制色值。");
                    color = color.ToLowerInvariant();
                    attrs[key] = color.Length == 4 ? "#" + color[1] + color[1] + color[2] + color[2] + color[3] + color[3] : color;
                } else if (key == "size") {
                    if (!(value is string size) || !new[] { "14px", "16px", "20px", "24px", "32px" }.Contains(size)) throw Invalid("字号不受支持。");
                    attrs[key] = size;
                } else if (key == "header") {
                    if (!(value is int heading) || heading < 1 || heading > 3) throw Invalid("标题层级应为 1 至 3。");
                    attrs[key] = heading;
                } else if (key == "list") {
                    if (!(value is string list) || (list != "ordered" && list != "bullet")) throw Invalid("列表样式不受支持。");
                    attrs[key] = list;
                } else if (key == "table") {
                    if (!(value is string row) || !Regex.IsMatch(row, @"\Arow-[a-z0-9]{1,32}\z")) throw Invalid("表格行编号无效。");
                    attrs[key] = row;
                } else if (key == "align") {
                    if (!(value is string align) || !new[] { "center", "right", "justify" }.Contains(align)) throw Invalid("对齐方式不受支持。");
                    attrs[key] = align;
                } else if (key == "noteLink") attrs[key] = LinkId(value);
                else if (key == "width") attrs[key] = ImageWidth(value);
                else if (key == "imageLayout") {
                    if (!(value is string layout) || !new[] { "inline", "wrap-left", "wrap-right", "overlay" }.Contains(layout)) throw Invalid("图片布局不受支持。");
                    if (layout != "inline") attrs[key] = layout;
                } else if (key == "imageX" || key == "imageY") attrs[key] = ImageCoordinate(value, key == "imageX" ? 100 : 100000);
                else throw Invalid("不支持属性 " + key + "。");
            }
            if ((attrs.ContainsKey("imageX") || attrs.ContainsKey("imageY")) && (!attrs.TryGetValue("imageLayout", out object placement) || (string)placement != "overlay")) throw Invalid("只有自由摆放图片支持位置属性。");
            return attrs;
        }
        static List<Dictionary<string, object>> Parse(string source)
        {
            if (source == null) return new List<Dictionary<string, object>>();
            if (Encoding.UTF8.GetByteCount(source) > ByteLimit) throw Invalid("格式内容超过 4 MiB，请拆分笔记。");
            try {
                var root = Object(Serializer().DeserializeObject(source));
                if (root.Count != 1 || !root.TryGetValue("ops", out object value) || !(value is object[] ops) || ops.Length > OperationLimit) throw Invalid("需要 ops 数组且不能超过 20000 项。");
                var result = new List<Dictionary<string, object>>();
                string rowId = null;
                int columns = 0, rows = 0;
                bool protectedInline = false;
                foreach (object raw in ops) {
                    var op = Object(raw);
                    if (!op.TryGetValue("insert", out object insert) || op.Keys.Any(k => k != "insert" && k != "attributes")) throw Invalid("正文只允许插入项。");
                    bool image = false, formula = false;
                    if (!(insert is string)) {
                        var embed = Object(insert);
                        if (embed.Count != 1) throw Invalid("每个插入项只能包含一张图片或一个公式。");
                        if (embed.TryGetValue("formula", out object latex)) {
                            if (!(latex is string tex) || string.IsNullOrWhiteSpace(tex) || tex.Length > 2048 || Regex.IsMatch(tex, @"[\x00-\x1f\u2028\u2029]"))
                                throw Invalid("公式应为不超过 2048 字符的单行 LaTeX。");
                            formula = true;
                        } else {
                            if (!embed.TryGetValue("image", out object asset) || !(asset is string name) || !IsImageId(name)) throw Invalid("图片引用必须是本地正文图片编号。");
                            image = true;
                        }
                    }
                    var normalized = new Dictionary<string, object> { { "insert", insert } };
                    var attrs = Attributes(op.TryGetValue("attributes", out object rawAttrs) ? rawAttrs : null, image);
                    if (formula && attrs.Count > 0) throw Invalid("公式不支持附加属性。");
                    bool table = attrs.TryGetValue("table", out object row);
                    if (attrs.ContainsKey("code-block") && protectedInline) throw Invalid("代码块不能包含图片、公式或笔记链接。");
                    if (table || attrs.ContainsKey("code-block")) {
                        if (!(insert is string lines) || lines.Length == 0 || lines.Any(c => c != '\n') ||
                            attrs.Keys.Any(k => k != "align" && k != (table ? "table" : "code-block")))
                            throw Invalid("表格和代码块只能标记独立的换行。");
                        if (table) {
                            // Quill pads short rows to the widest one. Bound both dimensions before loading a shared document.
                            if (rowId != (string)row) { rowId = (string)row; columns = 0; rows++; }
                            columns += lines.Length;
                            if (columns > 64 || rows > 512) throw Invalid("单张表格最多支持 512 行、64 列。");
                        }
                    }
                    if (insert is string text && text.Contains("\n")) {
                        if (!table) { rowId = null; rows = 0; }
                        protectedInline = attrs.ContainsKey("noteLink") && !text.EndsWith("\n", StringComparison.Ordinal);
                    } else if (image || formula || attrs.ContainsKey("noteLink")) protectedInline = true;
                    if (attrs.Count > 0) normalized["attributes"] = attrs;
                    result.Add(normalized);
                }
                return result;
            } catch (Exception error) when (error is ArgumentException || error is InvalidOperationException || error is FormatException || error is OverflowException) {
                throw Invalid("JSON 结构或内容无法解析。");
            }
        }
        static string Serialize(List<Dictionary<string, object>> ops)
        {
            string value = Serializer().Serialize(new { ops });
            if (Encoding.UTF8.GetByteCount(value) > ByteLimit) throw Invalid("格式内容超过 4 MiB，请拆分笔记。");
            return value;
        }
        static Dictionary<string, object> Attrs(Dictionary<string, object> op) => op.TryGetValue("attributes", out object value) ? Object(value) : new Dictionary<string, object>();
        public static string Normalize(string source) => source == null ? null : Serialize(Parse(source));

        internal static int FindUniqueText(string text, string oldText)
        {
            int start = text.IndexOf(oldText, StringComparison.Ordinal);
            if (start < 0) throw new InvalidDataException("未找到要替换的原文，请重新读取笔记。");
            if (text.IndexOf(oldText, start + 1, StringComparison.Ordinal) >= 0)
                throw new InvalidDataException("原文出现多次，请指定一段唯一的原文。");
            return start;
        }

        internal static string EditText(string source, bool append, string oldText, string newText)
        {
            var ops = Parse(source);
            if (append) {
                bool endsLine = ops.LastOrDefault()?["insert"] is string last && last.EndsWith("\n", StringComparison.Ordinal);
                if (ops.Count >= OperationLimit) throw Invalid("格式片段已达上限。");
                // The old terminating newline carries the old paragraph's alignment/style.
                ops.Add(new Dictionary<string, object> { { "insert", (endsLine ? "" : "\n") + newText + "\n" } });
                return Serialize(ops);
            }

            if (oldText.IndexOfAny(new[] { '\r', '\n' }) >= 0 || newText.IndexOfAny(new[] { '\r', '\n' }) >= 0)
                throw new InvalidDataException("富文本替换仅支持同一行的一段文字。");
            string visible = string.Concat(ops.Select(op => Projection(op["insert"])));
            int position = FindUniqueText(visible, oldText);
            foreach (var op in ops) {
                string text = op["insert"] as string;
                int length = text?.Length ?? Projection(op["insert"]).Length;
                if (position < length) {
                    if (text == null || oldText.Length > length - position)
                        throw new InvalidDataException("选区含图片、公式或跨越格式片段，请缩小到同一段文字。");
                    op["insert"] = text.Remove(position, oldText.Length).Insert(position, newText);
                    return Serialize(ops);
                }
                position -= length;
            }
            throw new InvalidDataException("未找到要替换的富文本片段。");
        }
        public static int StorageVersion(string source)
        {
            if (source == null) return 1;
            var ops = Parse(source);
            if (ops.Any(op => op["insert"] is Dictionary<string, object> embed && embed.ContainsKey("formula")
                || op.TryGetValue("attributes", out object attrs) && (Object(attrs).ContainsKey("code-block") || Object(attrs).ContainsKey("table")))) return 4;
            return ops.Any(op => !(op["insert"] is string) && Attrs(op).Any(entry => entry.Key == "imageLayout" || entry.Key == "imageX" || entry.Key == "imageY"
                || entry.Key == "width" && !new[] { "50%", "75%", "100%" }.Contains((string)entry.Value))) ? 3 : 2;
        }
        static string Projection(object insert) => insert is string text ? text
            : Object(insert).TryGetValue("formula", out object formula) ? "$" + formula + "$" : "[图片]";
        static string EscapeLabel(string label) => label.Replace("\\", "\\\\").Replace("[", "\\[").Replace("]", "\\]");
        public static string ToAnswer(string source)
        {
            var answer = new StringBuilder(); var label = new StringBuilder(); long? linked = null;
            Action flushLink = () => {
                if (label.Length > 0) {
                    if (linked.HasValue && ReadingImport.HasLinkLabel(label.ToString())) answer.Append('[').Append(EscapeLabel(label.ToString())).Append("](note:").Append(linked.Value).Append(')');
                    else answer.Append(label);
                    label.Clear();
                }
                linked = null;
            };
            foreach (var op in Parse(source)) {
                if (!(op["insert"] is string text)) { flushLink(); answer.Append(Projection(op["insert"])); continue; }
                var attrs = Attrs(op);
                long? target = attrs.TryGetValue("noteLink", out object id) ? LinkId(id) : (long?)null;
                string[] lines = text.Split('\n');
                for (int i = 0; i < lines.Length; i++) {
                    if (linked != target) flushLink();
                    linked = target; label.Append(lines[i]);
                    if (i + 1 < lines.Length) { flushLink(); answer.Append('\n'); }
                }
            }
            flushLink();
            if (answer.Length > 0 && answer[answer.Length - 1] == '\n') answer.Length--;
            return answer.ToString();
        }
        public static IEnumerable<string> ImageIds(string source) => Parse(source).Where(op => op["insert"] is Dictionary<string, object> embed && embed.ContainsKey("image")).Select(op => (string)Object(op["insert"])["image"]).Distinct(StringComparer.Ordinal);
        public static string MapReferences(string source, IDictionary<long, long> noteIds, IDictionary<string, string> imageIds)
        {
            if (source == null) return null;
            var ops = Parse(source);
            long? missingLink = null; Dictionary<string, object> lastMissing = null;
            Action finishMissing = () => {
                if (lastMissing != null) lastMissing["insert"] = (string)lastMissing["insert"] + "（未包含或已删除）";
                missingLink = null; lastMissing = null;
            };
            foreach (var op in ops) {
                if (op["insert"] is string text) {
                    var attrs = Attrs(op);
                    if (attrs.TryGetValue("noteLink", out object raw)) {
                        long target = LinkId(raw);
                        if (noteIds.TryGetValue(target, out long mapped)) { finishMissing(); attrs["noteLink"] = mapped; }
                        else {
                            if (missingLink != target) finishMissing();
                            missingLink = target; lastMissing = op; attrs.Remove("noteLink");
                        }
                        if (attrs.Count == 0) op.Remove("attributes");
                    } else finishMissing();
                } else {
                    finishMissing();
                    var embed = Object(op["insert"]);
                    if (!embed.ContainsKey("image")) continue;
                    string name = (string)embed["image"];
                    if (imageIds.TryGetValue(name, out string replacement)) embed["image"] = replacement;
                    else { op["insert"] = "（图片缺失，本次未包含）"; op.Remove("attributes"); }
                }
            }
            finishMissing();
            return Serialize(ops);
        }
        static string E(string value) => WebUtility.HtmlEncode(value ?? "");
        static string Inline(string text, Dictionary<string, object> attrs, IDictionary<long, FileStore.Note> notes)
        {
            string content = E(text);
            foreach (var format in new[] { new[] { "code", "code" }, new[] { "bold", "strong" }, new[] { "italic", "em" }, new[] { "underline", "u" }, new[] { "strike", "s" } })
                if (attrs.ContainsKey(format[0])) content = "<" + format[1] + ">" + content + "</" + format[1] + ">";
            var style = new StringBuilder();
            foreach (var entry in new[] { new[] { "color", "color" }, new[] { "background", "background-color" }, new[] { "size", "font-size" } })
                if (attrs.TryGetValue(entry[0], out object value)) style.Append(entry[1]).Append(':').Append(value).Append(';');
            if (style.Length > 0) content = "<span style=\"" + style + "\">" + content + "</span>";
            if (attrs.TryGetValue("noteLink", out object raw)) {
                long id = LinkId(raw);
                content = notes.ContainsKey(id) ? "<a href=\"#note-" + id + "\">" + content + "</a>"
                    : "<span class=\"unavailable\">" + content + "</span><span class=\"link-state\">（未包含或已删除）</span>";
            }
            return content;
        }
        public static string RenderHtml(string source, IDictionary<long, FileStore.Note> notes, IDictionary<string, string> imageDataUrls)
        {
            var html = new StringBuilder(); var line = new StringBuilder(); string openList = null, openRow = null;
            bool openCode = false;
            var imageRatios = new Dictionary<string, double>(StringComparer.Ordinal); var imageBottoms = new List<string>();
            Action<Dictionary<string, object>> flush = attrs => {
                string list = attrs.TryGetValue("list", out object listValue) ? ((string)listValue == "ordered" ? "ol" : "ul") : null;
                string row = attrs.TryGetValue("table", out object rowValue) ? (string)rowValue : null;
                bool code = attrs.ContainsKey("code-block");
                if (openRow != null && row == null) { html.Append("</tr></tbody></table>"); openRow = null; }
                if (openCode && !code) { html.Append("</code></pre>"); openCode = false; }
                if (openList != list) { if (openList != null) html.Append("</").Append(openList).Append('>'); if (list != null) html.Append('<').Append(list).Append('>'); openList = list; }
                if (code) {
                    html.Append(openCode ? "\n" : "<pre><code>").Append(line);
                    openCode = true; line.Clear(); return;
                }
                if (row != openRow) {
                    html.Append(openRow == null ? "<table><tbody><tr>" : "</tr><tr>");
                    openRow = row;
                }
                string tag = row != null ? "td" : list != null ? "li" : attrs.TryGetValue("header", out object header) ? "h" + header : "p";
                if (attrs.ContainsKey("blockquote")) html.Append("<blockquote>");
                html.Append('<').Append(tag);
                if (attrs.TryGetValue("align", out object align)) html.Append(" style=\"text-align:").Append(align).Append("\"");
                html.Append('>').Append(line.Length == 0 ? "<br>" : line.ToString()).Append("</").Append(tag).Append('>');
                if (attrs.ContainsKey("blockquote")) html.Append("</blockquote>");
                line.Clear();
            };
            var ids = notes.Keys.ToDictionary(id => id, id => id);
            var images = imageDataUrls.Keys.ToDictionary(id => id, id => id, StringComparer.Ordinal);
            foreach (var op in Parse(MapReferences(source, ids, images))) {
                var attrs = Attrs(op);
                if (op["insert"] is string text) {
                    string[] parts = text.Split('\n');
                    for (int i = 0; i < parts.Length; i++) { if (parts[i].Length > 0) line.Append(Inline(parts[i], attrs, notes)); if (i + 1 < parts.Length) flush(attrs); }
                } else if (Object(op["insert"]).ContainsKey("formula")) {
                    line.Append("<span class=\"math-formula\">").Append(E(Projection(op["insert"]))).Append("</span>");
                } else {
                    string id = (string)Object(op["insert"])["image"];
                    if (imageDataUrls.TryGetValue(id, out string data)) {
                        string width = attrs.TryGetValue("width", out object rawWidth) ? (string)rawWidth : "100%";
                        string layout = attrs.TryGetValue("imageLayout", out object rawLayout) ? (string)rawLayout : "inline";
                        line.Append("<img class=\"body-image image-layout-").Append(layout).Append("\" alt=\"笔记插图\" src=\"").Append(E(data)).Append("\" style=\"width:").Append(width);
                        if (layout == "wrap-left" || layout == "wrap-right") line.Append(";--image-wrap-gap:min(14px, ").Append((100 - double.Parse(width.TrimEnd('%'), CultureInfo.InvariantCulture)).ToString("0.#", CultureInfo.InvariantCulture)).Append("%)");
                        if (layout == "overlay") {
                            double percent = double.Parse(width.TrimEnd('%'), CultureInfo.InvariantCulture);
                            double x = attrs.TryGetValue("imageX", out object rawX) ? (double)rawX : 0;
                            double y = attrs.TryGetValue("imageY", out object rawY) ? (double)rawY : 0;
                            line.Append(";left:").Append(Math.Min(x, 100 - percent).ToString("0.###", CultureInfo.InvariantCulture)).Append("%;top:").Append(y.ToString("0.###", CultureInfo.InvariantCulture)).Append("px");
                            if (!imageRatios.TryGetValue(id, out double ratio)) {
                                using (var stream = new MemoryStream(Convert.FromBase64String(data.Substring(data.IndexOf(',') + 1))))
                                using (var picture = Image.FromStream(stream, false, true)) ratio = (double)picture.Height / picture.Width;
                                imageRatios[id] = ratio;
                            }
                            imageBottoms.Add("calc(" + y.ToString("0.###", CultureInfo.InvariantCulture) + "px + " + (percent * ratio).ToString("0.######", CultureInfo.InvariantCulture) + "cqw)");
                        }
                        line.Append("\">");
                    }
                    else line.Append("<span class=\"missing\">（图片缺失，本次未能导出）</span>");
                }
            }
            if (line.Length > 0) flush(new Dictionary<string, object>());
            if (openList != null) html.Append("</").Append(openList).Append('>');
            if (openCode) html.Append("</code></pre>");
            if (openRow != null) html.Append("</tr></tbody></table>");
            string minimum = imageBottoms.Count == 0 ? "" : " style=\"min-height:max(" + string.Join(",", imageBottoms) + ")\"";
            return "<div class=\"rich-layout-root\"" + minimum + ">" + html + "</div>";
        }
    }
}
