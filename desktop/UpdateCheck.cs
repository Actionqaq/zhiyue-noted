using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace StudyReviewDesktop
{
    internal static class UpdateCheck
    {
        internal const string ReleasesPage = "https://github.com/Actionqaq/zhiyue-noted/releases";
        private const string LatestApi = "https://api.github.com/repos/Actionqaq/zhiyue-noted/releases/latest";
        private const string Unavailable = "暂时无法读取公开正式版。仓库可能需要登录，或尚未发布正式版。可在浏览器中打开发布页查看。";
        private const string InvalidResponse = "无法识别发布信息。请打开发布页查看版本说明。";

        internal static async Task<string> LatestAsync(HttpClient client, Version current, CancellationToken cancel)
        {
            try
            {
                using (var request = new HttpRequestMessage(HttpMethod.Get, LatestApi))
                {
                    request.Headers.UserAgent.ParseAdd("Zhiyue/" + current.ToString(3));
                    request.Headers.Accept.ParseAdd("application/vnd.github+json");
                    using (var response = await client.SendAsync(request, cancel).ConfigureAwait(false))
                    {
                        if (response.StatusCode == HttpStatusCode.NotFound) return Unavailable;
                        if (response.StatusCode == HttpStatusCode.Forbidden || (int)response.StatusCode == 429)
                            return "GitHub 暂时限制了请求或拒绝访问。可以稍后再检查，或在浏览器中查看发布页。";
                        if (response.StatusCode != HttpStatusCode.OK)
                            return "GitHub 未能提供版本信息（HTTP " + (int)response.StatusCode + "）。请稍后再检查。";
                        string body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                        return DescribeRelease(current, body);
                    }
                }
            }
            catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
            {
                return "连接 GitHub 超时。请稍后再检查。";
            }
            catch (HttpRequestException)
            {
                return "未能连接 GitHub。请检查网络连接后重试。";
            }
        }

        private static string DescribeRelease(Version current, string body)
        {
            Dictionary<string, object> release;
            try { release = new JavaScriptSerializer().DeserializeObject(body) as Dictionary<string, object>; }
            catch (ArgumentException) { return InvalidResponse; }
            catch (InvalidOperationException) { return InvalidResponse; }
            if (release == null || !release.TryGetValue("draft", out object draft) || !(draft is bool)
                || !release.TryGetValue("prerelease", out object prerelease) || !(prerelease is bool)) return InvalidResponse;
            if ((bool)draft || (bool)prerelease) return Unavailable;

            if (!release.TryGetValue("tag_name", out object rawTag) || !(rawTag is string tag)) return InvalidResponse;
            var parts = Regex.Match(tag, @"\Av?(?<core>(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?\z");
            if (!parts.Success || !Version.TryParse(parts.Groups["core"].Value, out Version latest)) return InvalidResponse;
            var installed = new Version(current.Major, current.Minor, current.Build);
            int order = installed.CompareTo(latest);
            string status = order < 0 ? "有新版本可用。" : order > 0 ? "本机版本高于最新正式版。" : "已是最新正式版。";
            release.TryGetValue("body", out object notes);
            return "GitHub 最新正式版  v" + latest + "\n" + status + "\n\n" + Summary(notes as string);
        }

        private static string Summary(string notes)
        {
            var lines = new List<string>();
            foreach (string line in (notes ?? "").Split('\n'))
            {
                string value = line.Trim();
                if (value.Length == 0 || value.StartsWith("#") || value.StartsWith("---")) continue;
                if (value.Length > 512) value = value.Substring(0, 512);
                value = Regex.Replace(value, @"^\s*([-*+]|\d+[.)])\s+", "");
                value = Regex.Replace(value, @"\[([^\[\]]+)\]\([^)]+\)", "$1").Replace("**", "").Replace("`", "").Trim();
                if (value.Length == 0) continue;
                if (value.Length > 68)
                {
                    int length = char.IsHighSurrogate(value[67]) ? 67 : 68;
                    value = value.Substring(0, length).TrimEnd() + "…";
                }
                lines.Add("• " + value);
                if (lines.Count == 3) break;
            }
            return lines.Count == 0 ? "发布页暂未提供更新摘要。" : "更新摘要\n" + string.Join("\n", lines);
        }
    }
}
