# RIKA installer-owned files only. Music, profiles and unknown files remain.
$ErrorActionPreference = 'Stop'
# An installer started from PowerShell 7 can inherit a non-system PSModulePath.
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1"
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1"
$root = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')
$prefix = $root + '\'
$manifest = Join-Path $root 'rika-program-files.json'
$exe = Join-Path $root 'RIKA.exe'
if (-not $root -or $root.Length -lt 4 -or $root -eq [IO.Path]::GetPathRoot($root)) { throw 'Invalid application folder' }
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $manifest).Hash -ne '__MANIFEST_HASH__') { throw 'RIKA file manifest has changed' }
$files = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
if ($files.Root -ne $root) { throw 'RIKA location has changed' }
if (Get-Process -Name RIKA -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) {
  Add-Type -AssemblyName System.Windows.Forms
  [void][Windows.Forms.MessageBox]::Show('请先退出 RIKA，再重新卸载。','RIKA')
  exit 1
}

$dirs = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$sha = [Security.Cryptography.SHA256]::Create()
foreach ($entry in $files.Entries) {
  $file = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $entry.Name))
  if (!$file.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or $file.StartsWith($prefix + 'RIKA Music\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Out of scope' }
  $dir = [IO.Path]::GetDirectoryName($file)
  $linked = $false
  while ($dir.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
    if ([IO.Directory]::Exists($dir) -and ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint)) { $linked = $true; break }
    [void]$dirs.Add($dir)
    $dir = [IO.Path]::GetDirectoryName($dir)
  }
  if ($linked -or ![IO.File]::Exists($file) -or ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint)) { continue }
  $stream = [IO.File]::OpenRead($file)
  try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
  finally { $stream.Dispose() }
  if ($hash -eq $entry.Hash) { [IO.File]::Delete($file) }
}
$sha.Dispose()
foreach ($dir in ($dirs | Sort-Object Length -Descending)) {
  # The non-recursive overload fails safely if any content remains.
  try { [IO.Directory]::Delete($dir, $false) } catch [IO.IOException] { }
}
if ($files.Registered) {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\RIKA'
  $current = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
  if ($current -and $current.InstallLocation -eq $root) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in @((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'RIKA.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'RIKA\RIKA.lnk'))) {
      if ([IO.File]::Exists($link) -and $shell.CreateShortcut($link).TargetPath -eq $exe) { [IO.File]::Delete($link) }
    }
    Remove-Item -LiteralPath $key
  }
}
[IO.File]::Delete($manifest)
[IO.File]::Delete($PSCommandPath)
try { [IO.Directory]::Delete($root, $false) } catch [IO.IOException] { }
