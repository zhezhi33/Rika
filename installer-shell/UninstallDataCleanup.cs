using Microsoft.Win32.SafeHandles;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace RikaSetup;

internal sealed class UninstallDataCleanup
{
    internal const string MigrationMarker = "rika-auth-migration-disabled";
    private const string DownloadLedger = "managed-downloads-v1.json";
    private const string CacheConfig = "playback-cache.json";
    private const string CacheStore = "rika-playback-v1";
    private const string CacheMarker = ".rika-playback-owner";
    private const int MaxIndexBytes = 4 * 1024 * 1024;
    private const int MaxDownloadBytes = 128 * 1024 * 1024;
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private static readonly string[] AuthFiles = [
        ".session.json", ".qq-session-secret", "qq-auth-session.enc", @".auth-state\qq-device.json",
        "Cookies", "Cookies-journal", "Cookies-shm", "Cookies-wal",
        @"Network\Cookies", @"Network\Cookies-journal", @"Network\Cookies-shm", @"Network\Cookies-wal"
    ];
    private static readonly Regex CacheName = new(@"\A[a-f0-9]{64}\.(?:audio|json)(?:\.part)?\z", RegexOptions.CultureInvariant);
    private static readonly Regex Owner = new(@"\A[a-f0-9]{32}\z", RegexOptions.CultureInvariant);
    private static readonly Regex Key = new(@"\A(?:nc|qq)-[a-z\d_:-]{1,120}\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex ExactHex = new(@"\A[a-f0-9]{64}\z", RegexOptions.CultureInvariant);
    private static readonly Regex DownloadName = new(@"\A([a-f0-9]{16}) - [^\\/:*?""<>|\x00-\x1f]+\.(?:mp3|flac|m4a|aac|ogg|wav|opus)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private readonly string? _profile;
    private int _cacheFiles, _downloads, _authItems, _protectedItems;

    internal sealed record Result(int CacheFiles,int Downloads,int AuthItems,int ProtectedItems,bool IncludeUserData,bool SharedInUse=false);
    internal UninstallDataCleanup(string? profile) => _profile=CanonicalDirectory(profile);
    internal static UninstallDataCleanup ForCurrentUser()
    {
        var appData=CanonicalDirectory(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData));
        return new(appData==null ? null : Path.Combine(appData,"RIKA"));
    }
    internal bool HasSharedCache => _profile!=null && File.Exists(Path.Combine(_profile, CacheConfig));

    internal Result Apply(bool includeUserData)
    {
        if (_profile==null || !SafePath(_profile))
            return new(0,0,0,1,includeUserData);
        ErasePlaybackCache();
        if (includeUserData)
        {
            // The old profile is intentionally left intact. Prevent importing its login again.
            if (SetMigrationMarker())
            {
                foreach (var name in AuthFiles)
                    Count(DeleteChecked(Path.Combine(_profile,name)), ref _authItems);
                ClearSteamTokens();
            }
            else _protectedItems++;
            EraseVerifiedDownloads();
        }
        return new(_cacheFiles,_downloads,_authItems,_protectedItems,includeUserData);
    }

    private static bool SafePath(string path)
    {
        try { return ManagedInstall.SafeTree(path); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException) { return false; }
    }

    private static string? CanonicalDirectory(string? raw)
    {
        if (raw==null || raw.Length>32760 || !Regex.IsMatch(raw,@"\A[A-Za-z]:[\\/]") ||
            raw.IndexOf(':',2)>=0 || !Path.IsPathFullyQualified(raw)) return null;
        try
        {
            var normalized=Path.TrimEndingDirectorySeparator(Path.GetFullPath(raw));
            var lexical=Path.TrimEndingDirectorySeparator(raw.Replace('/','\\'));
            if (!Names.Equals(normalized,lexical) ||
                normalized[3..].Split('\\').Any(name=>name is "." or ".." || name.EndsWith('.') || name.EndsWith(' ')))
                return null;
            return normalized;
        }
        catch (Exception e) when (e is IOException or ArgumentException or NotSupportedException) { return null; }
    }

    private void ErasePlaybackCache()
    {
        using var cfg=ReadJson(Path.Combine(_profile!,CacheConfig));
        if (cfg==null) return;
        var doc=cfg.RootElement;
        if (!IsVersion(doc,"version") || !doc.TryGetProperty("roots",out var roots) ||
            roots.ValueKind!=JsonValueKind.Array || roots.GetArrayLength()>128)
        { _protectedItems++; return; }
        var seen=new HashSet<string>(Names);
        foreach (var row in roots.EnumerateArray())
        {
            var directory=CanonicalDirectory(StringProp(row,"directory"));
            var owner=StringProp(row,"owner");
            if (directory==null || !Names.Equals(Path.GetFileName(directory),"cache") ||
                owner==null || !Owner.IsMatch(owner))
            { _protectedItems++; continue; }
            if (!seen.Add(directory)) continue;
            var store=Path.Combine(directory,CacheStore);
            if (!SafePath(store)) { _protectedItems++; continue; }
            if (!Directory.Exists(store)) continue;
            var marker=Path.Combine(store,CacheMarker);
            if (!HasToken(marker,owner)) { _protectedItems++; continue; }
            try
            {
                // Do not recursively clear this directory, even with a verified marker.
                foreach (var item in Directory.EnumerateFileSystemEntries(store))
                {
                    if (!CacheName.IsMatch(Path.GetFileName(item))) continue;
                    if (!HasToken(marker,owner)) { _protectedItems++; break; }
                    Count(DeleteChecked(item), ref _cacheFiles);
                }
                // Retain the tiny ownership marker so the cache root remains valid for
                // a reinstall. Unknown files and the parent (including Chromium) stay.
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { _protectedItems++; }
        }
    }

    private void EraseVerifiedDownloads()
    {
        var ledger=Path.Combine(_profile!,DownloadLedger);
        using var index=ReadJson(ledger);
        if (index==null) return; // Old renderer-only records do not prove ownership.
        var root=index.RootElement;
        if (!IsVersion(root,"format") || !root.TryGetProperty("entries",out var entries) ||
            entries.ValueKind!=JsonValueKind.Array || entries.GetArrayLength()>20000)
        { _protectedItems++; return; }
        var seen=new HashSet<string>(Names);
        bool keepLedger=false;
        foreach (var row in entries.EnumerateArray())
        {
            var name=StringProp(row,"name"); var key=StringProp(row,"key");
            var sha=StringProp(row,"sha256"); var directory=CanonicalDirectory(StringProp(row,"directory"));
            if (name==null || name.Length>130 || key==null || !Key.IsMatch(key) ||
                sha==null || !ExactHex.IsMatch(sha) || directory==null || !row.TryGetProperty("bytes",out var n) ||
                n.ValueKind!=JsonValueKind.Number || !n.TryGetInt64(out var bytes) || bytes<1 || bytes>MaxDownloadBytes)
            { _protectedItems++; keepLedger=true; continue; }
            var match=DownloadName.Match(name);
            var prefix=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..16];
            if (!match.Success || !Names.Equals(prefix,match.Groups[1].Value))
            { _protectedItems++; keepLedger=true; continue; }
            var track=Path.Combine(directory,name);
            if (!Names.Equals(Path.GetDirectoryName(track),directory))
            { _protectedItems++; keepLedger=true; continue; }
            if (!seen.Add(track)) continue;
            var result=DeleteChecked(track,bytes,sha);
            Count(result, ref _downloads);
            if (result==FileResult.Protected) keepLedger=true;
        }
        if (!keepLedger && DeleteChecked(ledger)==FileResult.Protected) _protectedItems++;
    }

    private bool SetMigrationMarker()
    {
        var marker=Path.Combine(_profile!,MigrationMarker);
        try
        {
            if (!SafePath(_profile!)) return false;
            Directory.CreateDirectory(_profile!);
            if (!SafePath(marker)) return false;
            using var handle=OpenNative(marker,GenericWrite,CreateNew);
            if (handle.IsInvalid)
                return Marshal.GetLastWin32Error() is 80 or 183 && HasToken(marker,"1");
            if (!ExpectedObject(handle,marker)) return false;
            using var file=new FileStream(handle,FileAccess.Write);
            file.Write("1\n"u8);
            file.Flush(true);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException) { return false; }
    }

    private void ClearSteamTokens()
    {
        var path=Path.Combine(_profile!,"steam-presence.json");
        var status=OpenChecked(path,GenericRead|GenericWrite,out var handle);
        if (status!=FileResult.Open)
        { if (status==FileResult.Protected) _protectedItems++; return; }
        using (handle)
        {
            try
            {
                using var stream=new FileStream(handle!,FileAccess.ReadWrite);
                if (stream.Length>MaxIndexBytes || JsonNode.Parse(stream,new JsonNodeOptions(),new JsonDocumentOptions{MaxDepth=20}) is not JsonObject json)
                { _protectedItems++; return; }
                if (!json.ContainsKey("refreshToken") && !json.ContainsKey("accountName")) return;
                json.Remove("refreshToken");json.Remove("accountName");
                var data=JsonSerializer.SerializeToUtf8Bytes(json);
                stream.Position=0;stream.Write(data);stream.SetLength(data.Length);stream.Flush(true);
                _authItems++;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
            { _protectedItems++; }
        }
    }

    private JsonDocument? ReadJson(string path)
    {
        var status=OpenChecked(path,GenericRead,out var handle);
        if (status!=FileResult.Open)
        { if (status==FileResult.Protected) _protectedItems++; return null; }
        using (handle)
        {
            try
            {
                using var str=new FileStream(handle!,FileAccess.Read);
                if (str.Length is >0 and <=MaxIndexBytes)
                    return JsonDocument.Parse(str,new JsonDocumentOptions{MaxDepth=8});
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { }
        }
        _protectedItems++; return null;
    }

    private static string? StringProp(JsonElement row,string key) =>
        row.ValueKind==JsonValueKind.Object && row.TryGetProperty(key,out var val) &&
        val.ValueKind==JsonValueKind.String ? val.GetString() : null;

    private static bool IsVersion(JsonElement row,string key) =>
        row.ValueKind==JsonValueKind.Object && row.TryGetProperty(key,out var val) &&
        val.ValueKind==JsonValueKind.Number && val.TryGetInt32(out var v) && v==1;

    private static bool HasToken(string marker,string expected)
    {
        if (OpenChecked(marker,GenericRead,out var handle)!=FileResult.Open) return false;
        using (handle)
        {
            try
            {
                using var stream=new FileStream(handle!,FileAccess.Read);
                if (stream.Length<expected.Length || stream.Length>expected.Length+2) return false;
                using var reader=new StreamReader(stream,new UTF8Encoding(false,true),false);
                var text=reader.ReadToEnd();
                return text==expected || text==expected+"\n" || text==expected+"\r\n";
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or DecoderFallbackException) { return false; }
        }
    }

    private void Count(FileResult result, ref int n)
    {
        if (result==FileResult.Removed) n++;
        else if (result==FileResult.Protected) _protectedItems++;
    }

    private enum FileResult { Missing, Protected, Open, Removed }

    private const uint GenericRead=0x80000000, GenericWrite=0x40000000;
    private const uint Delete=0x00010000, ReadAttributes=0x80, ShareRead=1, OpenExisting=3, CreateNew=1;
    private const uint OpenReparsePoint=0x00200000, AttributeDir=0x10, AttributeReparse=0x400;

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfoByHandle
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;
        public uint Volume,LengthHigh,LengthLow,Links,IndexHigh,IndexLow;
    }

    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    private static extern SafeFileHandle CreateFileW(string name,uint access,uint share,nint security,uint disposition,uint flags,nint template);

    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file,StringBuilder name,uint size,uint flags);

    [DllImport("kernel32.dll",SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file,out FileInfoByHandle info);

    [DllImport("kernel32.dll",SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle file,int fileClass,ref int data,uint size);

    private static SafeFileHandle OpenNative(string path,uint access,uint creation) =>
        CreateFileW(@"\\?\"+path,access|ReadAttributes,ShareRead,0,creation,OpenReparsePoint,0);

    private static bool ExpectedObject(SafeFileHandle handle,string path)
    {
        var resolved=new StringBuilder(path.Length+12);
        var length=GetFinalPathNameByHandleW(handle,resolved,(uint)resolved.Capacity,0);
        return length>0 && length<resolved.Capacity && Names.Equals(resolved.ToString(),@"\\?\"+path) &&
            GetFileInformationByHandle(handle,out var info) && (info.Attributes&(AttributeDir|AttributeReparse))==0 && info.Links==1;
    }

    private static FileResult OpenChecked(string path,uint access,out SafeFileHandle? handle)
    {
        handle=null;
        if (CanonicalDirectory(Path.GetDirectoryName(path))==null || !SafePath(path)) return FileResult.Protected;
        var file=OpenNative(path,access,OpenExisting);
        if (file.IsInvalid)
        {
            var error=Marshal.GetLastWin32Error(); file.Dispose();
            return error is 2 or 3 ? FileResult.Missing : FileResult.Protected;
        }
        if (!ExpectedObject(file,path)) { file.Dispose(); return FileResult.Protected; }
        handle=file;
        return FileResult.Open;
    }

    private static FileResult DeleteChecked(string path,long? sameBytes=null,string? sameSha=null)
    {
        // Read/hash and delete the same opened, no-follow file. A path change after
        // validation cannot redirect deletion to a different file or junction target.
        var status=OpenChecked(path,Delete|(sameSha!=null?GenericRead:0),out var handle);
        if (status!=FileResult.Open) return status;
        using (handle)
        {
            try
            {
                int mark=1;
                if (sameSha!=null)
                {
                    using var stream=new FileStream(handle!,FileAccess.Read);
                    if (stream.Length!=sameBytes || !Names.Equals(Convert.ToHexString(SHA256.HashData(stream)),sameSha))
                        return FileResult.Protected;
                    return SetFileInformationByHandle(handle!,4,ref mark,4) ? FileResult.Removed : FileResult.Protected;
                }
                return SetFileInformationByHandle(handle!,4,ref mark,4) ? FileResult.Removed : FileResult.Protected;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return FileResult.Protected; }
        }
    }
}
