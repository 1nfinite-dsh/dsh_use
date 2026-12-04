# OCS toolkit installer (Windows PowerShell 5.1+)
# Installs files to %USERPROFILE%\.dsh\ocs-toolkit
# It does NOT modify the DSH profile or the registry.
$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

$dest = Join-Path $HOME '.dsh\ocs-toolkit'
$here = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { '' }
$localRepo = $here -and (Test-Path (Join-Path $here 'plugin'))

Write-Host ''
Write-Host 'OCS answer toolkit installer' -ForegroundColor Cyan
Write-Host "Target: $dest"
Write-Host ''

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host '[!] Node.js not found. Install Node 18+ first: https://nodejs.org/' -ForegroundColor Yellow
  Write-Host '    (DSH ships its own runtime, but the MCP server needs a node command.)'
}

function Copy-Tree([string]$src, [string]$dst) {
  if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  Copy-Item (Join-Path $src '*') $dst -Recurse -Force
}

New-Item -ItemType Directory -Force -Path $dest | Out-Null

if ($localRepo) {
  Copy-Tree (Join-Path $here 'plugin') (Join-Path $dest 'plugin')
  Copy-Tree (Join-Path $here 'mcp') (Join-Path $dest 'mcp')
  Copy-Tree (Join-Path $here 'scripts') (Join-Path $dest 'scripts')
  Copy-Item (Join-Path $here 'README.md') (Join-Path $dest 'README.md') -Force
  Write-Host '[OK] Copied from local repository.' -ForegroundColor Green
} else {
  $zip = Join-Path $env:TEMP ('ocs-toolkit-' + [guid]::NewGuid().ToString('N') + '.zip')
  $tmp = Join-Path $env:TEMP ('ocs-toolkit-' + [guid]::NewGuid().ToString('N'))
  Write-Host 'Downloading repository...'
  Invoke-WebRequest -Uri 'https://codeload.github.com/1nfinite-dsh/dsh_use/zip/refs/heads/main' -OutFile $zip -UseBasicParsing
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
  Copy-Tree (Join-Path $src.FullName 'plugin') (Join-Path $dest 'plugin')
  Copy-Tree (Join-Path $src.FullName 'mcp') (Join-Path $dest 'mcp')
  Copy-Tree (Join-Path $src.FullName 'scripts') (Join-Path $dest 'scripts')
  Copy-Item (Join-Path $src.FullName 'README.md') (Join-Path $dest 'README.md') -Force
  Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host '[OK] Downloaded.' -ForegroundColor Green
}

$pluginDir = Join-Path $dest 'plugin'
$serverJs = Join-Path $dest 'mcp\server.mjs'

Write-Host ''
Write-Host 'Next steps:' -ForegroundColor Cyan
Write-Host "1) DSH -> Settings -> Plugins -> Add plugin -> select: $pluginDir"
Write-Host '2) Enable "OCS answer server" and restart DSH if asked.'
Write-Host '3) Open http://127.0.0.1:8789/health and expect "ok": true.'
Write-Host '4) Paste scripts\ocs-bank.json into OCS -> General -> Global settings -> Question bank.'
Write-Host ''
Write-Host "MCP command: node `"$serverJs`""
Write-Host ''
