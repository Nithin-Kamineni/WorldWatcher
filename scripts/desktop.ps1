<#
.SYNOPSIS
  Launches WorldWatcher Desktop (the Electron shell in desktop/), building what it needs first.

.DESCRIPTION
  The shell wraps Client/dist, serves it on http://localhost:5180 and supervises the backend
  itself (adopting one that is already running, e.g. from dev-backend.ps1). This script:
    1. installs desktop/node_modules if missing (its own, like e2e/ - never Client's);
    2. builds the client if Client/dist is missing, or older than Client/src (or with -Build);
    3. starts the shell detached, so the prompt comes back.

.EXAMPLE
  ./scripts/desktop.ps1            # build if stale, launch
  ./scripts/desktop.ps1 -Build     # always rebuild the client first
  ./scripts/desktop.ps1 -NoBuild   # launch whatever Client/dist holds
  ./scripts/desktop.ps1 -Pack      # build if stale, then pack desktop/dist/win-unpacked/WorldWatcher.exe
#>
[CmdletBinding()]
param(
  [switch]$Build,
  [switch]$NoBuild,
  [switch]$Pack
)

$ErrorActionPreference = 'Stop'
$Root       = Split-Path -Parent $PSScriptRoot
$ClientDir  = Join-Path $Root 'Client'
$DesktopDir = Join-Path $Root 'desktop'
$Dist       = Join-Path $ClientDir 'dist'
$Electron   = Join-Path $DesktopDir 'node_modules\electron\dist\electron.exe'

if (-not (Test-Path $Electron)) {
  Write-Host 'Installing desktop/node_modules (Electron)...'
  Push-Location $DesktopDir
  try { npm install } finally { Pop-Location }
}

function Test-DistStale {
  $index = Join-Path $Dist 'index.html'
  if (-not (Test-Path $index)) { return $true }
  $built = (Get-Item $index).LastWriteTimeUtc
  $newer = Get-ChildItem -Path (Join-Path $ClientDir 'src'), (Join-Path $ClientDir 'public'), (Join-Path $ClientDir 'index.html'), (Join-Path $ClientDir '.env') -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTimeUtc -gt $built } | Select-Object -First 1
  return [bool]$newer
}

if ($Build -or (-not $NoBuild -and (Test-DistStale))) {
  Write-Host 'Building the client (Client/dist)...'
  Push-Location $ClientDir
  try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed ($LASTEXITCODE)" }
  } finally { Pop-Location }
}

if ($Pack) {
  Push-Location $DesktopDir
  try {
    npm run desktop:pack
    if ($LASTEXITCODE -ne 0) { throw "desktop:pack failed ($LASTEXITCODE)" }
  } finally { Pop-Location }
  Write-Host ('Packed: {0}' -f (Join-Path $DesktopDir 'dist\win-unpacked\WorldWatcher.exe'))
  return
}

# The repo path has spaces, so the argument carries its own quotes.
Start-Process -FilePath $Electron -ArgumentList ('"{0}"' -f $DesktopDir) -WorkingDirectory $DesktopDir | Out-Null
Write-Host 'WorldWatcher Desktop is starting (http://localhost:5180). Log: %APPDATA%\WorldWatcher\logs\desktop.log'
