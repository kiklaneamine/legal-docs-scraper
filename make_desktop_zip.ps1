$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $root 'legal_docs'
$dir = Join-Path ([Environment]::GetFolderPath('Desktop')) 'dossier amine avocat'
$dst = Join-Path $dir 'dossier amine avocat.zip'
$tmp = "$dst.tmp"

New-Item -ItemType Directory -Force -Path $dir | Out-Null
if (Test-Path $tmp) { Remove-Item $tmp -Force }

$files = @(Get-ChildItem $src -Recurse -File | Where-Object { $_.Extension -ne '.part' })
$zip = [System.IO.Compression.ZipFile]::Open($tmp, [System.IO.Compression.ZipArchiveMode]::Create)
foreach ($f in $files) {
  try {
    $rel = $f.FullName.Substring($src.Length + 1)
    $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
    $dest = $entry.Open()
    $stream = [System.IO.File]::Open($f.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try { $stream.CopyTo($dest) } finally { $stream.Dispose(); $dest.Dispose() }
  } catch { Write-Warning "skip $($f.Name): $($_.Exception.Message)" }
}
$zip.Dispose()

if (Test-Path $dst) { Remove-Item $dst -Force }
Move-Item $tmp $dst
Write-Host "ZIP pret: $dst | $($files.Count) fichiers | $([math]::Round((Get-Item $dst).Length/1MB,2)) Mo"
