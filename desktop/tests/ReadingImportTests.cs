using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using StudyReviewDesktop;

class ReadingImportTests
{
 static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 50000000 };
 static int checks;
 static void Check(bool ok, string message) { checks++; if (!ok) throw new Exception(message); }
 static object Body(object input) => Json.DeserializeObject(Json.Serialize(input));
 static void Send(FileStore store, string method, string path, object input, int status) { var r = store.Handle(method,path,Body(input)); Check(r.status==status,path+" "+r.status); }
 static ReadingImport.Document Fixture() => new ReadingImport.Document {
  format="zhiyue-html",version=1,title="朋友的知识库",folders=new List<FileStore.Folder> {
   new FileStore.Folder {id=1,name="父目录",position=1},new FileStore.Folder{id=2,parentId=1,name="子目录",position=1,description="说明"}},
  notes=new List<FileStore.Note>{new FileStore.Note{id=1,question="甲",answer="[跳转](note:2) [范围外](note:3)",category="分类",chapterId=2},new FileStore.Note{id=2,question="乙",answer="正文",category="分类"}},
  relations=new List<FileStore.Relation>{new FileStore.Relation{sourceId=1,targetId=2}},covers=new List<ReadingImport.Cover>()};
 static void Invalid(FileStore store, ReadingImport.Document doc) { Check(store.ValidateReadingImport(doc).status!=200,"invalid preview rejected"); Check(store.ImportReading(doc).status!=201,"invalid import rejected"); }
 static void Main() {
  string root=Path.Combine(Path.GetTempPath(),"zhiyue-import-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);
  try {
   var store=new FileStore(root);for(int i=0;i<3;i++)Send(store,"POST","/cards",new{question="原笔记"+i,answer="原正文",category="原分类"},201);
   Send(store,"POST","/chapters",new{name="原目录"},201);
   string file=Path.Combine(root,"workspace.json"),before=File.ReadAllText(file);
   string html="<!doctype html>"+ReadingImport.EncodeTemplate(Fixture());
   var document=ReadingImport.ParseHtml(html);Check(document.notes.Count==2&&document.folders.Count==2,"roundtrip payload");
   Check(store.ValidateReadingImport(document).status==200,"preview valid");Check(before==File.ReadAllText(file),"preview is read only");
   var result=store.ImportReading(document);Check(result.status==201,"import succeeds");
   var data=Json.Deserialize<FileStore.Workspace>(File.ReadAllText(file));
   Check(data.notes.Count==5&&data.folders.Count==4,"appends root, folders and notes");
   Check(data.notes.Where(n=>n.id<=3).All(n=>n.answer=="原正文"),"existing notes untouched");
   var first=data.notes.Single(n=>n.question=="甲");var second=data.notes.Single(n=>n.question=="乙");
   Check(first.id>3&&second.id>3&&first.id!=second.id,"fresh note IDs");
   Check(first.answer.Contains("(note:"+second.id+")")&&!first.answer.Contains("(note:3)"),"internal links remapped, external collision removed");
   Check(first.answer.Contains("范围外（未包含或已删除）"),"external label retained with explanation");
   Check(data.relations.Single().sourceId==first.id&&data.relations.Single().targetId==second.id,"relation IDs remapped");
   Check(data.folders.Single(f=>f.id==first.chapterId).name=="子目录","folder IDs remapped");
   Check(data.folders.Single(f=>f.id==second.chapterId).name=="朋友的知识库","unfiled imported notes under new root");
   Check(File.ReadAllText(file+".bak")==before,"backup still holds old workspace");
   Check(new FileStore(root).Handle("GET","/cards",null).status==200,"import survives reopen");
   string stable=File.ReadAllText(file);
   var bad=Fixture();bad.notes.Add(bad.notes[0]);Invalid(store,bad);
   bad=Fixture();bad.folders[0].parentId=2;Invalid(store,bad);
   bad=Fixture();bad.notes[0].chapterId=99;Invalid(store,bad);
   bad=Fixture();bad.relations[0].targetId=99;Invalid(store,bad);
   bad=Fixture();bad.covers.Add(new ReadingImport.Cover{noteId=1,dataUrl="data:image/png;base64,AAAA"});Invalid(store,bad);
   bad=Fixture();bad.notes[0].answer=new string('x',1024*1024+1);Invalid(store,bad);
   bad=Fixture();bad.folders[0].parentId=99;Invalid(store,bad);
   bad=Fixture();bad.relations.Add(bad.relations[0]);Invalid(store,bad);
   bad=Fixture();bad.notes[0].question=" ";Invalid(store,bad);
   Check(stable==File.ReadAllText(file),"invalid data leaves source unchanged");
   foreach(string invalid in new[]{"<html>旧阅读版</html>",html+ReadingImport.EncodeTemplate(Fixture()),"<template id=\"zhiyue-data\" data-version=\"1\">%%%bad</template>","<template id=\"zhiyue-data\" data-version=\"1\">"+Convert.ToBase64String(Encoding.UTF8.GetBytes("{bad"))+"</template>"}) {
    bool rejected=false;try{ReadingImport.ParseHtml(invalid);}catch(InvalidDataException){rejected=true;}Check(rejected,"malformed/legacy rejected");
   }
   string raw=Json.Serialize(Fixture()).Replace("\"id\":1,","\"id\":1.5,");
   bool fraction=false;try{ReadingImport.ParseHtml("<template id=\"zhiyue-data\" data-version=\"1\">"+Convert.ToBase64String(Encoding.UTF8.GetBytes(raw))+"</template>");}catch(InvalidDataException){fraction=true;}Check(fraction,"fractional ID rejected before conversion");
   bool oversized=false;try{ReadingImport.ParseHtml(new string('x',ReadingImport.FileLimit+1));}catch(InvalidDataException){oversized=true;}Check(oversized,"32 MiB limit enforced");
   using(var bitmap=new System.Drawing.Bitmap(2,2))using(var image=new MemoryStream()) {
    bitmap.Save(image,System.Drawing.Imaging.ImageFormat.Png);document.covers.Add(new ReadingImport.Cover{noteId=1,dataUrl="data:image/png;base64,"+Convert.ToBase64String(image.ToArray())});
   }
   using(var locked=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read)) {
    Check(store.ImportReading(document).status==500,"write failure reported");
    Check(stable==File.ReadAllText(file)&&Directory.GetFiles(Path.Combine(root,"assets")).Length==0,"write failure rolls back assets and JSON");
   }
   Check(store.ImportReading(document).status==201,"retry after write failure succeeds");
   Check(Directory.GetFiles(Path.Combine(root,"assets")).Length==1,"validated cover saved");
   var snapshot=(FileStore.ReadingSnapshot)store.PrepareReadingExport(Body(new{scope="all"})).body;
   string export=ReadingExport.Render(snapshot);var again=ReadingImport.ParseHtml(export);
   Check(again.notes.Count==7&&again.folders.Count==7&&again.covers.Count==1,"new full export imports all contents");
   var only=(FileStore.ReadingSnapshot)store.PrepareReadingExport(Body(new{scope="note",noteId=first.id})).body;
   var scoped=ReadingImport.ParseHtml(ReadingExport.Render(only));Check(scoped.notes.Count==1&&scoped.relations.Count==0,"partial payload contains selected notes/relations only");
   Check(!scoped.notes[0].answer.Contains("(note:"),"partial payload removes outgoing references");
   Check(scoped.folders.All(f=>f.name!="原目录"),"payload excludes unrelated folder metadata");
   Check(scoped.folders.All(f=>f.description==null),"necessary ancestors omit unselected descriptions");
   var noTargets=new Dictionary<long,long>();
   Check(!ReadingImport.MapLinks("[\u0085](note:3)",noTargets).Contains("(note:"),"ECMAScript non-whitespace label cannot retain foreign ID");
   Check(ReadingImport.MapLinks("[\uFEFF](note:3)",noTargets)=="[\uFEFF](note:3)","ECMAScript whitespace-only label remains literal");
   Check(ReadingImport.MapLinks(@"[a\[b\]](note:3)",noTargets)=="a[b]（未包含或已删除）","plain bracket labels retain visible text without backslashes");
   Check(ReadingImport.MapLinks(@"[\[x\](note:2)](note:3)",noTargets)=="x（未包含或已删除）","nested link-like labels cannot become foreign ID links");
   Check(ReadingImport.MapLinks("[[x](note:3)](note:2)",noTargets)=="x（未包含或已删除）","downgrading cannot activate an enclosing foreign link");
   var mapped=new Dictionary<long,long>{{3,30}};
   Check(ReadingImport.MapLinks(@"[\[x\](note:2)](note:3)",mapped)==@"[\[x\](note:2)](note:30)","mapped links keep nested label syntax safely escaped");
   snapshot.notes[0].answer="[\u0085](note:3) [\uFEFF](note:3)";
   string unicodeExport=ReadingExport.Render(snapshot);
   Check(unicodeExport.Contains("\u0085</a>"),"export recognizes the same non-whitespace link label as JavaScript");
   Check(unicodeExport.Contains("[\uFEFF](note:3)"),"export keeps JavaScript whitespace-only link syntax literal");
   Console.WriteLine("PASS "+checks+" reading import checks");
  } catch(Exception error){Console.Error.WriteLine(error.Message);Environment.ExitCode=1;}
  finally{if(Path.GetFullPath(root).StartsWith(Path.GetFullPath(Path.GetTempPath())+"zhiyue-import-",StringComparison.OrdinalIgnoreCase))Directory.Delete(root,true);}
 }
}
