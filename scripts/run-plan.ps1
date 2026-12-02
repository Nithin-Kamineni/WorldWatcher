<#
.SYNOPSIS
  Runs a plan's sessions one after another, unattended: Plan/12-world-builder.md by default.
  Understands both table styles: Plan/11's "| **N** | ... | Status |" (status in column 2) and
  Plan/12's "| SN | ... | `prompt` | Status |" (status in the last column; the backticked prompt
  in the row is what the session is told first).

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

  -OnlyIfLeftovers N: session N runs only when an earlier row lists leftovers (Plan/11: 10).

  Progress (logs/plan-runner/):
    progress.txt             live status board, rewritten every 15 s: plan % and session % (from the
                             ticked boxes in the plan's "### S<n>" checklist), what Claude is doing
                             now, its last message, helper agents, an estimate of the time left.
    run-*.log                the run's story: each session's start / end with plan %, every ticked
                             checklist item, a heartbeat every 10 min, each session's final message.
    session*.activity.log    one readable line per tool call / message of the main session.
    session*.jsonl           the raw stream (for debugging).
  Watch it live from a second window:
    while ($true) { Clear-Host; Get-Content logs/plan-runner/progress.txt; Start-Sleep 15 }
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
  [string]$Plan = 'Plan/12-world-builder.md',
  [int]$From = 1,
  [int]$To = 99,
  [int]$OnlyIfLeftovers = 0,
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
$PlanTag = [IO.Path]::GetFileNameWithoutExtension($Plan)   # e.g. 12-world-builder, for commit messages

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
    $row = Get-RowShape $line
    if ($row) {
      $status = $row.Cells[$row.StatusIndex].Trim()
      $rows += [pscustomobject]@{
        N         = $row.N
        Name      = $(if ($row.StatusIndex -ne 2) { $row.Cells[2].Trim() } else { '' })
        Prompt    = $row.Prompt
        Status    = $status
        Done      = ($status.StartsWith($DONE) -or $status.StartsWith($SkipMark))
        NeedsYou  = ($status -match 'needs you')
        Leftovers = ($status -match 'leftovers:')
      }
    }
  }
  if (-not $rows) { throw "No sessions table rows (| **N** | ... or | SN | ...) found in $Plan." }
  return $rows
}

function Get-RowShape([string]$line) {
  # Plan/11 style: | **N** | Status | ...      Plan/12 style: | SN | ... | `prompt` | Status |
  if ($line -match '^\|\s*\*\*(\d+)\*\*\s*\|') {
    return [pscustomobject]@{ N = [int]$Matches[1]; Cells = $line.TrimEnd().Split('|'); StatusIndex = 2; Prompt = '' }
  }
  if ($line -match '^\|\s*S(\d+)\s*\|') {
    $n = [int]$Matches[1]
    $cells = $line.TrimEnd().Split('|')   # leading '' and trailing '' around the real cells
    $prompt = ''
    if ($line -match '`([^`]+)`') { $prompt = $Matches[1] }
    return [pscustomobject]@{ N = $n; Cells = $cells; StatusIndex = ($cells.Count - 2); Prompt = $prompt }
  }
  return $null
}

function Set-RowStatus([int]$n, [string]$status, [string]$why) {
  $path = Join-Path $Root $Plan
  $text = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
  $nl = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
  $lines = $text -split "`r?`n"
  $hit = $false
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $row = Get-RowShape $lines[$i]
    if ($row -and $row.N -eq $n) {
      $cells = $row.Cells
      $cells[$row.StatusIndex] = ' ' + $status + ' '
      $lines[$i] = $cells -join '|'
      $hit = $true; break
    }
  }
  if (-not $hit) { throw "Session $n has no row in $Plan." }
  $new = $lines -join $nl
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

# ---------------------------------------------------------------- progress reporting
# Session progress = ticked boxes in the plan's "### S<n> ..." checklist (sessions tick them as they
# go, in the working tree). Plan progress = finished sessions + the running session's fraction.
$ProgressFile = Join-Path $LogDir 'progress.txt'
$script:SessionMinutes = @()   # durations of sessions finished in this run, for the estimate

function Get-Checklist([int]$n) {
  $done = 0; $todo = 0; $lastDone = ''; $next = ''; $in = $false
  foreach ($line in Get-Content -Path (Join-Path $Root $Plan) -Encoding UTF8) {
    if ($line -match '^#{2,4}\s') {
      if ($in) { break }
      if ($line -match ('^#{2,4}\s+S' + $n + '\b')) { $in = $true }
      continue
    }
    if (-not $in) { continue }
    if ($line -match '^\s*[-*]\s+\[[xX]\]\s+(.*)$') { $done++; $lastDone = $Matches[1] }
    elseif ($line -match '^\s*[-*]\s+\[\s\]\s+(.*)$') { $todo++; if (-not $next) { $next = $Matches[1] } }
  }
  $total = $done + $todo
  if ($total -eq 0) { return $null }
  return [pscustomobject]@{ Done = $done; Total = $total; Frac = ($done / $total); LastDone = $lastDone; Next = $next }
}

function Format-Bar([double]$frac) {
  # 0.0 / 1.0, not 0 / 1: with int literals PowerShell picks Math.Min(int, int) and truncates.
  $frac = [math]::Max([double]0.0, [math]::Min([double]1.0, $frac)); $w = 20; $f = [int][math]::Round($frac * $w)
  return '[' + ('#' * $f) + ('-' * ($w - $f)) + ']'
}

function Format-Short([string]$s, [int]$max) {
  if (-not $s) { return '' }
  $s = ($s -replace '\s+', ' ').Trim()
  $s = $s.Replace($Root + '\', '').Replace(($Root -replace '\\', '/') + '/', '')
  if ($s.Length -gt $max) { return $s.Substring(0, $max - 3) + '...' }
  return $s
}

function Get-PlanFigures([int]$n, [double]$sessionFrac) {
  $all = @(Get-Sessions | Where-Object { $_.N -le $To })
  $doneCount = @($all | Where-Object { $_.Done }).Count
  $cur = if ((Get-Session $n).Done) { 0 } else { $sessionFrac }
  $frac = if ($all.Count) { ($doneCount + $cur) / $all.Count } else { 0 }
  $left = @($all | Where-Object { -not $_.Done }).Count
  $eta = ''
  if ($script:SessionMinutes.Count -gt 0) {
    $avg = ($script:SessionMinutes | Measure-Object -Average).Average
    $mins = [int](($left - $cur) * $avg)
    $eta = ('about {0} h {1} min left (average {2} min per session this run)' -f [int][math]::Floor($mins / 60), ($mins % 60), [int]$avg)
  }
  return [pscustomobject]@{ Frac = $frac; Done = $doneCount; Total = $all.Count; Eta = $eta }
}

function Write-ProgressBoard($st) {
  $s = Get-Session $st.N
  $cl = Get-Checklist $st.N
  $sf = if ($cl) { $cl.Frac } else { 0 }
  $pf = Get-PlanFigures $st.N $sf
  $elapsed = [int]((Get-Date) - $st.Started).TotalMinutes
  $lines = @(
    "WorldWatcher plan runner - $Plan",
    ('Updated {0}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')),
    '',
    ('Plan     {0} {1,3}%   {2} of {3} sessions done' -f (Format-Bar $pf.Frac), [int]($pf.Frac * 100), $pf.Done, $pf.Total),
    ('Session  S{0} {1}  (attempt {2}, running {3} min)' -f $st.N, $s.Name, $st.Attempt, $elapsed)
  )
  if ($cl) {
    $lines += ('         {0} {1,3}%   {2} of {3} checklist items' -f (Format-Bar $cl.Frac), [int]($cl.Frac * 100), $cl.Done, $cl.Total)
    if ($cl.LastDone) { $lines += ('Last done: {0}' -f (Format-Short $cl.LastDone 110)) }
    if ($cl.Next) { $lines += ('Next:      {0}' -f (Format-Short $cl.Next 110)) }
  } else { $lines += '         (no checklist for this session in the plan)' }
  if ($st.LastAct) { $lines += ('Now:       {0}  ({1} s ago)' -f $st.LastAct, [int]((Get-Date) - $st.LastActAt).TotalSeconds) }
  if ($st.LastSay) { $lines += ('Claude:    {0}' -f $st.LastSay) }
  $lines += ('Helper agents running: {0}    Tool calls so far: {1}' -f $st.Live, $st.Calls)
  if ($pf.Eta) { $lines += ('Estimate:  {0}' -f $pf.Eta) }
  $lines += ''
  $lines += "Run log:      $RunLog"
  $lines += "Activity log: $($st.ActLog)"
  $lines += 'Stop after this session: create logs/plan-runner/STOP'
  try { [IO.File]::WriteAllText($ProgressFile, ($lines -join "`r`n"), (New-Object System.Text.UTF8Encoding($false))) } catch { }
  return [pscustomobject]@{ Session = $cl; Plan = $pf }
}

function Get-ActivityLines([string]$line) {
  # One readable line per main-thread tool call or message; subagents' own steps are left out.
  $out = @()
  try { $o = $line | ConvertFrom-Json } catch { return $out }
  if (-not $o.message -or -not $o.message.content) { return $out }
  foreach ($c in @($o.message.content)) {
    if ($c.type -eq 'tool_use') {
      $i = $c.input
      $d = switch ($c.name) {
        'Bash' { $i.command } 'PowerShell' { $i.command } 'Edit' { $i.file_path } 'Write' { $i.file_path } 'Read' { $i.file_path }
        'Grep' { $i.pattern } 'Glob' { $i.pattern } 'Agent' { $i.description } 'Skill' { $i.skill } default { '' }
      }
      $out += [pscustomobject]@{ Kind = 'tool'; Text = ('{0,-6} {1}' -f $c.name, (Format-Short "$d" 140)) }
    } elseif ($c.type -eq 'text' -and "$($c.text)".Trim()) {
      $out += [pscustomobject]@{ Kind = 'say'; Text = (Format-Short $c.text 160) }
    }
  }
  return $out
}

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
  $first = (Get-Session $n).Prompt
  if (-not $first) { $first = "Run $Plan Session $n." }
  $lines = @(
    $first,
    '',
    'You are running UNATTENDED, started by scripts/run-plan.ps1. Nobody is watching and nobody can answer questions.',
    '- Never ask the user anything and never wait for input. Where the plan leaves a choice open, pick the sensible default, carry on, and note the choice in this session''s row.',
    '- Follow the plan''s per-session instructions (How to run a session / Rules for every session / What every session does, whichever it has), including its checks, ticking its checklist, updating checklist.txt, committing and pushing to main.',
    '- Tick each box in this session''s checklist in the plan file (- [ ] to - [x]) the moment that item is done, without waiting for the end: the runner reads the file to report progress. The ticks go into your normal commits.',
    '- When finished, set this session''s Status cell in the sessions table to the green check mark emoji (U+2705) followed by the date, e.g. the check then 2026-12-01 (append (leftovers: ...) if anything is left), then commit and push. The runner starts the next session only when it sees that check mark.',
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
  $actLog = [IO.Path]::ChangeExtension($log, '.activity.log')
  $s0 = Get-Session $n; $cl0 = Get-Checklist $n
  $pf0 = Get-PlanFigures $n $(if ($cl0) { $cl0.Frac } else { 0 })
  Say ('=== Session S{0} {1} (attempt {2}) - plan {3}% ({4} of {5} sessions done){6}' -f $n, $s0.Name, $attempt, [int]($pf0.Frac * 100), $pf0.Done, $pf0.Total, $(if ($cl0) { ", checklist $($cl0.Done)/$($cl0.Total)" } else { '' })) 'Cyan'
  Say "Session $n raw log: $log" 'DarkGray'
  Say "Session $n readable activity: $actLog   Live status: $ProgressFile" 'DarkGray'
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
  $st = [pscustomobject]@{ N = $n; Attempt = $attempt; Started = $started; LastAct = ''; LastActAt = $started; LastSay = ''; Live = 0; Calls = 0; ActLog = $actLog }
  $lastTicked = if ($cl0) { $cl0.Done } else { -1 }
  $lastBeat = $started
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
            if ($line -like '*"type":"assistant"*' -and $line -like '*"parent_tool_use_id":null*') {
              foreach ($a in (Get-ActivityLines $line)) {
                $stamp2 = Get-Date -Format 'HH:mm:ss'
                if ($a.Kind -eq 'tool') { $st.Calls++; $st.LastAct = $a.Text; $st.LastActAt = Get-Date; $entry = "[$stamp2] $($a.Text)" }
                else { $st.LastSay = $a.Text; $entry = "[$stamp2] says: $($a.Text)" }
                try { Add-Content -Path $actLog -Value $entry -Encoding UTF8 } catch { }
              }
            }
          }
        }
      } finally { $fs.Dispose() }
    } catch { }
    # Progress: the live board every pass; the run log on each ticked item and every 10 minutes.
    $st.Live = $live.Count
    try {
      $fig = Write-ProgressBoard $st
      $cl = $fig.Session
      if ($cl -and $cl.Done -ne $lastTicked) {
        if ($cl.Done -gt $lastTicked -and $lastTicked -ge 0) {
          Say ('Session S{0}: done "{1}" - session {2}% ({3}/{4}), plan {5}%' -f $n, (Format-Short $cl.LastDone 90), [int]($cl.Frac * 100), $cl.Done, $cl.Total, [int]($fig.Plan.Frac * 100)) 'Green'
        }
        $lastTicked = $cl.Done
      }
      if (((Get-Date) - $lastBeat).TotalMinutes -ge 10) {
        $lastBeat = Get-Date
        $sp = if ($cl) { "session $([int]($cl.Frac * 100))% ($($cl.Done)/$($cl.Total))" } else { 'session (no checklist)' }
        Say ('Session S{0}, {1} min in: {2}, plan {3}%. Now: {4}' -f $n, [int]((Get-Date) - $started).TotalMinutes, $sp, [int]($fig.Plan.Frac * 100), $(if ($st.LastAct) { $st.LastAct } else { 'starting up' }))
      }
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
  if ($lastResult) {
    try { $r = ($lastResult | ConvertFrom-Json).result; if ($r) { Say ("Session $n final message: " + (Format-Short "$r" 400)) } } catch { }
  }
  return [pscustomobject]@{ Code = $code; Result = $lastResult; Tail = $tail; Log = $log; SessionId = $sid; Stuck = $stuck }
}

function Save-Wip([int]$n, [string]$why) {
  if ((Invoke-Git @('status', '--porcelain')).Out) {
    $null = Invoke-Git @('add', '-A')
    $null = Invoke-Git @('commit', '-m', "WIP: $PlanTag session $n ($why; the next attempt continues from here)")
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
Say "Plan runner: $Plan, sessions $From-$To$(if ($OnlyIfLeftovers) { " (session $OnlyIfLeftovers only if leftovers)" }). Run log: $RunLog" 'Cyan'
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

$pending = @(Get-Sessions | Where-Object { $_.N -ge $From -and $_.N -le $To -and $_.N -ne $OnlyIfLeftovers -and -not $_.Done })
Say ('Sessions still to run: ' + ($(if ($pending) { ($pending | ForEach-Object { $_.N }) -join ', ' } else { 'none' })))
if ($DryRun) {
  Say "Sessions run on $Model, effort $Effort." 'Cyan'
  if ($pending) {
    $p0 = $pending[0].N; $c0 = Get-Checklist $p0; $f0 = Get-PlanFigures $p0 0
    Say ('Plan {0}% {1} ({2} of {3} sessions done). Next: S{4} {5}{6}' -f [int]($f0.Frac * 100), (Format-Bar $f0.Frac), $f0.Done, $f0.Total, $p0, $pending[0].Name, $(if ($c0) { ", checklist $($c0.Done)/$($c0.Total)" } else { '' }))
    Say "First prompt that would be sent:`n$(New-Prompt $p0 1)"
  }
  Say 'Dry run: nothing started.'
  return
}
if (-not $pending -and -not ($OnlyIfLeftovers -and (Get-Sessions | Where-Object { $_.Leftovers }) -and -not (Get-Session $OnlyIfLeftovers).Done)) { Say 'Nothing to run. All sessions are done.' 'Green'; return }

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
    $null = Invoke-Git @('commit', '-m', "WIP: $PlanTag session $Talk after talking to it")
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
  $order = @($pending | ForEach-Object { $_.N }); if ($OnlyIfLeftovers) { $order += $OnlyIfLeftovers }
  foreach ($n in $order) {
    if (Test-Path $StopFile) { Say 'STOP file found: stopping before the next session (delete logs/plan-runner/STOP to allow runs again).' 'Yellow'; break }
    $row = Get-Session $n
    if (-not $row -or $row.Done) { continue }
    if ($OnlyIfLeftovers -and $n -eq $OnlyIfLeftovers -and -not (Get-Sessions | Where-Object { $_.N -lt $OnlyIfLeftovers -and $_.Leftovers })) { Say "Session $n not needed: no session listed leftovers." 'Green'; continue }
    if ($row.NeedsYou) { Say "Session $n is waiting for you: $($row.Status). Fix that, set the row back, and run this script again." 'Red'; break }

    $attempt = 1; $waited = 0; $ok = $false; $run = $null; $sessStart = Get-Date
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
    if ($ok) {
      $script:SessionMinutes += [int]((Get-Date) - $sessStart - [TimeSpan]::FromMinutes($waited)).TotalMinutes
      $pf = Get-PlanFigures $n 0
      Say ('=== Session S{0} done: {1}  - plan {2}% {3} ({4} of {5} sessions){6}' -f $n, $row.Status, [int]($pf.Frac * 100), (Format-Bar $pf.Frac), $pf.Done, $pf.Total, $(if ($pf.Eta) { ", $($pf.Eta)" } else { '' })) 'Green'
      continue
    }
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
