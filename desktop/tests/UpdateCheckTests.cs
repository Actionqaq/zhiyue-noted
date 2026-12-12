using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using StudyReviewDesktop;

class UpdateCheckTests
{
    private static readonly Version Current = new Version(0, 1, 3, 0);
    private static int checks;

    private static void Check(bool condition, string message)
    {
        checks++;
        if (!condition) throw new Exception(message);
    }

    private sealed class FakeGitHub : HttpMessageHandler
    {
        internal Func<HttpResponseMessage> Respond;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel)
        {
            Check(request.RequestUri.AbsoluteUri == "https://api.github.com/repos/Actionqaq/zhiyue-noted/releases/latest", "official endpoint");
            Check(request.Method == HttpMethod.Get && request.Headers.Authorization == null, "anonymous GET");
            Check(request.Headers.UserAgent.ToString() == "Zhiyue/0.1.3", "user agent");
            cancel.ThrowIfCancellationRequested();
            return Task.FromResult(Respond());
        }
    }

    private static string Get(Func<HttpResponseMessage> respond, CancellationToken token = default)
    {
        using (var client = new HttpClient(new FakeGitHub { Respond = respond }))
            return UpdateCheck.LatestAsync(client, Current, token).GetAwaiter().GetResult().Message;
    }

    private static string Response(int status, string body = "") =>
        Get(() => new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body) });

    private static string Release(string tag, bool prerelease = false, bool draft = false, string body = "") =>
        Response(200, new JavaScriptSerializer().Serialize(new { tag_name = tag, prerelease, draft, body }));

    private sealed class DownloadServer : HttpMessageHandler
    {
        public byte[] Bytes = { 97, 98, 99 };
        public string Redirect;
        public bool DropFirst;
        public int Calls;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            if (DropFirst && Calls == 1) throw new HttpRequestException("dropped");
            Check(request.RequestUri.Scheme == "https" && request.Headers.Authorization == null, "anonymous HTTPS download");
            if (Redirect != null && Calls == 1)
            {
                var redirect = new HttpResponseMessage(HttpStatusCode.Found);
                redirect.Headers.Location = new Uri(Redirect);
                return Task.FromResult(redirect);
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Bytes) });
        }
    }

    private static void CheckPackages()
    {
        string tag = "v1.0.0";
        const string digest = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        object Artifact(string name) => new { name, size = 3, digest, browser_download_url = UpdateCheck.ReleasesPage + "/download/" + tag + "/" + name };
        string body = new JavaScriptSerializer().Serialize(new { draft = false, prerelease = false, tag_name = tag,
            assets = new[] { Artifact(UpdateCheck.Setup), Artifact(UpdateCheck.Portable) } });
        var info = UpdateCheck.DescribeRelease(Current, body);
        Check(info.Newer.ToString() == "1.0.0" && info.Installer.Name == UpdateCheck.Setup && info.Archive.Name == UpdateCheck.Portable, "package metadata");
        Check(UpdateCheck.DescribeRelease(Current, body.Replace(digest, "sha256:01")).Installer == null, "missing valid digest");
        Check(UpdateCheck.DescribeRelease(Current, body.Replace("github.com", "example.org")).Installer == null, "untrusted host");
        Check(UpdateCheck.DescribeRelease(new Version(1,0,0), body).Installer == null, "no reinstall");
        Check(UpdateCheck.DescribeRelease(new Version(2,0,0), body).Archive == null, "no downgrade");
        Check(UpdateCheck.DescribeRelease(Current, body.Replace("false","true")).Installer == null, "drafts excluded");
        var valid = new DownloadServer { Redirect = "https://release-assets.githubusercontent.com/github-production-release-asset/a" };
        using (var client = new HttpClient(valid))
        {
            byte[] bytes = UpdateCheck.DownloadAsync(client, info.Archive, CancellationToken.None).GetAwaiter().GetResult();
            Check(valid.Calls == 2 && bytes.Length == 3, "GitHub asset delivered");
            string testRoot = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "update-tests");
            Directory.CreateDirectory(testRoot);
            string path = Path.Combine(testRoot, Guid.NewGuid().ToString("N") + ".zip");
            try
            {
                UpdateCheck.SavePackage(info.Archive, bytes, path);
                Check(info.Archive.Matches(File.ReadAllBytes(path)), "verified bytes saved");
                try { UpdateCheck.SavePackage(info.Archive, bytes, path); throw new Exception("unrelated file overwritten"); }
                catch (IOException) { }
            }
            finally { if (File.Exists(path)) File.Delete(path); }
        }
        var dropped = new DownloadServer { DropFirst = true };
        using (var client = new HttpClient(dropped))
        {
            UpdateCheck.DownloadAsync(client, info.Installer, CancellationToken.None).GetAwaiter().GetResult();
            Check(dropped.Calls == 2, "one retry on dropped connection");
        }
        foreach (var server in new[] {
            new DownloadServer { Redirect = "https://example.org/payload" },
            new DownloadServer { Redirect = "http://release-assets.githubusercontent.com/a" },
            new DownloadServer { Bytes = new byte[] { 97, 98, 100 } },
            new DownloadServer { Bytes = new byte[0] } })
        {
            using (var client = new HttpClient(server))
            {
                try { UpdateCheck.DownloadAsync(client, info.Installer, CancellationToken.None).GetAwaiter().GetResult(); throw new Exception("unsafe package accepted"); }
                catch (InvalidDataException) { Check(server.Calls == 1, "stopped on bad redirect or tampering"); }
            }
        }
    }

    public static void Main()
    {
        try { CheckPackages(); }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name + " " + error.Message);
            Environment.Exit(1);
        }
        string newer = Release("v0.1.10", body: "## 功能变化\n\n- **目录**\n* [备份](https://example.org)\n1. 搜索\n- 第四条");
        Check(newer.Contains("v0.1.10") && newer.Contains("有新版本"), "numeric version ordering");
        Check(newer.Contains("• 目录\n• 备份\n• 搜索") && !newer.Contains("第四条") && !newer.Contains("example.org"), "readable summary");
        Check(Release("0.1.3").Contains("已是最新正式版"), "installed equals latest");
        Check(Release("v0.1.3+build.52").Contains("已是最新正式版"), "metadata does not affect precedence");
        Check(Release("v0.1.2").Contains("本机版本高于"), "installed newer");
        Check(Release("v1.0.0").Contains("暂未提供更新摘要"), "empty notes");
        Check(Release("v1.0.0", body: new string('文', 1000)).EndsWith("…"), "long lines bounded");
        Check(Release("v1.0.0", prerelease: true).Contains("暂时无法读取公开正式版"), "prerelease excluded");
        Check(Release("v1.0.0", draft: true).Contains("暂时无法读取公开正式版"), "draft excluded");
        Check(Release("v1.0.0-beta.1").Contains("无法识别"), "prerelease tag without flag");
        Check(Release("v0.01.3").Contains("无法识别"), "leading zero");
        Check(Response(200, "{}").Contains("无法识别"), "missing fields");
        Check(Response(200, "{no json").Contains("无法识别"), "malformed response");
        Check(Response(404).Contains("可能需要登录"), "private or no stable release");
        Check(Response(403).Contains("拒绝访问"), "forbidden");
        Check(Response(429).Contains("限制"), "rate limited");
        Check(Response(500).Contains("HTTP 500"), "server error");
        Check(Get(() => throw new HttpRequestException()).Contains("检查网络连接"), "offline");
        Check(Get(() => throw new TaskCanceledException()).Contains("超时"), "timeout");
        using (var source = new CancellationTokenSource())
        {
            source.Cancel();
            try { Get(() => new HttpResponseMessage(), source.Token); throw new Exception("cancellation ignored"); }
            catch (OperationCanceledException) { }
        }
        Check(UpdateCheck.ReleasesPage == "https://github.com/Actionqaq/zhiyue-noted/releases", "fixed browser destination");
        Console.WriteLine("Update checks passed (" + checks + " assertions).");
    }
}
