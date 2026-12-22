using System.Text.Json;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace RikaSetup;

internal sealed record ProgramFile(string Name, string Hash);
internal sealed record ManagedInstall(string Root, Version Version, Dictionary<string,ProgramFile> Files, bool ProgramPresent,
                                    string? ManifestSha256, string? UninstallerSha256, string? InstallationId)
{
    public const string RegistryPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\RIKA";
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public const string UninstallerName = "Uninstall-RIKA.exe";
    public const string ManifestName = "rika-install-manifest.json";
    public const string LegacyManifestName = "rika-program-files.json";
    public const string LegacyScriptName = "Uninstall-RIKA.ps1";
    public const string ManifestRegistryValue = "RikaManifestSha256";
    public bool UsesLegacyScript => ManifestSha256 == null;
    public string UninstallerPath => Path.Combine(Root,UninstallerName);
    public bool HasVerifiedUninstaller => UninstallerSha256 != null && MatchesHash(UninstallerPath,UninstallerSha256);
    public static string PowerShell => Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
    public static string RegisteredCommand(string root) => "\"" + Path.Combine(root,UninstallerName) + "\"";
    public static string LegacyRegisteredCommand(string root) => "\"" + PowerShell + "\" " + Payload.UninstallCommand(root);
    internal static string HashFile(string file)
    {
        using var stream = File.OpenRead(file);
        return Convert.ToHexString(SHA256.HashData(stream));
    }

    internal static bool MatchesHash(string file,string sha)
    {
        try { return SafeTree(file) && File.Exists(file) && Names.Equals(HashFile(file),sha); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return false; }
    }

    private static bool ValidHash(string? hash) => hash != null && Regex.IsMatch(hash,@"\A[0-9A-Fa-f]{64}\z");
    public static ManagedInstall? Detect()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RegistryPath);
            return Read(key?.GetValue("InstallLocation") as string,
                        key?.GetValue("DisplayName") as string,
                        key?.GetValue("Publisher") as string,
                        key?.GetValue("DisplayVersion") as string,
                        key?.GetValue("UninstallString") as string,
                        manifestSha256:key?.GetValue(ManifestRegistryValue) as string);
        }
        catch { return null; }
    }

    internal static ManagedInstall? Read(string? raw, string? name, string? publisher, string? version, string? command,
                                         bool requireRegistered = true, string? manifestSha256 = null)
    {
        try
        {
            if (raw == null || !Names.Equals(name,"RIKA") || !Names.Equals(publisher,"RIKA") ||
                !Version.TryParse(version,out var v)) return null;
            string root = CanonicalDirectory(raw);
            bool legacy = Names.Equals(command,LegacyRegisteredCommand(root));
            if ((!legacy && !Names.Equals(command,RegisteredCommand(root))) || !SafeTree(root)) return null;
            string manifest = Path.Combine(root,legacy ? LegacyManifestName : ManifestName);
            if (!SafeTree(manifest) || !File.Exists(manifest) || new FileInfo(manifest).Length > 4_194_304) return null;
            byte[] bytes = File.ReadAllBytes(manifest);
            if (legacy)
            {
                string script = Path.Combine(root,LegacyScriptName);
                if (!SafeTree(script) || !File.Exists(script) || new FileInfo(script).Length > 32768 ||
                    Normalize(File.ReadAllText(script)) != Normalize(Payload.BuildUninstaller(Convert.ToHexString(SHA256.HashData(bytes)))))
                    return null;
            }
            else if (!ValidHash(manifestSha256) || !Names.Equals(Convert.ToHexString(SHA256.HashData(bytes)),manifestSha256))
                return null;
            using var doc = JsonDocument.Parse(bytes,new JsonDocumentOptions { MaxDepth = 6 });
            var obj = doc.RootElement;
            string? exeHash = legacy ? null : obj.GetProperty("UninstallerSha256").GetString();
            if (!legacy && (!ValidHash(exeHash) || obj.GetProperty("Format").GetInt32() != 2 ||
                obj.GetProperty("Version").GetString() != v.ToString())) return null;
            if (!Names.Equals(obj.GetProperty("Root").GetString(),root) ||
                obj.GetProperty("Registered").GetBoolean() != requireRegistered) return null;
            string? installationId = null;
            if (!legacy && obj.TryGetProperty("InstallationId",out var id) && id.ValueKind == JsonValueKind.String &&
                Guid.TryParseExact(id.GetString(),"N",out var parsedId)) installationId = parsedId.ToString("N");
            var entries = obj.GetProperty("Entries");
            if (entries.GetArrayLength() is < 2 or > 25000) return null;
            var files = new Dictionary<string,ProgramFile>(Names);
            foreach (var entry in entries.EnumerateArray())
            {
                var relative = entry.GetProperty("Name").GetString() ?? "";
                var hash = entry.GetProperty("Hash").GetString() ?? "";
                if (!Regex.IsMatch(hash, @"^[0-9A-Fa-f]{64}$")) return null;
                var path = FileUnder(root,relative);
                if (!files.TryAdd(path,new(relative,hash))) return null;
            }
            string app = Path.Combine(root,"RIKA.exe"), asar = Path.Combine(root,"resources","app.asar");
            if (!files.ContainsKey(app) || !files.ContainsKey(asar)) return null;
            return new(root,v,files,File.Exists(app) && File.Exists(asar) && SafeTree(app) && SafeTree(asar),
                legacy ? null : manifestSha256,exeHash,installationId);
        }
        catch { return null; }
    }

    private static string Normalize(string s) => s.Replace("\r\n","\n",StringComparison.Ordinal);
    public static string CanonicalDirectory(string raw)
    {
        if (!Path.IsPathFullyQualified(raw) || !Regex.IsMatch(raw,@"^[A-Za-z]:[\\/]"))
            throw new IOException("请选择本机磁盘上的完整路径");
        var path = Path.TrimEndingDirectorySeparator(Path.GetFullPath(raw));
        if (path.Length < 4 || Path.GetFileName(path).Equals("RIKA Music",StringComparison.OrdinalIgnoreCase) ||
            path.IndexOf(':',2) >= 0)
            throw new IOException("请为 RIKA 选择独立的程序目录");
        return path;
    }

    public static string FileUnder(string root,string relative)
    {
        string p = relative.Replace('/','\\');
        string[] segments = p.Split('\\');
        if (segments.Length == 0 || segments.Any(s => s.Length == 0 || s.Equals(".") || s.Equals("..") ||
                s.EndsWith(' ') || s.EndsWith('.') || s.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                s.Equals("RIKA Music",StringComparison.OrdinalIgnoreCase) ||
                Regex.IsMatch(s,@"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)",RegexOptions.IgnoreCase)))
            throw new InvalidDataException("程序文件路径超出安装目录");
        string path=Path.GetFullPath(Path.Combine(root,p));
        if (!path.StartsWith(root + "\\",StringComparison.OrdinalIgnoreCase) ||
            Names.Equals(path,Path.Combine(root,ManifestName)) ||
            Names.Equals(path,Path.Combine(root,LegacyManifestName)) ||
            Names.Equals(path,Path.Combine(root,LegacyScriptName)) ||
            Names.Equals(path,Path.Combine(root,UninstallerName)) ||
            Names.Equals(path,Path.Combine(root,"Uninstall-RIKA.cmd")))
            throw new InvalidDataException("程序文件路径超出安装目录");
        return path;
    }

    public static bool SafeTree(string path)
    {
        for (string? p = path; p != null; p = Path.GetDirectoryName(p))
        {
            try
            {
                if ((File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0) return false;
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
        return true;
    }

    public static bool EmptyDestination(string path) =>
        SafeTree(path) && !File.Exists(path) &&
        (!Directory.Exists(path) || !Directory.EnumerateFileSystemEntries(path).Any());

    public static string Unoccupied(string preferred)
    {
        if (EmptyDestination(preferred)) return preferred;
        for (var n = 2; n <= 50; n++)
        {
            string candidate = preferred + "-" + n;
            if (EmptyDestination(candidate)) return candidate;
        }
        throw new IOException("默认位置已占用，请手动选择空目录");
    }
}
