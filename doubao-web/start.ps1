# Start the dedicated Edge profile with Doubao web and the 8792 bridge.
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $here 'start.log'
function Write-Log($m) { try { Add-Content -Path $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding UTF8 } catch {} }
function Test-Cdp {
  try { $r = Invoke-RestMethod 'http://127.0.0.1:9333/json/version' -TimeoutSec 3; return [bool]$r.Browser } catch { return $false }
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Log 'node not found'; exit 1 }

Write-Log '--- start ---'
if (-not (Test-Cdp)) {
  $candidates = @(
    'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
  )
  $edge = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $edge) { Write-Log 'Edge not found'; exit 1 }
  $profile = Join-Path $here 'profile'
  Start-Process -FilePath $edge -ArgumentList '--remote-debugging-port=9333', ("--user-data-dir=$profile"), '--no-first-run', '--no-default-browser-check', '--start-minimized', 'https://www.doubao.com/chat/' -WindowStyle Minimized
  for ($i = 0; $i -lt 25; $i++) { if (Test-Cdp) { break }; Start-Sleep -Seconds 1 }
}
Write-Log ('cdp9333=' + (Test-Cdp))
if (-not (Test-Cdp)) { exit 1 }

Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $here 'doubao-web-bridge.mjs') + '"') -WorkingDirectory $here -WindowStyle Hidden
Start-Sleep -Seconds 2
try { $h = Invoke-RestMethod 'http://127.0.0.1:8792/' -TimeoutSec 8; Write-Log ('bridge8792=' + $h.ok) } catch { Write-Log ('bridge8792=False ' + $_.Exception.Message) }
Write-Log '--- done ---'
