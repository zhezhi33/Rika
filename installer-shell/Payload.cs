using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Diagnostics;

namespace RikaSetup;

internal static class Payload
{
    private static Stream Resource(string name) =>
        Assembly.GetExecutingAssembly().GetManifestResourceStream("RikaSetup." + name)
        ?? throw new InvalidDataException("缺少安装资源 " + name);

    private static string Hash(Stream content) => Convert.ToHexString(SHA256.HashData(content));
    private static string HashFile(string path)
    {
        using var stream = File.OpenRead(path);
        return Hash(stream);
    }

    public static long RequiredSpace()
    {
        using var stream = Resource("payload.zip");
        using var zip = new ZipArchive(stream, ZipArchiveMode.Read);
        long bytes = zip.Entries.Sum(e => e.Length);
        return bytes + Math.Max(64L << 20, bytes / 5);
    }

    public static string DefaultDirectory()
    {
        try
        {
            var drive = new DriveInfo(@"D:\");
            if (drive.IsReady && drive.DriveType == DriveType.Fixed &&
                drive.AvailableFreeSpace >= RequiredSpace())
                return ManagedInstall.EmptyDestination(@"D:\RIKA") ? @"D:\RIKA" : ManagedInstall.Unoccupied(@"D:\RIKA-Installed");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        return ManagedInstall.Unoccupied(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "RIKA"));
    }

    public static string Target(string raw)
    {
        string dir = ManagedInstall.CanonicalDirectory(raw);
        if (!ManagedInstall.SafeTree(dir)) throw new IOException("安装目录包含链接，请选择独立目录");
        if (new DriveInfo(Path.GetPathRoot(dir)!).AvailableFreeSpace < RequiredSpace())
            throw new IOException("磁盘可用空间不足，请更换安装目录");
        return dir;
    }

    public static string Install(string root, bool registered, ManagedInstall? owned, Action<int,string,string> progress)
    {
        if (owned == null && !ManagedInstall.EmptyDestination(root))
            throw new IOException("所选目录不是空目录。请为正式安装选择单独的空目录，不会覆盖免安装版或未注册的副本。");
        if (owned != null && !StringComparer.OrdinalIgnoreCase.Equals(owned.Root,root))
            throw new IOException("只能维护当前已注册的 RIKA 目录。");
        using var stream = Resource("payload.zip");
        using var checksum = new StreamReader(Resource("payload.sha256"));
        if (!Hash(stream).Equals(checksum.ReadToEnd().Trim(), StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("内置安装包完整性校验失败");
        stream.Position = 0;
        using var zip = new ZipArchive(stream, ZipArchiveMode.Read);
        var entries = zip.Entries.Where(e => e.Name.Length > 0).ToList();
        var exe = Path.Combine(root, "RIKA.exe");
        var archive = Path.Combine(root, "resources", "app.asar");
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var manifest = new List<ProgramFile>();
        var destinations = new List<string>();
        var manifestPath = Path.Combine(root,ManagedInstall.ManifestName);
        var uninstall = Path.Combine(root,ManagedInstall.UninstallerName);
        if (!ManagedInstall.SafeTree(manifestPath) || !ManagedInstall.SafeTree(uninstall) ||
            Directory.Exists(manifestPath) || Directory.Exists(uninstall) ||
            File.Exists(manifestPath) && (owned?.ManifestSha256 == null || !ManagedInstall.MatchesHash(manifestPath,owned.ManifestSha256)) ||
            File.Exists(uninstall) && owned?.HasVerifiedUninstaller != true)
            throw new IOException("目录中已有未验证的同名卸载程序或安装清单。不会覆盖。");
        foreach (var entry in entries)
        {
            string dest = ManagedInstall.FileUnder(root,entry.FullName);
            if (!paths.Add(dest)) throw new InvalidDataException("安装包含有重复路径 " + entry.FullName);
            if (Directory.Exists(dest) || (File.Exists(dest) && owned?.Files.ContainsKey(dest) != true))
                throw new IOException("目录中已有非 RIKA 管理的同名内容：" + entry.FullName);
            if (!ManagedInstall.SafeTree(dest)) throw new IOException("安装目录包含链接，请选择独立目录");
            destinations.Add(dest);
        }
        if (!paths.Contains(exe) || !paths.Contains(archive)) throw new InvalidDataException("缺少主程序或应用资源");
        Directory.CreateDirectory(root);

        int last = -1;
        for (int i = 0; i < entries.Count; i++)
        {
            var entry = entries[i];
            string dest = destinations[i];
            if (!ManagedInstall.SafeTree(dest)) throw new IOException("安装目录包含链接，请选择独立目录");
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            using var source = entry.Open();
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            string temp = dest + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    var buffer = System.Buffers.ArrayPool<byte>.Shared.Rent(131072);
                    try
                    {
                        int count;
                        while ((count = source.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            hash.AppendData(buffer, 0, count);
                            output.Write(buffer, 0, count);
                        }
                        if (output.Length != entry.Length) throw new IOException("文件长度校验失败 " + entry.Name);
                    }
                    finally { System.Buffers.ArrayPool<byte>.Shared.Return(buffer); }
                }
                string expected = Convert.ToHexString(hash.GetHashAndReset());
                if ((dest == exe || dest == archive) && HashFile(temp) != expected)
                    throw new IOException("关键文件校验失败 " + entry.Name);
                File.Move(temp, dest, owned?.Files.ContainsKey(dest) == true);
                manifest.Add(new(entry.FullName, expected));
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
            int pct = 14 + (i + 1) * 76 / entries.Count;
            if (pct != last) progress(last = pct, "正在安装程序文件…", entry.FullName);
        }
        if (owned != null)
            manifest.AddRange(owned.Files.Where(p => !paths.Contains(p.Key)).Select(p=>p.Value));
        using var uninstaller = Resource(ManagedInstall.UninstallerName);
        using var data = new MemoryStream();
        uninstaller.CopyTo(data);
        var bytes = data.ToArray();
        string uninstallHash = Convert.ToHexString(SHA256.HashData(bytes));
        var receiptBytes = JsonSerializer.SerializeToUtf8Bytes(new {
            Format=2, Root=root, Registered=registered,
            Version=Assembly.GetExecutingAssembly().GetName().Version!.ToString(3),
            UninstallerSha256=uninstallHash,
            InstallationId=owned == null ? Guid.NewGuid().ToString("N") : owned.InstallationId,
            Entries=manifest
        });
        WriteVerified(uninstall,bytes,owned?.UninstallerSha256);
        WriteVerified(manifestPath,receiptBytes,owned?.ManifestSha256);
        return Convert.ToHexString(SHA256.HashData(receiptBytes));
    }

    private static void WriteVerified(string path,byte[] bytes,string? ownedSha)
    {
        if (!ManagedInstall.SafeTree(path) || Directory.Exists(path) ||
            File.Exists(path) && (ownedSha == null || !ManagedInstall.MatchesHash(path,ownedSha)))
            throw new IOException("拒绝覆盖未验证的安装文件："+Path.GetFileName(path));
        string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var file = new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                file.Write(bytes);
            if (HashFile(temp) != Convert.ToHexString(SHA256.HashData(bytes)))
                throw new IOException("安装文件校验失败："+Path.GetFileName(path));
            File.Move(temp,path,ownedSha != null);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    public static string BuildUninstaller(string manifestSha)
    {
        using var script = new StreamReader(Resource("uninstall.ps1"));
        return script.ReadToEnd().Replace("__MANIFEST_HASH__",manifestSha);
    }

    internal static void RetireLegacy(ManagedInstall? old)
    {
        if (old == null || !old.UsesLegacyScript) return;
        try
        {
            string m=Path.Combine(old.Root,ManagedInstall.LegacyManifestName);
            string s=Path.Combine(old.Root,ManagedInstall.LegacyScriptName);
            if (ManagedInstall.SafeTree(m) && ManagedInstall.SafeTree(s) && File.Exists(m) && File.Exists(s) &&
                new FileInfo(m).Length <= 4_194_304 && new FileInfo(s).Length <= 32768 &&
                File.ReadAllText(s).Replace("\r\n","\n") == BuildUninstaller(HashFile(m)).Replace("\r\n","\n"))
            {
                File.Delete(s);
                File.Delete(m);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }

    public static string UninstallCommand(string root) =>
        $"-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \"{Path.Combine(root, "Uninstall-RIKA.ps1")}\"";

    // 隔离测试不注册系统卸载项、不创建快捷方式，也不查找或退出用户的进程。
    public static int SelfTest()
    {
        string root = Directory.CreateTempSubdirectory("RIKA-check-").FullName;
        try
        {
            root = Target(root);
            string portable = Directory.CreateDirectory(Path.Combine(root,"portable-fixture")).FullName;
            File.WriteAllText(Path.Combine(portable,"RIKA.exe"),"portable must survive");
            try { Install(portable,false,null,(_,_,_)=>{}); throw new InvalidOperationException("portable overwrite permitted"); }
            catch (IOException) { }
            if (File.ReadAllText(Path.Combine(portable,"RIKA.exe")) != "portable must survive" ||
                ManagedInstall.Read(portable,"RIKA","RIKA","2.0.1",ManagedInstall.RegisteredCommand(portable)) != null)
                throw new IOException("免安装副本不应被识别为已安装");
            File.Delete(Path.Combine(portable,"RIKA.exe"));
            Directory.Delete(portable);
            string version = Assembly.GetExecutingAssembly().GetName().Version!.ToString(3);
            var command = ManagedInstall.RegisteredCommand(root);
            string manifestPath = Path.Combine(root,ManagedInstall.ManifestName);
            string uninstallPath = Path.Combine(root,ManagedInstall.UninstallerName);
            string sha = Install(root,false,null,(_,_,_)=>{});
            ManagedInstall? Read(string givenHash) => ManagedInstall.Read(root,"RIKA","RIKA",version,command,false,givenHash);
            var receipt = Read(sha) ?? throw new IOException("Installed EXE receipt was not recognized");
            if (!Guid.TryParseExact(receipt.InstallationId,"N",out _) || !receipt.HasVerifiedUninstaller ||
                !receipt.ProgramPresent || new FileInfo(uninstallPath).Length > 16*1024*1024 ||
                File.Exists(Path.Combine(root,ManagedInstall.LegacyScriptName)) ||
                ManagedInstall.Read(root,"RIKA","RIKA",version,command,manifestSha256:sha) != null ||
                ManagedInstall.Read(root,"RIKA","RIKA",version,"Uninstall-RIKA.cmd",false,sha) != null ||
                Read(new string('0',64)) != null)
                throw new IOException("Untrusted registration, exact lightweight EXE or matching required receipt failed");

            // Probe only the EXE that the installation actually put in the temporary fixture.
            using (var ui = Process.Start(new ProcessStartInfo(uninstallPath,"--ui-self-test")
            {
                UseShellExecute=false,CreateNoWindow=true,RedirectStandardError=true,RedirectStandardOutput=true
            })!)
            {
                var errors=ui.StandardError.ReadToEndAsync();
                var output=ui.StandardOutput.ReadToEndAsync();
                if (!ui.WaitForExit(25000) || ui.ExitCode != 0)
                    throw new IOException("Standalone WebView2 UI probe failed: " + (ui.HasExited ? errors.Result : "timeout"));
                Console.Out.WriteLine(output.Result.Trim());
            }

            // Build an old modern PS1 receipt over the same test files, plus non-owned data.
            var legacyManifest=Path.Combine(root,ManagedInstall.LegacyManifestName);
            var legacyScript=Path.Combine(root,ManagedInstall.LegacyScriptName);
            File.WriteAllText(legacyManifest,JsonSerializer.Serialize(new {Root=root,Registered=false,Entries=receipt.Files.Values}));
            File.WriteAllText(legacyScript,BuildUninstaller(HashFile(legacyManifest)),new UTF8Encoding(true));
            File.Delete(manifestPath);
            File.Delete(uninstallPath);
            string asar = Path.Combine(root,"resources","app.asar");
            File.Delete(asar);
            var old = ManagedInstall.Read(root,"RIKA","RIKA",version,ManagedInstall.LegacyRegisteredCommand(root),false);
            if (old == null || !old.UsesLegacyScript || old.ProgramPresent)
                throw new IOException("Prior verified PS1 receipt must keep its repair option");
            string song = Path.Combine(root,"RIKA Music","sample.wav");
            string other = Path.Combine(root,"resources","user.txt");
            Directory.CreateDirectory(Path.GetDirectoryName(song)!);
            File.WriteAllText(song,"keep-audio");
            File.WriteAllText(other,"keep-user");
            var binding = Read(Install(root,false,old,(_,_,_)=>{}));
            if (binding?.ProgramPresent != true || !binding.HasVerifiedUninstaller || binding.InstallationId != null ||
                !File.Exists(legacyScript))
                throw new IOException("Migrated installer did not repair or did not preserve rollback until registration");
            RetireLegacy(old);
            if (File.Exists(legacyScript) || File.Exists(legacyManifest))
                throw new IOException("Verified legacy shim was not retired");
            string changed = Path.Combine(root,"LICENSE.electron.txt");
            File.WriteAllText(changed,"keep-modified");
            // Neither the normal entry point nor optional args may select this unregistered fixture.
            if (UninstallApp.MatchInstalled(root,uninstallPath) != null)
                throw new IOException("Unregistered path unexpectedly authorized");
            File.AppendAllText(manifestPath,"\n");
            try { UninstallApp.Remove(binding,false); throw new InvalidOperationException("Tampered uninstaller receipt was accepted"); }
            catch (IOException) { }
            if (!File.Exists(asar)) throw new IOException("Refused removal changed program files");
            var cleanManifest = File.ReadAllText(manifestPath).TrimEnd('\n');
            File.WriteAllText(manifestPath,cleanManifest);
            UninstallApp.Remove(binding,false);
            if (File.Exists(Path.Combine(root,"RIKA.exe")) || File.Exists(asar) || File.Exists(uninstallPath) ||
                File.Exists(manifestPath) || File.ReadAllText(song) != "keep-audio" ||
                File.ReadAllText(other) != "keep-user" || File.ReadAllText(changed) != "keep-modified")
                throw new IOException("Installation or guarded EXE removal failed");
            Console.Out.WriteLine("PASS fresh thin EXE, exact registered command/receipt gate, PS1 migration/repair, tamper refusal, temporary removal preserves music & other data");
            foreach (string file in new[] { song, other, changed }) File.Delete(file);
            Directory.Delete(Path.GetDirectoryName(song)!);
            Directory.Delete(Path.GetDirectoryName(other)!);
            Directory.Delete(root);
            return 0;
        }
        catch (Exception e)
        {
            Console.OpenStandardError().Write(Encoding.UTF8.GetBytes(root + Environment.NewLine + e));
            return 1;
        }
    }
}