<#
.SYNOPSIS
  Runs a plan's sessions one after another, unattended: Plan/11-ui-redesign.md by default.

.DESCRIPTION
  Reads the "Sessions" table at the top of the plan, finds the first session whose Status is not
  done, and starts a fresh Claude Code session for it (`claude -p "Run <plan> Session N." ...`,
  permission checks skipped: the user's call, 2026-11-30). When that session sets its row to
  done ("<check> YYYY-MM-DD"), it starts the next one. Every session commits and pushes to main
  itself; the runner only checks that it did, and pushes if a commit was left behind.

  It stops (and says why, in the console and logs/plan-runner/) when:
    - a session marks its row "needs you: ..." (something only you can do);
    - a session fails twice (-MaxAttempts);
    - the Claude usage limit is still hit after -MaxLimitWaitHours of waiting (it waits and
      retries on its own before that);
    - you create logs/plan-runner/STOP (it finishes the running session first), or press Ctrl+C.

  Session 10 ("only if needed") runs only when an earlier row lists leftovers.
  The PC is kept awake while it runs (no sleep; the screen may still turn off).

.EXAMPLE
  ./scripts/run-plan.ps1              # run every unfinished session, from the first one
  ./scripts/run-plan.ps1 -DryRun      # show what would run, run nothing
  ./scripts/run-plan.ps1 -From 3      # start at session 3 (earlier unfinished rows are ignored)
  ./scripts/run-plan.ps1 -Unblock 4   # after fixing a "needs you": reset row 4 to not-started, commit, run on
  ./scripts/run-plan.ps1 -Skip 9      # mark row 9 skipped, commit, run on
  ./scripts/run-plan.ps1 -Talk 4      # open session 4's chat HERE so you can answer it; when you
                                      # /exit, it carries on with the remaining sessions by itself
#>
[CmdletBinding()]
param(
  [string]$Plan = 'Plan/11-ui-redesign.md',
  [int]$From = 1,
  [int]$To = 9,
  [int]$MaxAttempts = 3,
  [int]$IdleMinutes = 60,
  [int]$OrphanWaitMinutes = 5,
  [int]$LimitWaitMinutes = 30,
  [int]$MaxLimitWaitHours = 12,
  [int]$Unblock = 0,
  [int]$Skip = 0,
  [int]$Talk = 0,
  [string]$Model = 'claude-opus-5-5',
  [string]$Effort = 'medium',
  [switch]$NoBackup,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
. (Join-Path $PSScriptRoot '_pg-common.ps1')

# Status markers (built from code points so this file can stay plain ASCII for Windows PowerShell 5.1).
$DONE = [char]::ConvertFromUtf32(0x2705)   # check mark
$WIP = [char]::ConvertFromUtf32(0x1F7E1)   # yellow circle
$SkipMark = [char]::ConvertFromUtf32(0x23ED)   # skip
$TODO = [char]::ConvertFromUtf32(0x2B1C)   # white square (not started)

$LogDir = Join-Path $Root 'logs\plan-runner'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$RunLog = Join-Path $LogDir ('run-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
$StopFile = Join-Path $LogDir 'STOP'

function Say([string]$msg, [string]$color = 'Gray') {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line -ForegroundColor $color
  Add-Content -Path $RunLog -Value $line -Encoding UTF8
}

Add-Type -Namespace WWRunner -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
Add-Type -Namespace WWRunner -Name Con -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern System.IntPtr GetStdHandle(int h);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(System.IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(System.IntPtr h, uint m);
'@
function Disable-QuickEdit {
  # A click in a console window with QuickEdit on freezes its output (and so the session writing to
  # it) until a key is pressed. Turn it off for this window only.
  try {
    $h = [WWRunner.Con]::GetStdHandle(-10); $m = 0
    if ([WWRunner.Con]::GetConsoleMode($h, [ref]$m)) { $null = [WWRunner.Con]::SetConsoleMode($h, (($m -band (-bnot 0x40)) -bor 0x80)) }
  } catch { }
}
function Set-KeepAwake([bool]$on) {
  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED while running; ES_CONTINUOUS alone clears it.
  $flags = if ($on) { [uint32]2147483649 } else { [uint32]2147483648 }
  [WWRunner.Power]::SetThreadExecutionState($flags) | Out-Null
}

function Get-Sessions {
  $rows = @()
  foreach ($line in Get-Content -Path (Join-Path $Root $Plan) -Encoding UTF8) {
    if ($line -match '^\|\s*\*\*(\d+)\*\*\s*\|') {
      $cells = $line.Split('|')
      $status = $cells[2].Trim()
      $rows += [pscustomobject]@{
        N         = [int]$Matches[1]
        Status    = $status
        Done      = ($status.StartsWith($DONE) -or $status.StartsWith($SkipMark))
        NeedsYou  = ($status -match 'needs you')
        Leftovers = ($status -match 'leftovers:')
      }
    }
  }
  if (-not $rows) { throw "No Sessions table rows (| **N** | ...) found in $Plan." }
  return $rows
}

function Set-RowStatus([int]$n, [string]$status, [string]$why) {
  $path = Join-Path $Root $Plan
  $text = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
  $rx = [regex]('(?m)^(\|\s*\*\*' + $n + '\*\*\s*\|)[^|]*(\|)')
  if (-not $rx.IsMatch($text)) { throw "Session $n has no row in $Plan." }
  $new = $rx.Replace($text, [System.Text.RegularExpressions.MatchEvaluator] { param($m) $m.Groups[1].Value + ' ' + $status + ' ' + $m.Groups[2].Value }, 1)
  [IO.File]::WriteAllText($path, $new, (New-Object System.Text.UTF8Encoding($false)))
  $null = Invoke-Git @('add', '--', $Plan)
  $c = Invoke-Git @('commit', '-m', "Plan runner: $why", '--', $Plan)
  if ($c.Code -ne 0) { throw "git commit failed: $($c.Out)" }
  $null = Invoke-Git @('push', 'origin', 'main')
  Say "Row $n set to '$status' and committed ($why)." 'Green'
}

function Find-SessionId([int]$n) {
  $logs = Get-ChildItem -Path $LogDir -Filter ('session{0:00}-*.jsonl' -f $n) -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
  foreach ($f in $logs) {
    $m = Select-String -Path $f.FullName -Pattern '"session_id":"([0-9a-fA-F-]{36})"' | Select-Object -First 1
    if ($m) { return $m.Matches[0].Groups[1].Value }
  }
  return $null
}

function Get-Session([int]$n) { Get-Sessions | Where-Object { $_.N -eq $n } | Select-Object -First 1 }

function Test-Port([string]$h, [int]$p) {
  $client = New-Object System.Net.Sockets.TcpClient
  try { $task = $client.ConnectAsync($h, $p); return ($task.Wait(3000) -and $client.Connected) } catch { return $false } finally { $client.Dispose() }
}

function Invoke-Git([string[]]$gitArgs) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $out = & git @gitArgs 2>&1; return [pscustomobject]@{ Code = $LASTEXITCODE; Out = ($out | Out-String).Trim() } }
  finally { $ErrorActionPreference = $old }
}

function New-Prompt([int]$n, [int]$attempt) {
  $lines = @(
    "Run $Plan Session $n.",
    '',
    'You are running UNATTENDED, started by scripts/run-plan.ps1. Nobody is watching and nobody can answer questions.',
    '- Never ask the user anything and never wait for input. Where the plan leaves a choice open, pick the sensible default, carry on, and note the choice in this session''s row.',
    '- Follow the plan''s What every session does list, including all the gates, committing and pushing to main.',
    '- When finished, set this session''s Status cell in the Sessions table to the green check mark emoji (U+2705) followed by the date, e.g. the check then 2026-12-01 (append (leftovers: ...) if anything is left), then commit and push. The runner starts the next session only when it sees that check mark.',
    '- If you are truly blocked by something only the user can do, set the Status cell to the yellow circle emoji (U+1F7E1) followed by needs you: <one-line reason>, commit and push what is safe, and stop.',
    '- Keep the user''s data safe: e2e flows use the scratch fixture only; never write to the DM''s real campaigns.',
    '- IMPORTANT: this is print mode (claude -p). The moment you end your turn the whole session ends and every background agent or task is killed, unfinished. So run helper agents in the FOREGROUND (never run_in_background); several Agent calls in one message still run in parallel. Run long commands in the foreground too. Do not end your turn until this session''s row is set (done or needs you) and pushed.',
    '- Never use ScheduleWakeup or wait for a timer. Wait for background agents and tasks only while they are actually running. If one is stopped, killed or fails, do its work yourself or start a new agent for it straight away. A watchdog ends the session if it waits on nothing.'
  )
  $lines += '- This session may have been started before (an earlier attempt, or a stop for needs you that the user has since fixed). First check git log, git status and this session''s row; if earlier work exists, continue from it instead of starting over.'
  return ($lines -join "`n")
}

function Get-ClaudeExe {
  $cmd = Get-Command claude -ErrorAction Stop | Select-Object -First 1
  $exe = Join-Path (Split-Path $cmd.Source) 'node_modules\@anthropic-ai\claude-code\bin\claude.exe'
  if (Test-Path $exe) { return $exe }
  $app = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($app) { return $app.Source }
  return $cmd.Source
}

function Invoke-Session([int]$n, [int]$attempt) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $log = Join-Path $LogDir ('session{0:00}-attempt{1}-{2}.jsonl' -f $n, $attempt, $stamp)
  $errLog = [IO.Path]::ChangeExtension($log, '.stderr.txt')
  $promptFile = [IO.Path]::ChangeExtension($log, '.prompt.txt')
  [IO.File]::WriteAllText($promptFile, (New-Prompt $n $attempt), (New-Object System.Text.UTF8Encoding($false)))
  Say "Session $n, attempt ${attempt}: started. Live log: $log" 'Cyan'
  # The prompt goes in on stdin (claude -p reads it from there), so this console never feeds the
  # session: a key pressed in this window cannot interrupt it.
  $argList = @('-p', '--model', $Model, '--effort', $Effort, '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose')
  $proc = Start-Process -FilePath (Get-ClaudeExe) -ArgumentList $argList -WorkingDirectory $Root -NoNewWindow -PassThru `
    -RedirectStandardInput $promptFile -RedirectStandardOutput $log -RedirectStandardError $errLog
  $null = $proc.Handle   # keeps the handle, without which ExitCode comes back empty
  $started = Get-Date; $lastGrowth = $started
  $sid = ''; $lastResult = ''; $resultAt = $null; $stuck = ''
  $live = @{}            # background agents / tasks that are still running
  $lastMainTool = ''; $lastMainToolAt = $started
  $pos = 0L; $partial = ''
  while ($true) {
    $exited = $proc.WaitForExit(15000)
    try {
      $fs = New-Object IO.FileStream($log, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
      try {
        if ($fs.Length -gt $pos) {
          $fs.Seek($pos, [IO.SeekOrigin]::Begin) | Out-Null
          $buf = New-Object byte[] ($fs.Length - $pos)
          $read = $fs.Read($buf, 0, $buf.Length); $pos += $read
          $chunk = $partial + [Text.Encoding]::UTF8.GetString($buf, 0, $read)
          $lines = $chunk -split "`n"; $partial = $lines[-1]
          if ($read -gt 0) { $lastGrowth = Get-Date }
          foreach ($line in $lines[0..($lines.Count - 2)]) {
            if (-not $sid -and $line -match '"session_id":"([0-9a-fA-F-]{36})"') { $sid = $Matches[1] }
            if ($line -like '*"type":"result"*') { $lastResult = $line; $resultAt = Get-Date }
            if ($line -match '"subtype":"task_(started|updated|notification)"' -and $line -match '"task_id":"([^"]+)"') {
              $tid = $Matches[1]
              if ($line -match '"subtype":"task_started"') { $live[$tid] = $true }
              elseif ($line -match '"status":"(completed|killed|stopped|failed|error|cancelled)"') { $live.Remove($tid) }
            }
            if ($line -like '*"type":"assistant"*' -and $line -like '*"parent_tool_use_id":null*' -and $line -match '"type":"tool_use","id":"[^"]+","name":"([^"]+)"') {
              $lastMainTool = $Matches[1]; $lastMainToolAt = Get-Date
            }
          }
        }
      } finally { $fs.Dispose() }
    } catch { }
    if ($exited) { break }
    $now = Get-Date
    # Watchdog: a session waiting on nothing never finishes, so end it and retry from its saved work.
    if ($lastMainTool -eq 'ScheduleWakeup' -and $live.Count -eq 0 -and ($now - $lastMainToolAt).TotalMinutes -ge $OrphanWaitMinutes) {
      $stuck = "it was waiting on a timer with no agent or task running"
    } elseif (($now - $lastGrowth).TotalMinutes -ge $IdleMinutes) {
      $stuck = "no output for $IdleMinutes min"
    } elseif ($resultAt -and $live.Count -eq 0 -and ($now - $resultAt).TotalMinutes -ge 10 -and ($now - $lastGrowth).TotalMinutes -ge 10) {
      $stuck = "it finished but did not exit"
    }
    if ($stuck) {
      Say "Session $n, attempt ${attempt}: STUCK ($stuck). Ending it; the next attempt continues from its work." 'Red'
      & taskkill /PID $proc.Id /T /F 2>&1 | Out-Null
      $null = $proc.WaitForExit(30000)
      break
    }
  }
  $code = if ($stuck) { -2 } else { $proc.ExitCode }
  $mins = [int]((Get-Date) - $started).TotalMinutes
  Say ("Session {0}, attempt {1}: claude exited with code {2} after {3} min." -f $n, $attempt, $code, $mins)
  $tail = ''
  try { $tail = ((Get-Content -Path $log -Tail 40 -Encoding UTF8) + (Get-Content -Path $errLog -Tail 20 -Encoding UTF8)) -join "`n" } catch { }
  if ($sid) { Say "Session $n Claude session id: $sid" }
  return [pscustomobject]@{ Code = $code; Result = $lastResult; Tail = $tail; Log = $log; SessionId = $sid; Stuck = $stuck }
}

function Save-Wip([int]$n, [string]$why) {
  if ((Invoke-Git @('status', '--porcelain')).Out) {
    $null = Invoke-Git @('add', '-A')
    $null = Invoke-Git @('commit', '-m', "WIP: Plan/11 session $n ($why; the next attempt continues from here)")
    $null = Invoke-Git @('push', 'origin', 'main')
    Say "Saved session $n's unfinished work as a WIP commit." 'Yellow'
  }
}

function Get-LimitWait($run) {
  # Returns minutes to wait when the run ended on a usage / rate limit, else 0.
  $text = "$($run.Result)`n$($run.Tail)"
  if ($text -notmatch '(?i)usage limit|rate limit|limit reached|limit will reset|too many requests|overloaded|\b429\b') { return 0 }
  if ($text -match 'limit reached\|(\d{10})') {
    $resetAt = [DateTimeOffset]::FromUnixTimeSeconds([long]$Matches[1]).LocalDateTime
    $wait = [math]::Ceiling(($resetAt - (Get-Date)).TotalMinutes) + 2
    if ($wait -gt 0) { return [int]$wait }
  }
  return $LimitWaitMinutes
}

function Confirm-Pushed {
  $status = Invoke-Git @('status', '-sb')
  if ($status.Out -match 'ahead \d+') {
    Say 'Session left unpushed commits; pushing them.' 'Yellow'
    $push = Invoke-Git @('push', 'origin', 'main')
    if ($push.Code -ne 0) { Say "git push failed: $($push.Out)" 'Red' }
  }
  $dirty = Invoke-Git @('status', '--porcelain')
  if ($dirty.Out) { Say "Note: uncommitted changes remain after the session:`n$($dirty.Out)" 'Yellow' }
}

# ---------------------------------------------------------------- preflight
Say "Plan runner: $Plan, sessions $From-$To (session 10 only if leftovers). Run log: $RunLog" 'Cyan'
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { throw 'claude (Claude Code) is not on PATH. Install it and sign in (run claude once), then retry.' }
# Newer models need a newer Claude Code (Opus 5.5 needs 2.1.280+). Update before any session runs,
# while no claude process is using the install.
function Test-ModelTooOld {
  # claude writes warnings to stderr; with 'Stop' that would abort the script, so relax it here.
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $out = (& claude -p 'Reply with the single word ok.' --model $Model --effort $Effort --output-format json 2>&1 | Out-String) }
  finally { $ErrorActionPreference = $old }
  return ($out -match 'does not support this model|version [0-9.]+ or newer is required')
}
if (-not $DryRun) {
  if (Test-ModelTooOld) {
    Say "Claude Code is too old for $Model. Updating it (claude update)..." 'Yellow'
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & claude update 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $old }
    if (Test-ModelTooOld) { throw "Claude Code still cannot run $Model after updating. Run  npm install -g @anthropic-ai/claude-code@latest  then retry." }
  }
  Say "Sessions run on $Model, effort $Effort." 'Cyan'
}

$pending = @(Get-Sessions | Where-Object { $_.N -ge $From -and $_.N -le $To -and -not $_.Done })
Say ('Sessions still to run: ' + ($(if ($pending) { ($pending | ForEach-Object { $_.N }) -join ', ' } else { 'none' })))
if ($DryRun) {
  if ($pending) { Say "First prompt that would be sent:`n$(New-Prompt $pending[0].N 1)" }
  Say 'Dry run: nothing started.'
  return
}
if (-not $pending -and -not ((Get-Sessions | Where-Object { $_.Leftovers }) -and -not (Get-Session 10).Done)) { Say 'Nothing to run. All sessions are done.' 'Green'; return }

$branch = (Invoke-Git @('rev-parse', '--abbrev-ref', 'HEAD')).Out
if ($branch -ne 'main') { throw "On branch '$branch'. The sessions commit to main: switch with git checkout main first." }
$today = Get-Date -Format 'yyyy-MM-dd'
if ($Unblock -gt 0) { Set-RowStatus $Unblock "$TODO unblocked $today" "unblock session $Unblock" }
if ($Skip -gt 0) { Set-RowStatus $Skip "$SkipMark skipped $today" "skip session $Skip" }
if ($Talk -gt 0) {
  $id = Find-SessionId $Talk
  if (-not $id) { throw "No session id for session $Talk in $LogDir. Type  claude --resume  (no id) and pick 'Run $Plan Session $Talk' from the list." }
  Write-Host ''
  Write-Host "Opening session $Talk in this window. Scroll up to read its last message (its question)." -ForegroundColor Cyan
  Write-Host 'Type your answer at the > prompt at the bottom and press Enter. Type /exit when you are done;' -ForegroundColor Cyan
  Write-Host 'this script then carries on with the remaining sessions by itself.' -ForegroundColor Cyan
  Write-Host ''
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & claude --resume $id --model $Model --effort $Effort --dangerously-skip-permissions } finally { $ErrorActionPreference = $old }
  if ((Invoke-Git @('status', '--porcelain')).Out) {
    $null = Invoke-Git @('add', '-A')
    $null = Invoke-Git @('commit', '-m', "WIP: Plan/11 session $Talk after talking to it")
    Say "Committed the session's unsaved work (WIP) so the next session can continue from it." 'Yellow'
  }
  Confirm-Pushed
  if (-not (Get-Session $Talk).Done) { Set-RowStatus $Talk "$TODO unblocked $today" "unblock session $Talk after talking to it" }
}
$dirty = (Invoke-Git @('status', '--porcelain')).Out
if ($dirty) { throw "The working tree has uncommitted changes. Commit or stash them first:`n$dirty" }
$pull = Invoke-Git @('pull', '--ff-only', 'origin', 'main')
if ($pull.Code -ne 0) { throw "git pull --ff-only failed: $($pull.Out)" }

$envVals = Read-WWEnv
if (-not (Test-Port $envVals.WW_DB_HOST ([int]$envVals.WW_DB_PORT))) {
  throw "PostgreSQL is not answering on $($envVals.WW_DB_HOST):$($envVals.WW_DB_PORT). The e2e gates need it: start it, then retry."
}
if (-not $NoBackup) {
  Say 'Backing up the database first (scripts/backup.ps1; -NoBackup skips this).'
  & (Join-Path $PSScriptRoot 'backup.ps1')
}
if (Test-Path $StopFile) { Remove-Item $StopFile -Force }

# ---------------------------------------------------------------- run
Set-KeepAwake $true
Disable-QuickEdit
try {
  $order = @($pending | ForEach-Object { $_.N }) + 10
  foreach ($n in $order) {
    if (Test-Path $StopFile) { Say 'STOP file found: stopping before the next session (delete logs/plan-runner/STOP to allow runs again).' 'Yellow'; break }
    $row = Get-Session $n
    if (-not $row -or $row.Done) { continue }
    if ($n -eq 10 -and -not (Get-Sessions | Where-Object { $_.N -lt 10 -and $_.Leftovers })) { Say 'Session 10 not needed: no session listed leftovers.' 'Green'; continue }
    if ($row.NeedsYou) { Say "Session $n is waiting for you: $($row.Status). Fix that, set the row back, and run this script again." 'Red'; break }

    $attempt = 1; $waited = 0; $ok = $false; $run = $null
    while ($attempt -le $MaxAttempts) {
      $run = Invoke-Session $n $attempt
      $row = Get-Session $n
      if ($row.Done) { $ok = $true; break }
      if ($row.NeedsYou) { break }
      $wait = Get-LimitWait $run
      if ($wait -gt 0) {
        if (($waited + $wait) -gt ($MaxLimitWaitHours * 60)) { Say "Usage limit still hit after $waited min of waiting. Stopping." 'Red'; break }
        Say "Claude usage limit hit. Waiting $wait min, then continuing session $n (this does not count as a failed attempt)." 'Yellow'
        Start-Sleep -Seconds ($wait * 60); $waited += $wait
        if ($attempt -eq 1) { $attempt = 2 }   # the retry's prompt says: continue the interrupted work
        continue
      }
      if ($run.Stuck) { Save-Wip $n "stuck: $($run.Stuck)" }
      Say "Session $n did not mark its row done (status: '$($row.Status)'). See $($run.Log)" 'Yellow'
      $attempt++
    }
    Confirm-Pushed
    $row = Get-Session $n
    if ($ok) { Say "Session $n done: $($row.Status)" 'Green'; continue }
    if ($row.NeedsYou) { Say "Session $n needs you: $($row.Status)" 'Red' }
    else { Say "Session $n failed $MaxAttempts times. Logs: $LogDir" 'Red' }
    if ($run -and $run.SessionId) { Say "Talk to that session:  claude --resume $($run.SessionId) --model $Model --effort $Effort --dangerously-skip-permissions" 'Yellow' }
    Say "When it is fixed:  ./scripts/run-plan.ps1 -Unblock $n    (or -Skip $n to leave it out)" 'Yellow'
    break
  }
} finally {
  Set-KeepAwake $false
  $left = @(Get-Sessions | Where-Object { -not $_.Done -and $_.N -le $To })
  Say ('Runner finished. Still to run: ' + $(if ($left) { ($left | ForEach-Object { $_.N }) -join ', ' } else { 'none' })) 'Cyan'
  [console]::Beep(880, 300)
}
