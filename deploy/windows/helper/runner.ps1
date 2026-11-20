# Windows job runner (helper). Runs as SYSTEM from the on-demand scheduled task
# \Liminal\LiminalHelper. It is a helper, not an agent: no network listener, no
# outbound connections, no stored credentials. The app writes job files into
# inbox\ over SSH, starts the task, and polls running\ and done\.
#
# Job file (transport-neutral, JSON, inbox\<id>.job.json):
#   { "version": 1, "id": "...", "type": "windows-update" | "script",
#     "payload": { ... }, "attachment": { "name": "...", "sha256": "..." } | null,
#     "timeoutSeconds": 7200, "expectedExitCodes": [0], "pruneLogDays": 30 }
# Results: done\<id>.result.json. Logs: logs\<id>.log (text) and logs\<id>.jsonl.
# Anyone who can write to inbox\ can run code as SYSTEM: the folders allow only
# SYSTEM and Administrators (install.ps1 sets the ACL).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = Join-Path $env:ProgramData 'LiminalHelper'
$Inbox = Join-Path $Root 'inbox'
$Running = Join-Path $Root 'running'
$Done = Join-Path $Root 'done'
$Logs = Join-Path $Root 'logs'
$Version = (Get-Content (Join-Path $Root 'bin\VERSION') -ErrorAction SilentlyContinue | Select-Object -First 1)

# One runner at a time: an exclusive lock file.
try {
  $lockStream = [System.IO.File]::Open((Join-Path $Root 'runner.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
  exit 0
}

function Now { (Get-Date).ToUniversalTime().ToString('o') }

function Write-JobLog([string]$Id, [string]$Level, [string]$Message, $Data = $null) {
  $ts = Now
  Add-Content -Path (Join-Path $Logs "$Id.log") -Value "$ts [$Level] $Message" -Encoding UTF8
  $obj = [ordered]@{ ts = $ts; level = $Level; message = $Message; data = $Data }
  Add-Content -Path (Join-Path $Logs "$Id.jsonl") -Value ($obj | ConvertTo-Json -Compress -Depth 6) -Encoding UTF8
}

function Write-Status([string]$Id, [string]$State, [string]$Detail) {
  $o = [ordered]@{ id = $Id; state = $State; detail = $Detail; updatedAt = (Now); helperVersion = $Version; pid = $PID }
  $o | ConvertTo-Json -Compress | Set-Content -Path (Join-Path $Running "$Id.status.json") -Encoding UTF8
}

function Invoke-WindowsUpdate($Job) {
  $id = $Job.id
  $session = New-Object -ComObject Microsoft.Update.Session
  $session.ClientApplicationID = 'LiminalHelper'
  $searcher = $session.CreateUpdateSearcher()
  Write-Status $id 'running' 'searching'
  Write-JobLog $id 'info' 'Searching for updates'
  $found = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
  $wanted = @()
  if ($Job.payload -and $Job.payload.kbs) { $wanted = @($Job.payload.kbs) }
  $coll = New-Object -ComObject Microsoft.Update.UpdateColl
  foreach ($u in $found.Updates) {
    $kbs = @($u.KBArticleIDs | ForEach-Object { "KB$_" })
    if ($wanted.Count -gt 0 -and -not ($kbs | Where-Object { $wanted -contains $_ })) { continue }
    if (-not $u.EulaAccepted) { $u.AcceptEula() }
    [void]$coll.Add($u)
    Write-JobLog $id 'info' "Selected: $($u.Title)" @{ kb = $kbs }
  }
  if ($coll.Count -eq 0) {
    Write-JobLog $id 'info' 'Nothing to install'
    return [ordered]@{ exitCode = 0; rebootRequired = $false; installed = @(); failed = @(); summary = 'Nothing to install' }
  }
  Write-Status $id 'running' "downloading $($coll.Count) update(s)"
  $downloader = $session.CreateUpdateDownloader()
  $downloader.Updates = $coll
  [void]$downloader.Download()
  Write-Status $id 'running' "installing $($coll.Count) update(s)"
  Write-JobLog $id 'info' "Installing $($coll.Count) update(s)"
  $installer = $session.CreateUpdateInstaller()
  $installer.Updates = $coll
  $res = $installer.Install()
  $installed = @(); $failed = @()
  for ($i = 0; $i -lt $coll.Count; $i++) {
    $r = $res.GetUpdateResult($i)
    $title = $coll.Item($i).Title
    if ($r.ResultCode -eq 2 -or $r.ResultCode -eq 3) { $installed += $title; Write-JobLog $id 'info' "Installed: $title" }
    else { $failed += $title; Write-JobLog $id 'error' "Failed ($($r.ResultCode), HRESULT $($r.HResult)): $title" }
  }
  return [ordered]@{
    exitCode = $(if ($failed.Count -gt 0) { 1 } else { 0 })
    rebootRequired = [bool]$res.RebootRequired
    installed = $installed
    failed = $failed
    summary = "$($installed.Count) installed, $($failed.Count) failed"
  }
}

function Invoke-ScriptJob($Job) {
  $id = $Job.id
  $file = Join-Path $Running "$id.ps1"
  Set-Content -Path $file -Value $Job.payload.script -Encoding UTF8
  $argsList = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $file)
  if ($Job.payload.args) { $argsList += @($Job.payload.args) }
  $out = Join-Path $Running "$id.out.txt"
  $err = Join-Path $Running "$id.err.txt"
  Write-Status $id 'running' 'script'
  $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $argsList -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -NoNewWindow
  $timeout = [int]($Job.timeoutSeconds | ForEach-Object { $_ }); if (-not $timeout) { $timeout = 3600 }
  if (-not $p.WaitForExit($timeout * 1000)) { $p.Kill(); throw "Timed out after $timeout s" }
  foreach ($line in (Get-Content $out -ErrorAction SilentlyContinue)) { Write-JobLog $id 'info' $line }
  foreach ($line in (Get-Content $err -ErrorAction SilentlyContinue)) { Write-JobLog $id 'error' $line }
  Remove-Item $file, $out, $err -Force -ErrorAction SilentlyContinue
  return [ordered]@{ exitCode = $p.ExitCode; rebootRequired = $false; summary = "exit $($p.ExitCode)" }
}

function Complete-Job([string]$Id, $Result, [string]$JobFile) {
  $Result.finishedAt = (Now)
  $Result.helperVersion = $Version
  $Result | ConvertTo-Json -Depth 6 | Set-Content -Path (Join-Path $Done "$Id.result.json") -Encoding UTF8
  Move-Item -Path $JobFile -Destination (Join-Path $Done "$Id.job.json") -Force
  Remove-Item (Join-Path $Running "$Id.status.json") -Force -ErrorAction SilentlyContinue
}

# Resume what a reboot interrupted, then take new work in the order it arrived.
$files = @(Get-ChildItem $Running -Filter '*.job.json' -ErrorAction SilentlyContinue) +
         @(Get-ChildItem $Inbox -Filter '*.job.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc)
foreach ($f in $files) {
  $job = Get-Content $f.FullName -Raw | ConvertFrom-Json
  $jobFile = Join-Path $Running $f.Name
  if ($f.DirectoryName -ne $Running) { Move-Item $f.FullName $jobFile -Force }
  $id = $job.id
  Write-JobLog $id 'info' "Job $($job.type) started by helper $Version"
  try {
    if ($job.attachment) {
      $path = Join-Path $Inbox $job.attachment.name
      $hash = (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLowerInvariant()
      if ($hash -ne $job.attachment.sha256.ToLowerInvariant()) { throw "Attachment checksum mismatch: $hash" }
      Write-JobLog $id 'info' "Attachment $($job.attachment.name) verified"
    }
    switch ($job.type) {
      'windows-update' { $result = Invoke-WindowsUpdate $job }
      'script' { $result = Invoke-ScriptJob $job }
      default { throw "Unknown job type: $($job.type)" }
    }
    $expected = @($job.expectedExitCodes); if ($expected.Count -eq 0) { $expected = @(0) }
    $result.state = $(if ($expected -contains $result.exitCode) { 'succeeded' } else { 'failed' })
  } catch {
    Write-JobLog $id 'error' $_.Exception.Message
    $result = [ordered]@{ state = 'failed'; exitCode = -1; rebootRequired = $false; summary = $_.Exception.Message }
  }
  Write-JobLog $id 'info' "Job finished: $($result.state) ($($result.summary))"
  Complete-Job $id $result $jobFile
}

# Prune old logs and results.
$days = 30
try { $days = [int](Get-Content (Join-Path $Root 'bin\PRUNE_DAYS') -ErrorAction Stop | Select-Object -First 1) } catch {}
$cutoff = (Get-Date).AddDays(-$days)
Get-ChildItem $Logs, $Done -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $cutoff } | Remove-Item -Force -ErrorAction SilentlyContinue
$lockStream.Close()
