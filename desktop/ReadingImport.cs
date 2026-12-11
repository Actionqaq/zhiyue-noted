using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

namespace StudyReviewDesktop
{
    public static class ReadingImport
    {
        public const int FileLimit = 32 * 1024 * 1024;
        const string Prefix = "<template id=\"zhiyue-data\" data-version=\"";
        const string Closing = "</template>";
        public sealed class Document {
            public string format; public int version; public string title;
            public List<FileStore.Folder> folders; public List<FileStore.Note> notes;
            public List<FileStore.Relation> relations; public List<Cover> covers;
            public List<BodyImage> bodyImages;
        }
        public sealed class Cover { public long noteId; public string dataUrl; }
        public sealed class BodyImage { public string id; public string dataUrl; }
        static JavaScriptSerializer Serializer() => new JavaScriptSerializer { MaxJsonLength = FileLimit, RecursionLimit = 100 };

        public static Document ReadFile(string path)
        {
            using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                if (input.Length > FileLimit) throw new InvalidDataException("导入文件不能超过 32 MiB，请按文件夹分别导出后导入。");
                using (var reader = new StreamReader(input, new UTF8Encoding(false, true), true)) return ParseHtml(reader.ReadToEnd());
            }
        }

        public static Document ParseHtml(string html)
        {
            try {
                if (html == null || Encoding.UTF8.GetByteCount(html) > FileLimit) throw new InvalidDataException("导入文件不能超过 32 MiB。");
                int begin = html.IndexOf(Prefix, StringComparison.Ordinal);
                if (begin < 0) throw new InvalidDataException("此文件没有知页导入数据。旧版阅读 HTML 或其他软件的 HTML 暂不支持，请使用新版知页重新导出。");
                if (html.IndexOf(Prefix, begin + Prefix.Length, StringComparison.Ordinal) >= 0) throw new InvalidDataException("文件包含重复的知页数据，无法导入。");
                int content = begin + Prefix.Length;
                if (content + 3 > html.Length || (html[content] != '1' && html[content] != '2' && html[content] != '3') || html.Substring(content + 1, 2) != "\">") throw new InvalidDataException("不支持此知页数据版本。");
                int templateVersion = html[content] - '0'; content += 3;
                int end = html.IndexOf(Closing, content, StringComparison.Ordinal);
                if (end < 0) throw new InvalidDataException("知页数据不完整。");
                string text = new UTF8Encoding(false, true).GetString(Convert.FromBase64String(html.Substring(content, end - content)));
                var raw = Object(Serializer().DeserializeObject(text));
                if (String(raw, "format") != "zhiyue-html" || !raw.TryGetValue("version", out object version) || !(version is int) || (int)version != templateVersion) throw new InvalidDataException("不支持此知页数据版本。");
                var document = new Document { format = "zhiyue-html", version = templateVersion, title = String(raw,"title"),
                    folders = new List<FileStore.Folder>(), notes = new List<FileStore.Note>(), relations = new List<FileStore.Relation>(), covers = new List<Cover>(), bodyImages = new List<BodyImage>() };
                foreach (var value in Array(raw,"folders")) { var f = Object(value); document.folders.Add(new FileStore.Folder { id=Id(f,"id"), parentId=OptionalId(f,"parentId"), name=String(f,"name"), description=OptionalString(f,"description"), position=Position(f) }); }
                foreach (var value in Array(raw,"notes")) { var n=Object(value); document.notes.Add(new FileStore.Note { id=Id(n,"id"), question=String(n,"question"), answer=String(n,"answer"), category=String(n,"category"), chapterId=OptionalId(n,"chapterId"), richBody=OptionalString(n,"richBody") }); }
                foreach (var value in Array(raw,"relations")) { var r=Object(value); document.relations.Add(new FileStore.Relation { sourceId=Id(r,"sourceId"), targetId=Id(r,"targetId") }); }
                foreach (var value in Array(raw,"covers")) { var c=Object(value); document.covers.Add(new Cover { noteId=Id(c,"noteId"), dataUrl=String(c,"dataUrl") }); }
                if (raw.TryGetValue("bodyImages", out object bodyAssets) && bodyAssets != null)
                    foreach (var value in Array(raw,"bodyImages")) { var image=Object(value); document.bodyImages.Add(new BodyImage { id=String(image,"id"), dataUrl=String(image,"dataUrl") }); }
                return document;
            } catch (Exception error) when (error is ArgumentException || error is FormatException || error is InvalidOperationException || error is OverflowException) {
                throw new InvalidDataException("知页数据编码或 JSON 结构无效。", error);
            }
        }

        static Dictionary<string,object> Object(object value) => value as Dictionary<string,object> ?? throw new InvalidDataException("知页数据需要 JSON 对象。");
        static object[] Array(Dictionary<string,object> value,string key) {
            if (!value.TryGetValue(key,out object raw) || !(raw is object[] array) || array.Length > 10000) throw new InvalidDataException(key + " 必须是数组且不能超过 10000 项。");
            return (object[])raw;
        }
        static string String(Dictionary<string,object> value,string key) {
            if (!value.TryGetValue(key,out object raw) || !(raw is string)) throw new InvalidDataException(key + " 必须是文字。");
            return (string)raw;
        }
        static string OptionalString(Dictionary<string,object> value,string key) => !value.TryGetValue(key,out object raw) || raw == null ? null : String(value,key);
        static long Id(Dictionary<string,object> value,string key) {
            if (!value.TryGetValue(key,out object raw) || !(raw is int || raw is long)) throw new InvalidDataException(key + " 必须是正整数。");
            long result=Convert.ToInt64(raw,CultureInfo.InvariantCulture);
            if(result<=0 || result>9007199254740991L)throw new InvalidDataException(key + " 超出有效编号范围。");
            return result;
        }
        static long? OptionalId(Dictionary<string,object> value,string key) => !value.TryGetValue(key,out object raw) || raw == null ? (long?)null : Id(value,key);
        static int Position(Dictionary<string,object> value) { long result=Id(value,"position");if(result>int.MaxValue)throw new InvalidDataException("文件夹顺序无效。");return (int)result; }

        public static Document CreatePayload(FileStore.ReadingSnapshot snapshot)
        {
            var ids = snapshot.notes.ToDictionary(n=>n.id,n=>n.id);
            var imageIds = snapshot.bodyImageDataUrls.ToDictionary(image => image.Key, image => image.Key, StringComparer.Ordinal);
            return new Document { format="zhiyue-html", version=snapshot.notes.Select(n=>RichBody.StorageVersion(n.richBody)).DefaultIfEmpty(1).Max(), title=snapshot.title,
                folders=snapshot.folders.Select(f=>new FileStore.Folder{id=f.id,parentId=f.parentId,name=f.name,description=f.description,position=f.position}).ToList(),
                notes=snapshot.notes.Select(n=>PayloadNote(n,ids,imageIds)).ToList(),
                relations=snapshot.relations.Where(r=>ids.ContainsKey(r.sourceId)&&ids.ContainsKey(r.targetId)).Select(r=>new FileStore.Relation{sourceId=r.sourceId,targetId=r.targetId}).ToList(),
                covers=snapshot.coverDataUrls.Select(c=>new Cover{noteId=c.Key,dataUrl=c.Value}).ToList(),
                bodyImages=snapshot.bodyImageDataUrls.Select(image=>new BodyImage{id=image.Key,dataUrl=image.Value}).ToList() };
        }
        static FileStore.Note PayloadNote(FileStore.Note note, IDictionary<long,long> ids, IDictionary<string,string> imageIds)
        {
            string rich = RichBody.MapReferences(note.richBody, ids, imageIds);
            return new FileStore.Note { id=note.id,question=note.question,answer=rich==null?MapLinks(note.answer,ids):RichBody.ToAnswer(rich),category=note.category,chapterId=note.chapterId,richBody=rich };
        }
        public static string EncodeTemplate(Document document)
        {
            try { return Prefix + document.version.ToString(CultureInfo.InvariantCulture) + "\">" + Convert.ToBase64String(Encoding.UTF8.GetBytes(Serializer().Serialize(document))) + Closing; }
            catch (InvalidOperationException error) { throw new InvalidDataException("阅读版数据超过导出大小上限，请按文件夹或单篇分别导出，或减少图片大小。", error); }
        }

        static bool Escapable(char character) => character=='\\'||character=='['||character==']';
        static string EscapeLabel(string label) => label.Replace("\\","\\\\").Replace("[","\\[").Replace("]","\\]");
        internal static bool HasLinkLabel(string label)
        {
            // Match JavaScript trim(), rather than .NET's different Unicode whitespace set.
            foreach (char ch in label) {
                if (ch=='\t'||ch=='\n'||ch=='\v'||ch=='\f'||ch=='\r'||ch==' '||ch=='\u00a0'||ch=='\u1680'||
                    (ch>='\u2000'&&ch<='\u200a')||ch=='\u2028'||ch=='\u2029'||ch=='\u202f'||ch=='\u205f'||ch=='\u3000'||ch=='\ufeff') continue;
                return true;
            }
            return false;
        }
        internal sealed class Link { public int start,end; public long id; public string label; }
        internal static IEnumerable<Link> Links(string source)
        {
            int opening=-1,position=0;
            while(position<source.Length) {
                char ch=source[position];
                if(ch=='\\'&&position+1<source.Length&&Escapable(source[position+1])){position+=2;continue;}
                if(ch=='['){opening=position++;continue;}
                if(ch!=']'||opening<0){position++;continue;}
                int start=opening;opening=-1;
                if(position+7>source.Length||string.CompareOrdinal(source,position+1,"(note:",0,6)!=0){position++;continue;}
                int digits=position+7,end=digits;while(end<source.Length&&source[end]>='0'&&source[end]<='9')end++;
                if(end==digits||end>=source.Length||source[end]!=')'){position=end;continue;}
                if(!long.TryParse(source.Substring(digits,end-digits),NumberStyles.None,CultureInfo.InvariantCulture,out long id)||id<=0||id>9007199254740991L){position=end+1;continue;}
                var label=new StringBuilder();for(int i=start+1;i<position;i++){if(source[i]=='\\'&&i+1<position&&Escapable(source[i+1]))i++;label.Append(source[i]);}
                position=end+1;
                if(HasLinkLabel(label.ToString()))yield return new Link{start=start,end=position,id=id,label=label.ToString()};
            }
        }
        static string PlainText(string source)
        {
            var output=new StringBuilder();int literal=0;bool changed=false;
            foreach(var link in Links(source)) {
                output.Append(source,literal,link.start-literal).Append(link.label);
                literal=link.end;changed=true;
            }
            if(!changed)return source;
            // Decoding a label can reveal another link-shaped string. Keep it literal,
            // without recursive reparsing of arbitrarily nested labels.
            return output.Append(source,literal,source.Length-literal).ToString().Replace("(note:","(note：");
        }
        public static string MapLinks(string value, IDictionary<long,long> ids)
        {
            string source=value??"";var output=new StringBuilder();var plain=new StringBuilder();int literal=0;
            foreach(var link in Links(source)) {
                plain.Append(source,literal,link.start-literal);
                if(ids.TryGetValue(link.id,out long replacement)) {
                    output.Append(PlainText(plain.ToString()));plain.Clear();
                    output.Append('[').Append(EscapeLabel(link.label)).Append("](note:").Append(replacement).Append(')');
                } else plain.Append(PlainText(link.label)).Append("（未包含或已删除）");
                literal=link.end;
            }
            plain.Append(source,literal,source.Length-literal);
            return output.Append(PlainText(plain.ToString())).ToString();
        }
    }
}
