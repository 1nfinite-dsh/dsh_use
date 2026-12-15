# Start Doubao with CDP and the Doubao bridge.
# Usage: powershell -ExecutionPolicy Bypass -File start.ps1
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $here 'start.log'
function Write-Log($m) { try { Add-Content -Path $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding UTF8 } catch {} }

function Test-Cdp {
  try {
    $r = Invoke-RestMethod 'http://127.0.0.1:9222/json/version' -TimeoutSec 3
    return [bool]$r.Browser
  } catch { return $false }
}

function Find-Doubao {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'Doubao\Doubao.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Doubao\Doubao.exe'),
    (Join-Path $env:LOCALAPPDATA 'Doubao\Doubao.exe'),
    'D:\Doubao\Doubao.exe'
  )
  foreach ($p in $candidates) { if ($p -and (Test-Path $p)) { return $p } }
  $lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\豆包.lnk'
  if (Test-Path $lnk) {
    try {
      $ws = New-Object -ComObject WScript.Shell
      $t = $ws.CreateShortcut($lnk).TargetPath
      if ($t -and (Test-Path $t)) { return $t }
    } catch {}
  }
  return $null
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  Write-Log 'node not found; install Node.js 18+'
  exit 1
}

Write-Log '--- start ---'

if (-not (Test-Cdp)) {
  $exe = Find-Doubao
  if (-not $exe) { Write-Log 'Doubao.exe not found'; exit 1 }
  $running = Get-Process Doubao -ErrorAction SilentlyContinue
  if ($running) {
    Write-Log 'Doubao already running without CDP; close it manually and rerun'
    exit 1
  }
  Start-Process -FilePath $exe -ArgumentList '--remote-debugging-port=9222' -WorkingDirectory (Split-Path -Parent $exe)
  for ($i = 0; $i -lt 25; $i++) { if (Test-Cdp) { break }; Start-Sleep -Seconds 1 }
  Write-Log 'doubao started with CDP'
}

$cdp = Test-Cdp
Write-Log ('cdp9222=' + $cdp)
if (-not $cdp) { Write-Log 'CDP not available'; exit 1 }

Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $here 'doubao-bridge.mjs') + '"') -WorkingDirectory $here -WindowStyle Hidden
Start-Sleep -Seconds 2
try {
  $h = Invoke-RestMethod 'http://127.0.0.1:8790/' -TimeoutSec 8
  Write-Log ('bridge8790=' + $h.ok)
} catch {
  Write-Log ('bridge8790=False ' + $_.Exception.Message)
}
Write-Log '--- done ---'
