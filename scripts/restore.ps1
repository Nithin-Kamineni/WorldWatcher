<#
.SYNOPSIS
  Restores a backup made by scripts/backup.ps1 (checklist R7).

.DESCRIPTION
  pg_restore of a custom-format .dump. Connection details come from Server/.env.

  - Target database does not exist: it is created, then restored into. This is the safe way
    to inspect an old backup: restore it under another name and point nothing at it.
  - Target database exists: you are asked to type its name to confirm (or pass -Force), and
    then it is DROPPED and recreated from the dump, so nothing written after the backup
    survives. Stop the backend first (./scripts/dev-backend.ps1 -Stop); open connections are
    terminated.

  Without -File, the newest .dump in Database/backups is used.

.EXAMPLE
  ./scripts/restore.ps1 -File Database/backups/WorldWatcher_DB_2026-11-28_1405.dump
  ./scripts/restore.ps1 -Database WorldWatcher_DB_restored     # newest WorldWatcher_DB dump, new DB
  ./scripts/restore.ps1 -List
#>
[CmdletBinding()]
param(
  # The .dump to restore. Defaults to the newest one in Database/backups.
  [string]$File,
  # Database to restore INTO. Defaults to WW_DB_NAME from Server/.env.
  [string]$Database,
  # Skip the confirmation prompt when overwriting an existing database.
  [switch]$Force,
  # Just list the available backups.
  [switch]$List,
  # Directory holding pg_restore.exe / psql.exe, if auto-detection picks the wrong one.
  [string]$PgBin
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_pg-common.ps1')

$cfg = Read-WWEnv
if (-not $Database) { $Database = $cfg.WW_DB_NAME }
$backupDir = Join-Path $WWRoot 'Database\backups'

if ($List) {
  Get-ChildItem -Path $backupDir -Filter '*.dump' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Format-Table Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } }, LastWriteTime -AutoSize
  return
}

if (-not $File) {
  $newest = Get-ChildItem -Path $backupDir -Filter '*.dump' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $newest) { throw "No -File given and no .dump files in $backupDir" }
  $File = $newest.FullName
}
if (-not (Test-Path $File)) { throw "Backup file not found: $File" }
$File = (Resolve-Path $File).Path
if ($Database -notmatch '^[A-Za-z0-9_\-]+$') { throw "Refusing unusual database name '$Database'" }

$previousPassword = $env:PGPASSWORD
try {
  Use-PgPassword $cfg
  $pgRestore = Find-PgTool 'pg_restore' $cfg $PgBin
  $psql = Find-PgTool 'psql' $cfg $PgBin
  $conn = @('-h', $cfg.WW_DB_HOST, '-p', $cfg.WW_DB_PORT, '-U', $cfg.WW_DB_USER, '-w')

  # Is the archive readable at all? Checked before anything is dropped.
  & $pgRestore --list $File | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "$File is not a pg_restore-readable archive (exit $LASTEXITCODE)" }

  $probe = & $psql @conn -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$Database'"
  if ($LASTEXITCODE -ne 0) { throw "Could not connect to the server with psql (exit $LASTEXITCODE)" }
  $exists = "$probe".Trim() -eq '1'
  Write-Host "pg_restore: $pgRestore"
  Write-Host "file      : $File"
  Write-Host "target    : $Database on $($cfg.WW_DB_HOST):$($cfg.WW_DB_PORT) ($(if ($exists) { 'EXISTS - will be replaced' } else { 'new database' }))"

  if ($exists) {
    if (-not $Force) {
      Write-Host ""
      Write-Host "This DROPS $Database and replaces it with the backup. Anything written since is lost." -ForegroundColor Yellow
      $typed = Read-Host "Type the database name to confirm"
      if ($typed -ne $Database) { Write-Host 'Cancelled.'; return }
    }
    # SQL goes in on stdin: Windows PowerShell 5.1 strips the embedded double quotes from a
    # native command's arguments, which would lower-case a quoted mixed-case name.
    "DROP DATABASE `"$Database`" WITH (FORCE);" | & $psql @conn -d postgres -v ON_ERROR_STOP=1 -q -f -
    if ($LASTEXITCODE -ne 0) { throw "Could not drop $Database" }
  }
  "CREATE DATABASE `"$Database`";" | & $psql @conn -d postgres -v ON_ERROR_STOP=1 -q -f -
  if ($LASTEXITCODE -ne 0) { throw "Could not create $Database" }

  # --no-owner: the dump may name a role this server does not have.
  & $pgRestore @conn -d $Database --no-owner --exit-on-error $File
  if ($LASTEXITCODE -ne 0) { throw "pg_restore failed with exit code $LASTEXITCODE" }
  Write-Host ""
  Write-Host "Restored $File into $Database." -ForegroundColor Green
}
finally {
  $env:PGPASSWORD = $previousPassword
}
