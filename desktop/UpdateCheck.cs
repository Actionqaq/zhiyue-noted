using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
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

        internal const string Setup = "Zhiyue-Setup-Windows-x64.exe";
        internal const string Portable = "Zhiyue-Portable-Windows-x64.zip";
        internal const int DownloadLimit = 64 * 1024 * 1024;
        internal sealed class Release
        {
            public readonly string Message;
            public readonly Version Newer;
            public readonly Package Installer, Archive;
            internal Release(string message, Version newer = null, Package installer = null, Package archive = null)
            {
                Message = message; Newer = newer; Installer = installer; Archive = archive;
            }
        }
        internal sealed class Package
        {
            internal string Name, Url, Sha256;
            internal int Size;
            internal bool Matches(byte[] content)
            {
                if (content == null || content.Length != Size) return false;
                using (var sha = SHA256.Create())
                    return string.Equals(BitConverter.ToString(sha.ComputeHash(content)).Replace("-", ""), Sha256, StringComparison.OrdinalIgnoreCase);
            }
        }

        internal static async Task<Release> LatestAsync(HttpClient client, Version current, CancellationToken cancel)
        {
            try
            {
                using (var request = new HttpRequestMessage(HttpMethod.Get, LatestApi))
                {
                    request.Headers.UserAgent.ParseAdd("Zhiyue/" + current.ToString(3));
                    request.Headers.Accept.ParseAdd("application/vnd.github+json");
                    using (var response = await client.SendAsync(request, cancel).ConfigureAwait(false))
                    {
                        if (response.StatusCode == HttpStatusCode.NotFound) return new Release(Unavailable);
                        if (response.StatusCode == HttpStatusCode.Forbidden || (int)response.StatusCode == 429)
                            return new Release("GitHub 暂时限制了请求或拒绝访问。可以稍后再检查，或在浏览器中查看发布页。");
                        if (response.StatusCode != HttpStatusCode.OK)
                            return new Release("GitHub 未能提供版本信息（HTTP " + (int)response.StatusCode + "）。请稍后再检查。");
                        string body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                        return DescribeRelease(current, body);
                    }
                }
            }
            catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
            {
                return new Release("连接 GitHub 超时。请稍后再检查。");
            }
            catch (HttpRequestException)
            {
                return new Release("未能连接 GitHub。请检查网络连接后重试。");
            }
        }

        internal static Release DescribeRelease(Version current, string body)
        {
            Dictionary<string, object> release;
            try { release = new JavaScriptSerializer().DeserializeObject(body) as Dictionary<string, object>; }
            catch (ArgumentException) { return new Release(InvalidResponse); }
            catch (InvalidOperationException) { return new Release(InvalidResponse); }
            if (release == null || !release.TryGetValue("draft", out object draft) || !(draft is bool)
                || !release.TryGetValue("prerelease", out object prerelease) || !(prerelease is bool)) return new Release(InvalidResponse);
            if ((bool)draft || (bool)prerelease) return new Release(Unavailable);

            if (!release.TryGetValue("tag_name", out object rawTag) || !(rawTag is string tag)) return new Release(InvalidResponse);
            var parts = Regex.Match(tag, @"\Av?(?<core>(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?\z");
            if (!parts.Success || !Version.TryParse(parts.Groups["core"].Value, out Version latest)) return new Release(InvalidResponse);
            var installed = new Version(current.Major, current.Minor, current.Build);
            int order = installed.CompareTo(latest);
            string status = order < 0 ? "有新版本可用。" : order > 0 ? "本机版本高于最新正式版。" : "已是最新正式版。";
            release.TryGetValue("body", out object notes);
            string message = "GitHub 最新正式版  v" + latest + "\n" + status + "\n\n" + Summary(notes as string);
            if (order >= 0) return new Release(message);
            release.TryGetValue("assets", out object assets);
            return new Release(message, latest, FindPackage(assets, tag, Setup), FindPackage(assets, tag, Portable));
        }

        private static Package FindPackage(object raw, string tag, string name)
        {
            if (!(raw is object[] assets)) return null;
            string url = ReleasesPage + "/download/" + tag + "/" + name;
            foreach (var item in assets)
            {
                if (!(item is Dictionary<string, object> asset)
                    || !asset.TryGetValue("name", out object file) || file as string != name
                    || !asset.TryGetValue("browser_download_url", out object link) || link as string != url
                    || !asset.TryGetValue("size", out object bytes) || !(bytes is int size) || size < 1 || size > DownloadLimit
                    || !asset.TryGetValue("digest", out object rawDigest) || !(rawDigest is string digest)
                    || !Regex.IsMatch(digest, @"\Asha256:[a-fA-F0-9]{64}\z")) continue;
                return new Package { Name = name, Url = url, Sha256 = digest.Substring(7), Size = size };
            }
            return null;
        }

        // .NET Framework rejects a named NTFS stream in File.WriteAllText.
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, FileShare share,
            IntPtr security, FileMode mode, uint attributes, IntPtr template);

        internal static void SavePackage(Package package, byte[] bytes, string path)
        {
            if (!package.Matches(bytes)) throw new InvalidDataException("校验失败，未保存。");
            string staged = Path.Combine(Path.GetDirectoryName(path), ".zhiyue-" + Guid.NewGuid().ToString("N") + ".tmp");
            var file = new FileStream(staged, FileMode.CreateNew, FileAccess.Write);
            try
            {
                using (file) file.Write(bytes, 0, bytes.Length);
                // Preserve standard Windows prompts for files downloaded from the Internet.
                using (var handle = CreateFile(staged + ":Zone.Identifier", 0x40000000, FileShare.None, IntPtr.Zero,
                    FileMode.Create, 0, IntPtr.Zero))
                {
                    if (handle.IsInvalid) throw new IOException("无法标注下载来源。");
                    using (var stream = new FileStream(handle, FileAccess.Write))
                    using (var writer = new StreamWriter(stream))
                        writer.Write("[ZoneTransfer]\r\nZoneId=3\r\n");
                }
                File.Move(staged, path);
            }
            finally { if (File.Exists(staged)) File.Delete(staged); }
        }

        internal static async Task<byte[]> DownloadAsync(HttpClient client, Package package, CancellationToken token)
        {
            try { return await DownloadOnceAsync(client, package, token).ConfigureAwait(false); }
            catch (HttpRequestException) when (!token.IsCancellationRequested)
            {
                // Retry a dropped connection once, never a failed digest or disallowed redirect.
                await Task.Delay(750, token).ConfigureAwait(false);
                return await DownloadOnceAsync(client, package, token).ConfigureAwait(false);
            }
        }

        private static async Task<byte[]> DownloadOnceAsync(HttpClient client, Package package, CancellationToken token)
        {
            var next = new Uri(package.Url);
            for (int step = 0; step < 4; step++)
            {
                using (var response = await client.GetAsync(next, token).ConfigureAwait(false))
                {
                    if (response.StatusCode == HttpStatusCode.OK)
                    {
                        var bytes = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                        if (!package.Matches(bytes)) throw new InvalidDataException("更新包的大小或 SHA-256 与发布信息不一致，已停止更新。");
                        return bytes;
                    }
                    var target = response.Headers.Location;
                    if ((int)response.StatusCode < 300 || (int)response.StatusCode >= 400 || target == null
                        || !target.IsAbsoluteUri || target.Scheme != Uri.UriSchemeHttps || !target.IsDefaultPort || target.UserInfo.Length != 0
                        || (target.Host != "release-assets.githubusercontent.com" && target.Host != "objects.githubusercontent.com"))
                        break;
                    next = target;
                }
            }
            throw new InvalidDataException("无法从 GitHub 获取此更新包。可稍后再试或打开官方发布页。");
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
