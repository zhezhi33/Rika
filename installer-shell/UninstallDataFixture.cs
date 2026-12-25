using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RikaSetup;

// No live profile, registration, source, or app is used. All paths are created here.
internal static class UninstallDataFixture
{
    private static readonly byte[] GoodTrack="synthetic audio, A"u8.ToArray();
    private static readonly byte[] ChangedTrack="synthetic audio, B"u8.ToArray();

    internal static int Run()
    {
        var directory=Directory.CreateTempSubdirectory("RIKA-data-check-");
        var root=directory.FullName;
        var written=new List<string>();
        string Put(string relative,byte[] bytes)
        {
            var file=Path.Combine(root,relative);
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            File.WriteAllBytes(file,bytes);
            written.Add(file);
            return file;
        }
        static void Assert(bool expected,string name)
        {
            if (!expected) throw new InvalidOperationException("cleanup fixture: "+name);
        }
        static string Prefix(string key)=>Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..16].ToLowerInvariant();
        static string Name(string key)=>Prefix(key)+" - fixture.mp3";
        static string Digest(byte[] bytes)=>Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        try
        {
            var profile=Path.Combine(root,"RIKA");
            var custom=Path.Combine(root,"Music elsewhere");
            var verified=Put(@"Music elsewhere\"+Name("nc-1"),GoodTrack);
            var existing=Put(@"Music elsewhere\"+Name("nc-2"),GoodTrack);
            var modified=Put(@"Music elsewhere\"+Name("nc-3"),ChangedTrack);
            var manual=Put(@"Music elsewhere\manual.mp3",GoodTrack);
            var linked=Path.Combine(custom,Name("qq-4"));
            var original=Put(@"Other app\my song.mp3",GoodTrack);
            Assert(CreateHardLinkW(linked,original,0),"created same-volume hard link");
            written.Add(linked);
            var locked=Put(@"Music elsewhere\"+Name("nc-5"),GoodTrack);
            object Receipt(string key,string? name=null,string? dir=null)=>
                new { key, directory=dir??custom, name=name??Name(key), bytes=GoodTrack.Length, sha256=Digest(GoodTrack) };
            var receipt=Put(@"RIKA\managed-downloads-v1.json",JsonSerializer.SerializeToUtf8Bytes(new
            {
                format=1, entries=new[] { Receipt("nc-1"), Receipt("nc-3"), Receipt("qq-4"), Receipt("nc-5"),
                    Receipt("nc-6",@"..\manual.mp3"), Receipt("nc-2",dir:custom+@"\..\Music elsewhere") }
            }));
            var auth=Put(@"RIKA\.session.json","session"u8.ToArray());
            var qq=Put(@"RIKA\.qq-session-secret","secret"u8.ToArray());
            var qqCred=Put(@"RIKA\qq-auth-session.enc","credential"u8.ToArray());
            var device=Put(@"RIKA\.auth-state\qq-device.json","device"u8.ToArray());
            var cookies=Put(@"RIKA\Network\Cookies","cookie"u8.ToArray());
            var steam=Put(@"RIKA\steam-presence.json","{\"refreshToken\":\"token\",\"accountName\":\"example\",\"enabled\":false,\"displayName\":\"RIKA\"}"u8.ToArray());
            var config=Put(@"RIKA\config\user.json","preferences"u8.ToArray());
            var history=Put(@"RIKA\IndexedDB\settings","history"u8.ToArray());
            var legacy=Put(@"Legacy RIKA\.session.json","not ours"u8.ToArray());
            string cacheHash=new('a',64), owner=new('b',32), other=new('c',32);
            var inner=@"\cache\rika-playback-v1\";
            var cache=Put("RIKA"+inner+cacheHash+".audio","cache"u8.ToArray());
            var meta=Put("RIKA"+inner+cacheHash+".json.part","staged metadata"u8.ToArray());
            var marker=Put("RIKA"+inner+".rika-playback-owner",Encoding.ASCII.GetBytes(owner+"\n"));
            var customCache=Put("External"+inner+cacheHash+".json","custom cache"u8.ToArray());
            Put("External"+inner+".rika-playback-owner",Encoding.ASCII.GetBytes(other+"\n"));
            var foreign=Put("Foreign"+inner+cacheHash+".audio","unowned"u8.ToArray());
            Put("Foreign"+inner+".rika-playback-owner",Encoding.ASCII.GetBytes(other+"\n"));
            var innerUnknown=Put("RIKA"+inner+"local file.txt","in dedicated store but not ours"u8.ToArray());
            var chromium=Put(@"RIKA\cache\Cache_Data\data_0","Chromium cache is not RIKA playback cache"u8.ToArray());
            var adjacent=Put(@"External\cache\"+cacheHash+".audio","outside dedicated store"u8.ToArray());
            var cacheConfig=Put(@"RIKA\playback-cache.json",JsonSerializer.SerializeToUtf8Bytes(new
            {
                version=1, limitGb=20, roots=new [] {
                    new { directory=Path.Combine(profile,"cache"), owner },
                    new { directory=Path.Combine(root,@"External\cache"), owner=other },
                    new { directory=Path.Combine(root,@"Foreign\cache"), owner },
                }
            }));
            var empty = new UninstallDataCleanup("").Apply(true);
            Assert(empty.ProtectedItems>0,"invalid profile fails closed");
            var standard=new UninstallDataCleanup(profile);
            Assert(standard.HasSharedCache,"default cache precondition");
            var kept=standard.Apply(false);
            Assert(kept.CacheFiles==3 && kept.AuthItems==0 && kept.Downloads==0,"default only removes verified playback cache");
            Assert(!File.Exists(cache) && !File.Exists(meta) && !File.Exists(customCache),"active and custom cache contents removed");
            Assert(new[]{auth,qq,qqCred,device,cookies,config,history,steam,verified,modified,existing,manual,linked,original,locked,receipt,cacheConfig,legacy,marker,innerUnknown,foreign,adjacent,chromium}.All(File.Exists),
                "default preserves auth, downloads, unknown cache entries and settings");
            var opted=new UninstallDataCleanup(profile);
            UninstallDataCleanup.Result removed;
            using (File.Open(locked,FileMode.Open,FileAccess.Read,FileShare.Read)) removed=opted.Apply(true);
            var migration=Path.Combine(profile,UninstallDataCleanup.MigrationMarker);
            written.Add(migration);
            Assert(removed.CacheFiles==0 && removed.Downloads==1 && removed.AuthItems==6 && removed.ProtectedItems>=5,
                "opt-in removes exactly verified login and single verified download; protects locked, linked and modified files");
            Assert(!new[]{auth,qq,qqCred,device,cookies,verified}.Any(File.Exists),"explicitly opted-in files are removed");
            Assert(new[]{config,history,legacy,existing,modified,locked,manual,original,linked,receipt,cacheConfig,innerUnknown,foreign,adjacent,chromium}.All(File.Exists),
                "legacy/other profiles, archive, modified, imported, lock, hard link, unknown cache and preferences are untouched");
            using var data=JsonDocument.Parse(File.ReadAllBytes(steam));
            Assert(data.RootElement.GetProperty("enabled").ValueKind==JsonValueKind.False &&
                data.RootElement.GetProperty("displayName").GetString()=="RIKA" &&
                !data.RootElement.TryGetProperty("refreshToken",out _) && !data.RootElement.TryGetProperty("accountName",out _),
                "Steam preferences retained but authentication removed");
            Assert(File.ReadAllText(migration)=="1\n","persistent opt-out of legacy reimport");
            Console.WriteLine("PASS installed-scope user-data decision: default and opt-in; current-user authentication and exact download bytes; protected manual, modified, older, locked, hard-link, escaped and unknown files; default/custom playback cache only");
            return 0;
        }
        catch(Exception e)
        {
            Console.Error.WriteLine(e.ToString());
            return 1;
        }
        finally
        {
            // Delete only fixture paths created by Put; never follow arbitrary directories.
            foreach (var file in written)
                try { File.Delete(file); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            var prefix=root+Path.DirectorySeparatorChar;
            var parents=new HashSet<string>(StringComparer.OrdinalIgnoreCase){root};
            foreach(var file in written)
                for(var path=Path.GetDirectoryName(file);path!=null && path.StartsWith(prefix,StringComparison.OrdinalIgnoreCase);path=Path.GetDirectoryName(path))
                    parents.Add(path);
            foreach(var path in parents.OrderByDescending(path=>path.Length))
                try { Directory.Delete(path,false); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }

    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateHardLinkW(string link,string original,nint reserved);
}

