<#
  Shared helpers for backup.ps1 / restore.ps1 (checklist R7). Dot-sourced, not run directly.

  - Read-WWEnv     : Server/.env -> hashtable (WW_DB_HOST, WW_DB_PORT, WW_DB_NAME, ...).
                     Real environment variables win, the same precedence the server uses.
  - Find-PgTool    : locates pg_dump / pg_restore / psql. The PATH is often missing them on
                     Windows, and several PostgreSQL versions can be installed side by side
                     (15, 16 and 18 are, here). The tool's major version should match the
                     SERVER's: a newer pg_dump writes an archive an older pg_restore cannot
                     read, and an older pg_dump refuses a newer server.
  - Use-PgPassword : sets PGPASSWORD for this process only, so the password never appears on
                     a command line or in a process list.
#>

$WWRoot = Split-Path -Parent $PSScriptRoot

function Read-WWEnv {
  $envFile = Join-Path $WWRoot 'Server\.env'
  $values = @{
    WW_DB_HOST = 'localhost'; WW_DB_PORT = '5432'; WW_DB_NAME = 'WorldWatcher_DB'
    WW_DB_USER = 'postgres'; WW_DB_PASSWORD = ''
  }
  if (Test-Path $envFile) {
    foreach ($line in Get-Content -Path $envFile -Encoding UTF8) {
      $trimmed = $line.Trim()
      if (-not $trimmed -or $trimmed.StartsWith('#') -or -not $trimmed.Contains('=')) { continue }
      $key, $value = $trimmed.Split('=', 2)
      $value = $value.Trim()
      if ($value.Length -ge 2 -and (($value[0] -eq '"' -and $value[-1] -eq '"') -or ($value[0] -eq "'" -and $value[-1] -eq "'"))) {
        $value = $value.Substring(1, $value.Length - 2)
      }
      $values[$key.Trim()] = $value
    }
  }
  foreach ($key in @($values.Keys)) {
    $fromProcess = [Environment]::GetEnvironmentVariable($key)
    if ($fromProcess) { $values[$key] = $fromProcess }
  }
  return $values
}

function Get-PgToolCandidates([string]$Tool) {
  $found = New-Object System.Collections.Generic.List[string]
  $cmd = Get-Command "$Tool.exe" -ErrorAction SilentlyContinue
  if ($cmd) { $found.Add($cmd.Source) }
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, 'C:\Program Files\PostgreSQL')) {
    if (-not $base) { continue }
    $pgRoot = if ($base -like '*PostgreSQL') { $base } else { Join-Path $base 'PostgreSQL' }
    if (Test-Path $pgRoot) {
      Get-ChildItem -Path $pgRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $exe = Join-Path $_.FullName "bin\$Tool.exe"
        if (Test-Path $exe) { $found.Add($exe) }
      }
    }
  }
  return $found | Select-Object -Unique
}

function Get-PgToolMajor([string]$Exe) {
  # "pg_dump (PostgreSQL) 16.0" -> 16
  $text = & $Exe --version 2>$null
  if ($text -match '\)\s+(\d+)') { return [int]$Matches[1] }
  return 0
}

function Get-ServerMajor($Cfg) {
  $psql = Get-PgToolCandidates 'psql' | Sort-Object { Get-PgToolMajor $_ } -Descending | Select-Object -First 1
  if (-not $psql) { return 0 }
  $num = & $psql -h $Cfg.WW_DB_HOST -p $Cfg.WW_DB_PORT -U $Cfg.WW_DB_USER -d postgres -w -tAc 'SHOW server_version_num' 2>$null
  if ($LASTEXITCODE -eq 0 -and "$num".Trim() -match '^\d+$') { return [int]([int]"$num".Trim() / 10000) }
  return 0
}

function Find-PgTool([string]$Tool, $Cfg, [string]$PgBin) {
  if ($PgBin) {
    $exe = Join-Path $PgBin "$Tool.exe"
    if (-not (Test-Path $exe)) { throw "$Tool.exe not found in -PgBin '$PgBin'" }
    return $exe
  }
  $candidates = @(Get-PgToolCandidates $Tool | ForEach-Object { [pscustomobject]@{ Path = $_; Major = (Get-PgToolMajor $_) } })
  if (-not $candidates) {
    throw "$Tool.exe not found on PATH or under Program Files\PostgreSQL\*\bin. Pass -PgBin <dir>."
  }
  $serverMajor = Get-ServerMajor $Cfg
  $pick = $candidates | Where-Object { $_.Major -eq $serverMajor } | Select-Object -First 1
  if (-not $pick) {
    # No exact match: the oldest one that is still new enough for the server.
    $pick = $candidates | Where-Object { $_.Major -ge $serverMajor } | Sort-Object Major | Select-Object -First 1
  }
  if (-not $pick) { $pick = $candidates | Sort-Object Major -Descending | Select-Object -First 1 }
  return $pick.Path
}

function Use-PgPassword($Cfg) {
  $env:PGPASSWORD = $Cfg.WW_DB_PASSWORD
}
