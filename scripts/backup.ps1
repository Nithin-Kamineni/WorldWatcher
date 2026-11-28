<#
.SYNOPSIS
  One-command backup of WorldWatcher_DB before a session (checklist R7).

.DESCRIPTION
  pg_dump in custom format (-Fc: compressed, restorable selectively with pg_restore) into
  Database/backups/WorldWatcher_DB_yyyy-MM-dd_HHmm.dump. Connection details and the
  password come from Server/.env (environment variables override it), and pg_dump is found
  even when it is not on PATH, matched to the server's major version.

  Read-only against the database. Database/backups/ is git-ignored.

  Prints the exact restore command for the file it wrote.

.EXAMPLE
  ./scripts/backup.ps1                       # back up WorldWatcher_DB
  ./scripts/backup.ps1 -Keep 20              # ...and delete all but the newest 20 dumps
  ./scripts/backup.ps1 -Database Other_DB -OutDir D:\ww-backups
#>
[CmdletBinding()]
param(
  # Database to dump; defaults to WW_DB_NAME from Server/.env.
  [string]$Database,
  # Where the .dump goes; defaults to Database/backups.
  [string]$OutDir,
  # Directory holding pg_dump.exe, if auto-detection picks the wrong one.
  [string]$PgBin,
  # If set, keep only the newest N dumps of this database in OutDir.
  [int]$Keep = 0
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_pg-common.ps1')

$cfg = Read-WWEnv
if (-not $Database) { $Database = $cfg.WW_DB_NAME }
if (-not $OutDir) { $OutDir = Join-Path $WWRoot 'Database\backups' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$previousPassword = $env:PGPASSWORD
try {
  Use-PgPassword $cfg
  $pgDump = Find-PgTool 'pg_dump' $cfg $PgBin
  $stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
  $outFile = Join-Path $OutDir ("{0}_{1}.dump" -f $Database, $stamp)
  if (Test-Path $outFile) { $outFile = Join-Path $OutDir ("{0}_{1}.dump" -f $Database, (Get-Date -Format 'yyyy-MM-dd_HHmmss')) }

  Write-Host "pg_dump : $pgDump"
  Write-Host "database: $Database on $($cfg.WW_DB_HOST):$($cfg.WW_DB_PORT) as $($cfg.WW_DB_USER)"
  $started = Get-Date
  # Written to a temp name first, so a failed or interrupted dump never looks like a backup.
  $partial = "$outFile.partial"
  & $pgDump -h $cfg.WW_DB_HOST -p $cfg.WW_DB_PORT -U $cfg.WW_DB_USER -d $Database -w -Fc -f $partial
  if ($LASTEXITCODE -ne 0) {
    Remove-Item -Force -ErrorAction SilentlyContinue $partial
    throw "pg_dump failed with exit code $LASTEXITCODE"
  }
  Move-Item -Force $partial $outFile

  $sizeMb = [math]::Round((Get-Item $outFile).Length / 1MB, 1)
  $secs = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
  Write-Host ""
  Write-Host "Backup written: $outFile ($sizeMb MB, ${secs}s)" -ForegroundColor Green

  if ($Keep -gt 0) {
    $old = Get-ChildItem -Path $OutDir -Filter "$($Database)_*.dump" | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep
    foreach ($f in $old) { Remove-Item -Force $f.FullName; Write-Host "pruned: $($f.Name)" }
  }

  Write-Host ""
  Write-Host "To restore it (asks before overwriting; stop the backend first):"
  Write-Host "  ./scripts/restore.ps1 -File `"$outFile`""
  Write-Host "Or into a new database, leaving $Database untouched:"
  Write-Host "  ./scripts/restore.ps1 -File `"$outFile`" -Database $($Database)_restored"
}
finally {
  $env:PGPASSWORD = $previousPassword
}
