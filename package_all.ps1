$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$docs = Join-Path $root 'legal_docs'

Write-Host '=== 1/2 Téléchargement des documents (validation + dédup) ==='
node download.mjs
if ($LASTEXITCODE -ne 0) { throw "download.mjs a échoué (exit $LASTEXITCODE)" }

Write-Host '=== 2/2 Création du ZIP unique ==='
$zip = Join-Path $root 'legal_docs_all.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $docs '*') -DestinationPath $zip -CompressionLevel Optimal

$count = (Get-ChildItem $docs -Recurse -File | Measure-Object).Count
$size = [math]::Round((Get-Item $zip).Length / 1MB, 2)
Write-Host "TERMINE : $count fichiers dans $zip ($size Mo)"
