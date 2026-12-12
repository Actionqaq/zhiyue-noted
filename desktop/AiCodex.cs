using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace StudyReviewDesktop
{
    internal static class AiCodex
    {
        internal static string FindExecutable()
        {
            // Only launch an absolute executable from PATH. Do not search the notebook directory or run shell wrappers.
            foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
                string folder = entry.Trim().Trim('"');
                if (folder.Length < 3 || folder[1] != ':' || (folder[2] != '\\' && folder[2] != '/')) continue;
                try {
                    string path = Path.Combine(folder, "codex.exe");
                    if (File.Exists(path)) return Path.GetFullPath(path);
                } catch (ArgumentException) { }
            }
            return null;
        }

        internal static bool Connect(string executable, string app, string directory)
        {
            using (var mutex = new Mutex(false, "Local\\Zhiyue-Codex-Connect")) {
                try {
                    if (!mutex.WaitOne(0)) throw new InvalidDataException("另一个知页窗口正在配置 Codex，请稍后重试。");
                } catch (AbandonedMutexException) { }
                try { return AddIfMissing(arguments => Run(executable, arguments), app, directory); }
                finally { mutex.ReleaseMutex(); }
            }
        }

        internal static bool AddIfMissing(Func<string, string> run, string app, string directory)
        {
            const string list = "mcp list --json";
            if (ContainsServer(run(list))) return false;
            run("mcp add zhiyue -- " + QuotePath(app) + " --mcp --data-dir " + QuotePath(directory));
            if (!ContainsServer(run(list))) throw new InvalidDataException("Codex 尚未列出 zhiyue，请先检查已有配置。");
            return true;
        }

        static bool ContainsServer(string output)
        {
            try {
                if (new JavaScriptSerializer().DeserializeObject(output) is object[] servers) {
                    foreach (var entry in servers) {
                        if (!(entry is Dictionary<string, object> server) || !server.TryGetValue("name", out object value)
                            || !(value is string name) || string.IsNullOrWhiteSpace(name))
                            throw new InvalidDataException("无法识别 Codex 的服务名称，请检查已有配置。");
                        if (string.Equals(name, "zhiyue", StringComparison.OrdinalIgnoreCase)) return true;
                    }
                    return false;
                }
            } catch (Exception error) when (error is ArgumentException || error is InvalidOperationException || error is FormatException || error is OverflowException) { }
            throw new InvalidDataException("无法解析 Codex 的服务列表，请检查已有配置和客户端版本。");
        }

        static string QuotePath(string path)
        {
            if (string.IsNullOrWhiteSpace(path) || path.IndexOfAny(new[] { '"', '\r', '\n', '\0' }) >= 0)
                throw new InvalidDataException("程序或知识库路径无效。");
            // Windows argv requires doubling backslashes immediately before a closing quote.
            return "\"" + path + new string('\\', path.Length - path.TrimEnd('\\').Length) + "\"";
        }

        static string Run(string executable, string arguments)
        {
            var start = new ProcessStartInfo(executable, arguments) {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            using (var process = Process.Start(start)) {
                process.StandardInput.Close();
                var output = process.StandardOutput.ReadToEndAsync();
                var errors = process.StandardError.ReadToEndAsync();
                if (!process.WaitForExit(15000)) {
                    try { process.Kill(); } catch (InvalidOperationException) { }
                    throw new InvalidDataException("等待 Codex 超时。请先检查现有配置，避免重复连接。");
                }
                // The CLI may print other services' credentials. Keep stdout and stderr out of notices and logs.
                errors.GetAwaiter().GetResult();
                if (process.ExitCode != 0) throw new InvalidDataException("Codex 未能完成配置检查或添加，请检查客户端版本、现有配置与写入权限。");
                return output.GetAwaiter().GetResult();
            }
        }
    }
}
