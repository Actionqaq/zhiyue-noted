using System;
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
            return UpdateCheck.LatestAsync(client, Current, token).GetAwaiter().GetResult();
    }

    private static string Response(int status, string body = "") =>
        Get(() => new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body) });

    private static string Release(string tag, bool prerelease = false, bool draft = false, string body = "") =>
        Response(200, new JavaScriptSerializer().Serialize(new { tag_name = tag, prerelease, draft, body }));

    public static void Main()
    {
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
