using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace RikaSetup;

internal static class UninstallApp
{
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    internal static ManagedInstall? MatchInstalled(string root,string executable)
    {
        var current = ManagedInstall.Detect();
        if (current == null || current.UsesLegacyScript ||
            !Names.Equals(current.Root,root) || current.UninstallerSha256 == null ||
            !current.HasVerifiedUninstaller || !ManagedInstall.MatchesHash(executable,current.UninstallerSha256)) return null;
        return current;
    }

    internal static string? RelocatedRoot(string executable,string raw)
    {
        try
        {
            string root = ManagedInstall.CanonicalDirectory(raw);
            var current = MatchInstalled(root,executable);
            return current != null && Names.Equals(executable,TemporaryExe(current)) ? root : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException) { return null; }
    }

    private static string TemporaryExe(ManagedInstall current)
    {
        string hash = current.UninstallerSha256 ?? throw new InvalidOperationException();
        string dir = Path.Combine(Path.GetTempPath(),"RIKA-Uninstall-"+hash);
        return Path.GetFullPath(Path.Combine(dir,ManagedInstall.UninstallerName));
    }

    // Run from the verified temporary copy, so Windows does not lock the installed EXE during removal.
    internal static bool LaunchVerifiedCopy(string executable)
    {
        try
        {
            string? root = Path.GetDirectoryName(executable);
            if (root == null) return false;
            var current = MatchInstalled(root,executable);
            if (current == null || !Names.Equals(current.UninstallerPath,executable)) return false;
            string temp = TemporaryExe(current);
            if (!ManagedInstall.SafeTree(temp)) throw new IOException("临时目录包含链接");
            string scratch=Path.GetDirectoryName(temp)!;
            Directory.CreateDirectory(scratch);
            if (!File.Exists(temp))
            {
                try { File.Copy(executable,temp,false); }
                catch (IOException) when (File.Exists(temp)) { } // only reuse if the exact hash below matches
            }
            if (!ManagedInstall.MatchesHash(temp,current.UninstallerSha256!))
                throw new IOException("临时卸载程序校验失败");
            var info=new ProcessStartInfo(temp){ UseShellExecute=false,WorkingDirectory=scratch };
            info.ArgumentList.Add("--uninstall-relocated");
            info.ArgumentList.Add(current.Root);
            using var child=Process.Start(info);
            return child != null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception) { return false; }
    }

    internal static void Remove(ManagedInstall shown,bool registry)
    {
        if (shown.UsesLegacyScript || shown.ManifestSha256 == null || shown.UninstallerSha256 == null)
            throw new IOException("卸载清单无效");
        string root = shown.Root;
        string manifest = Path.Combine(root,ManagedInstall.ManifestName);
        string id=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(root.ToUpperInvariant())));
        using var gate=new Mutex(false,@"Local\RIKA-Uninstall-"+id);
        bool held;
        try { held=gate.WaitOne(0); }
        catch (AbandonedMutexException) { held=true; }
        if (!held) throw new IOException("有一个 RIKA 卸载操作正在执行。");
        try
        {
            ManagedInstall? current = registry ? ManagedInstall.Detect() :
                ManagedInstall.Read(root,"RIKA","RIKA",shown.Version.ToString(),ManagedInstall.RegisteredCommand(root),false,shown.ManifestSha256);
            if (current == null || !Names.Equals(current.Root,root) ||
                !Names.Equals(current.ManifestSha256,shown.ManifestSha256))
                throw new IOException("已验证的安装清单已变化。没有删除任何文件。");

            var dirs=new HashSet<string>(Names);
            foreach (var pair in current.Files)
            {
                string file=pair.Key;
                if (!ManagedInstall.MatchesHash(file,pair.Value.Hash)) continue;
                File.Delete(file);
                for (string? dir=Path.GetDirectoryName(file); dir!=null && !Names.Equals(dir,root); dir=Path.GetDirectoryName(dir))
                    dirs.Add(dir);
            }
            foreach (string dir in dirs.OrderByDescending(x=>x.Length))
            {
                if (!ManagedInstall.SafeTree(dir)) continue;
                try { Directory.Delete(dir,false); }
                catch (IOException) { } // Never recursively delete even an owned directory.
            }
            if (current.HasVerifiedUninstaller) File.Delete(current.UninstallerPath);
            if (registry)
            {
                var latest=ManagedInstall.Detect();
                if (latest==null || !Names.Equals(latest.Root,root) || !Names.Equals(latest.ManifestSha256,current.ManifestSha256))
                    throw new IOException("安装登记已变化，未删除新的登记。");
                DeleteShortcutIfOwned(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"RIKA.lnk"),root);
                DeleteShortcutIfOwned(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"RIKA","RIKA.lnk"),root);
                Registry.CurrentUser.DeleteSubKey(ManagedInstall.RegistryPath,false);
            }
            if (ManagedInstall.MatchesHash(manifest,current.ManifestSha256!)) File.Delete(manifest);
            try { if (ManagedInstall.SafeTree(root)) Directory.Delete(root,false); }
            catch (IOException) { } // Music, profiles and unknown or modified files remain.
        }
        finally { gate.ReleaseMutex(); }
    }

    private static void DeleteShortcutIfOwned(string link,string root)
    {
        if (!ManagedInstall.SafeTree(link) || !File.Exists(link)) return;
        var shellType=Type.GetTypeFromProgID("WScript.Shell");
        if (shellType==null) return;
        dynamic? shell=Activator.CreateInstance(shellType);
        if (shell==null) return;
        try
        {
            dynamic shortcut=shell.CreateShortcut(link);
            try
            {
                if (Names.Equals((string)shortcut.TargetPath,Path.Combine(root,"RIKA.exe"))) File.Delete(link);
            }
            finally { Marshal.FinalReleaseComObject(shortcut); }
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }
}

