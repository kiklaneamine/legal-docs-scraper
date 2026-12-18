$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\hl\legal_docs_scraper'

Write-Host '=== 1/2 Téléchargement des documents (validation + dédup) ==='
node download.mjs
if ($LASTEXITCODE -ne 0) { throw "download.mjs a échoué (exit $LASTEXITCODE)" }

Write-Host '=== 2/2 Création du ZIP unique ==='
$zip = 'C:\Users\hl\legal_docs_scraper\legal_docs_all.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path 'C:\Users\hl\legal_docs_scraper\legal_docs\*' -DestinationPath $zip -CompressionLevel Optimal

$count = (Get-ChildItem 'C:\Users\hl\legal_docs_scraper\legal_docs' -Recurse -File | Measure-Object).Count
$size = [math]::Round((Get-Item $zip).Length / 1MB, 2)
Write-Host "TERMINE : $count fichiers dans $zip ($size Mo)"
