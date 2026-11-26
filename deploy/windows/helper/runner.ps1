# Windows job runner (helper). Runs as SYSTEM from the on-demand scheduled task
# \Liminal\LiminalHelper. It is a helper, not an agent: no network listener, no
# outbound connections of its own, no stored credentials. The app writes job files
# into inbox\ over SSH, starts the task, and polls running\ and done\.
#
# Job file (transport-neutral, JSON, inbox\<id>.job.json):
#   { "version": 1, "id": "...", "type": "<type>", "payload": { ... },
#     "attachment": { "name": "...", "sha256": "..." } | null,
#     "timeoutSeconds": 7200, "expectedExitCodes": [0] }
# Types: windows-update (1.0.0); script, detect, install-zip, uninstall-zip, winget (1.1.0).
# Results: done\<id>.result.json. Logs: logs\<id>.log (text) and logs\<id>.jsonl.
# Anyone who can write to inbox\ can run code as SYSTEM: the folders allow only
# SYSTEM and Administrators (install.ps1 sets the ACL).
#
# Dot-sourced (". .\runner.ps1"), it only defines its functions and runs nothing:
# that is how the checksum, extraction and winget lookup are tested on a workstation.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = Join-Path $env:ProgramData 'LiminalHelper'
$Inbox = Join-Path $Root 'inbox'
$Running = Join-Path $Root 'running'
$Done = Join-Path $Root 'done'
$Logs = Join-Path $Root 'logs'
# A plain string: Get-Content's lines carry PSPath, PSDrive and PSProvider, which ConvertTo-Json
# would write out in every status and result file (D-169).
$Version = ''
$firstLine = Get-Content (Join-Path $Root 'bin\VERSION') -ErrorAction SilentlyContinue | Select-Object -First 1
if ($firstLine) { $Version = $firstLine.ToString().Trim() }
# Values of secret parameters of the job being run: never written to a log here.
$script:Redact = @()

function Now { (Get-Date).ToUniversalTime().ToString('o') }

function Protect-Text([string]$Text) {
  $t = $Text
  foreach ($v in $script:Redact) { if ($v -and $v.Length -ge 4) { $t = $t.Replace($v, '[secret]') } }
  return $t
}

function Write-JobLog([string]$Id, [string]$Level, [string]$Message, $Data = $null) {
  $ts = Now
  $m = Protect-Text $Message
  Add-Content -Path (Join-Path $Logs "$Id.log") -Value "$ts [$Level] $m" -Encoding UTF8
  $obj = [ordered]@{ ts = $ts; level = $Level; message = $m; data = $Data }
  Add-Content -Path (Join-Path $Logs "$Id.jsonl") -Value ($obj | ConvertTo-Json -Compress -Depth 6) -Encoding UTF8
}

function Write-Status([string]$Id, [string]$State, [string]$Detail) {
  $o = [ordered]@{ id = $Id; state = $State; detail = $Detail; updatedAt = (Now); helperVersion = $Version; pid = $PID }
  $o | ConvertTo-Json -Compress | Set-Content -Path (Join-Path $Running "$Id.status.json") -Encoding UTF8
}

# BEGIN Resolve-Winget
function Resolve-Winget {
  # winget is not on the PATH for SYSTEM: use winget.exe inside the newest installed
  # App Installer package folder. Read only.
  $out = [ordered]@{ path = $null; source = 'not found'; error = $null }
  $arch = 'x64'
  if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' } elseif (-not [Environment]::Is64BitOperatingSystem) { $arch = 'x86' }
  try {
    $root = Join-Path $env:ProgramFiles 'WindowsApps'
    $dirs = @(Get-ChildItem -LiteralPath $root -Directory -Filter "Microsoft.DesktopAppInstaller_*_$($arch)__8wekyb3d8bbwe" -ErrorAction Stop |
      Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'winget.exe') })
    $best = $dirs | Sort-Object { try { [version](($_.Name -split '_')[1]) } catch { [version]'0.0' } } -Descending | Select-Object -First 1
    if ($best) {
      $out.path = Join-Path $best.FullName 'winget.exe'
      $out.source = "App Installer package folder $($best.Name)"
      return $out
    }
  } catch { $out.error = "WindowsApps not readable: $($_.Exception.Message)" }
  foreach ($scope in 'AllUsers', 'CurrentUser') {
    try {
      if ($scope -eq 'AllUsers') { $pkgs = @(Get-AppxPackage -AllUsers -Name 'Microsoft.DesktopAppInstaller' -ErrorAction Stop) }
      else { $pkgs = @(Get-AppxPackage -Name 'Microsoft.DesktopAppInstaller' -ErrorAction Stop) }
      $pkg = $pkgs | Where-Object { $_.InstallLocation -and (Test-Path -LiteralPath (Join-Path $_.InstallLocation 'winget.exe')) } |
        Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
      if ($pkg) {
        $out.path = Join-Path $pkg.InstallLocation 'winget.exe'
        $out.source = "App Installer package $($pkg.PackageFullName) (Get-AppxPackage, $scope)"
        return $out
      }
    } catch { $out.error = "$($out.error) Get-AppxPackage ($scope): $($_.Exception.Message)".Trim() }
  }
  if (-not $out.error) { $out.error = 'App Installer (Microsoft.DesktopAppInstaller) is not installed' }
  return $out
}

function Add-WingetDependencies([string]$WingetPath) {
  # Started directly as SYSTEM (not through its package), winget.exe cannot find the DLLs of the
  # framework packages it depends on and exits 0xC0000135 (found on Windows Server 2025 with App
  # Installer 1.29: WindowsAppRuntime 1.8, VCLibs 140.00 and its UWPDesktop variant). Put the
  # package folder and the newest installed folder of each dependency in its manifest first on
  # PATH for this process and the programs it starts. Read only; returns the folders added.
  $added = @()
  if (-not $WingetPath) { return $added }
  $pkgDir = Split-Path -Parent $WingetPath
  $arch = 'x64'
  if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' } elseif (-not [Environment]::Is64BitOperatingSystem) { $arch = 'x86' }
  try {
    $root = Split-Path -Parent $pkgDir
    [xml]$manifest = Get-Content -LiteralPath (Join-Path $pkgDir 'AppxManifest.xml') -ErrorAction Stop
    foreach ($dep in @($manifest.Package.Dependencies.PackageDependency)) {
      $name = [string]$dep.Name
      if (-not $name) { continue }
      $best = Get-ChildItem -LiteralPath $root -Directory -Filter "$($name)_*_$($arch)__*" -ErrorAction SilentlyContinue |
        Sort-Object { try { [version](($_.Name -split '_')[1]) } catch { [version]'0.0' } } -Descending | Select-Object -First 1
      if ($best) { $added += $best.FullName }
    }
  } catch { }
  $env:PATH = ((@($pkgDir) + $added) -join ';') + ';' + $env:PATH
  return $added
}
# END Resolve-Winget

# BEGIN Test-Attachment
function Test-Attachment([string]$Path, [string]$Sha256) {
  # The file must be exactly what the app stored: checked before anything is extracted or run.
  if (-not (Test-Path -LiteralPath $Path)) { throw "The attachment $Path is missing" }
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
  if ($hash -ne $Sha256.ToLowerInvariant()) { throw "Attachment checksum mismatch: expected $Sha256, got $hash. Nothing was extracted or run." }
  return $hash
}
# END Test-Attachment

# BEGIN Expand-PackageSafely
function Expand-PackageSafely([string]$Zip, [string]$Destination) {
  # Every entry is checked to stay inside the folder before anything is written (no "..\" escapes).
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $dest = [IO.Path]::GetFullPath($Destination)
  if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
  New-Item -ItemType Directory -Path $dest | Out-Null
  $prefix = $dest.TrimEnd('\') + '\'
  try { $archive = [IO.Compression.ZipFile]::OpenRead($Zip) }
  catch { throw "$(Split-Path -Leaf $Zip) is not a readable zip archive ($($_.Exception.InnerException.Message)); nothing was extracted or run" }
  try {
    $targets = @()
    foreach ($e in $archive.Entries) {
      $target = [IO.Path]::GetFullPath([IO.Path]::Combine($dest, $e.FullName))
      if (-not $target.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw "The zip entry '$($e.FullName)' points outside the folder it is extracted to; nothing was extracted or run" }
      $targets += , @($e, $target)
    }
    $count = 0
    foreach ($pair in $targets) {
      $e = $pair[0]; $target = $pair[1]
      if ($e.FullName.EndsWith('/') -or $e.FullName.EndsWith('\')) { New-Item -ItemType Directory -Force -Path $target | Out-Null; continue }
      $dir = Split-Path -Parent $target
      if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $target, $true)
      $count++
    }
    return $count
  } finally { $archive.Dispose() }
}
# END Expand-PackageSafely

function Read-NewLines([string]$Id, [string]$Path, [string]$Level, [hashtable]$Seen, [bool]$Final) {
  # Logs the lines a running process has written since the last look (the last one only when complete).
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $fs = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
  try { $text = (New-Object IO.StreamReader($fs)).ReadToEnd() } finally { $fs.Dispose() }
  if (-not $text) { return }
  $lines = $text -split "`r?`n"
  $complete = $lines.Count - 1
  if ($Final) { $complete = $lines.Count }
  $from = [int]$Seen[$Path]
  for ($i = $from; $i -lt $complete; $i++) { if ($lines[$i] -ne '') { Write-JobLog $Id $Level $lines[$i] } }
  if ($complete -gt $from) { $Seen[$Path] = $complete }
}

function Invoke-Logged([string]$Id, [string]$FilePath, [string]$Arguments, [string]$WorkDir, [int]$TimeoutSeconds) {
  # Runs a program as SYSTEM, logging its output as it comes; past the time limit the whole process tree is stopped.
  $out = Join-Path $Running "$Id.out.txt"
  $err = Join-Path $Running "$Id.err.txt"
  Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
  $p = Start-Process -FilePath $FilePath -ArgumentList $Arguments -WorkingDirectory $WorkDir -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -NoNewWindow
  $null = $p.Handle
  if ($TimeoutSeconds -le 0) { $TimeoutSeconds = 3600 }
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $seen = @{}
  $timedOut = $false
  while (-not $p.HasExited) {
    Read-NewLines $Id $out 'info' $seen $false
    Read-NewLines $Id $err 'error' $seen $false
    if ((Get-Date) -gt $deadline) {
      $timedOut = $true
      & taskkill.exe /T /F /PID $p.Id 2>&1 | Out-Null
      break
    }
    Start-Sleep -Seconds 2
  }
  $p.WaitForExit()
  Read-NewLines $Id $out 'info' $seen $true
  Read-NewLines $Id $err 'error' $seen $true
  Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
  $code = -1
  if (-not $timedOut) { $code = $p.ExitCode }
  return [ordered]@{ exitCode = $code; timedOut = $timedOut }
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

function Split-Parameters($Job, [string]$JobFile) {
  # Parameter values leave the job file before anything runs: they go to a file the
  # script's wrapper reads and deletes, and secret ones are hidden in every log line.
  $pf = Join-Path $Running "$($Job.id).params.json"
  $values = $null
  if ($Job.payload -and $Job.payload.parameters -and ($Job.payload.parameters -isnot [array])) {
    $values = $Job.payload.parameters
    $values | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $pf -Encoding UTF8
    $Job.payload.parameters = @($values.PSObject.Properties | ForEach-Object { $_.Name })
    $Job | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $JobFile -Encoding UTF8
  } elseif (Test-Path -LiteralPath $pf) {
    $values = Get-Content -Raw -LiteralPath $pf | ConvertFrom-Json
  }
  if ($values -and $Job.payload.secretNames) {
    foreach ($n in @($Job.payload.secretNames)) { $v = [string]$values.$n; if ($v.Length -ge 4) { $script:Redact += $v } }
  }
}

function Invoke-ScriptJob($Job) {
  $id = $Job.id
  $work = Join-Path $Running "$id.work"
  $script = Join-Path $Running "$id.ps1"
  $wrap = Join-Path $Running "$id.wrap.ps1"
  $pf = Join-Path $Running "$id.params.json"
  try {
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    Set-Content -LiteralPath $script -Value $Job.payload.script -Encoding UTF8
    # Named parameters by splatting, read from a file and deleted: never on a command line.
    $wrapper = @(
      '$ErrorActionPreference = ''Stop'''
      '$p = @{}'
      "`$f = '$($pf.Replace("'", "''"))'"
      'if (Test-Path -LiteralPath $f) { $j = Get-Content -Raw -LiteralPath $f | ConvertFrom-Json; Remove-Item -LiteralPath $f -Force; foreach ($k in $j.PSObject.Properties) { $p[$k.Name] = [string]$k.Value } }'
      "& '$($script.Replace("'", "''"))' @p"
      'exit $LASTEXITCODE'
    ) -join "`r`n"
    Set-Content -LiteralPath $wrap -Value $wrapper -Encoding UTF8
    Write-Status $id 'running' 'script'
    $timeout = [int]$Job.timeoutSeconds
    $r = Invoke-Logged $id "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$wrap`"" $work $timeout
    if ($r.timedOut) { return [ordered]@{ exitCode = -1; rebootRequired = $false; timedOut = $true; summary = "Did not finish within $timeout s and was stopped" } }
    return [ordered]@{ exitCode = $r.exitCode; rebootRequired = $false; summary = "exit $($r.exitCode)" }
  } finally {
    Remove-Item -LiteralPath $script, $wrap, $pf -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Test-Detection([string]$Id, $Rule) {
  # file, registry (read only) or command (the owner's PowerShell; exit code compared).
  switch ($Rule.kind) {
    'file' {
      $ok = [bool](Test-Path -LiteralPath $Rule.path)
      return [ordered]@{ installed = $ok; detail = $(if ($ok) { "$($Rule.path) exists" } else { "$($Rule.path) does not exist" }) }
    }
    'registry' {
      $k = $Rule.key -replace '^(HKEY_LOCAL_MACHINE|HKLM:?)\\', 'HKLM:\'
      $exists = Test-Path -LiteralPath $k
      $val = $null
      if ($exists -and $Rule.value) { try { $val = [string](Get-ItemPropertyValue -LiteralPath $k -Name $Rule.value -ErrorAction Stop) } catch { $exists = $false } }
      $ok = $exists -and (-not $Rule.equals -or $val -eq $Rule.equals)
      return [ordered]@{ installed = $ok; detail = "$($Rule.key)$(if ($Rule.value) { " value $($Rule.value)" }) $(if (-not $exists) { 'does not exist' } elseif ($Rule.equals) { "is '$val'" } else { 'exists' })" }
    }
    'command' {
      $f = Join-Path $Running "$Id.detect.ps1"
      try {
        Set-Content -LiteralPath $f -Value $Rule.command -Encoding UTF8
        $r = Invoke-Logged "$Id" "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$f`"" $Running 300
      } finally { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
      $ok = ($r.exitCode -eq [int]$Rule.expectExit)
      return [ordered]@{ installed = $ok; detail = "the detection command exited $($r.exitCode) ($(if ($ok) { 'installed' } else { 'not installed' }) when $($Rule.expectExit))" }
    }
    default { throw "Unknown detection rule: $($Rule.kind)" }
  }
}

function Invoke-DetectJob($Job) {
  $d = Test-Detection $Job.id $Job.payload.detection
  Write-JobLog $Job.id 'info' "Detection: $($d.detail)"
  return [ordered]@{ exitCode = 0; rebootRequired = $false; detected = $d.installed; detail = $d.detail; summary = $d.detail }
}

function Invoke-ZipJob($Job, [string]$Op) {
  $id = $Job.id
  $zip = Join-Path $Inbox $Job.attachment.name
  $work = Join-Path $Running "$id.work"
  try {
    $rule = $Job.payload.detection
    if ($rule) {
      $before = Test-Detection $id $rule
      Write-JobLog $id 'info' "Before: $($before.detail)"
      if (($Op -eq 'install' -and $before.installed) -or ($Op -eq 'uninstall' -and -not $before.installed)) {
        return [ordered]@{ exitCode = 0; rebootRequired = $false; unchanged = $true; detected = $before.installed; detail = $before.detail; summary = "Nothing to do: $($before.detail)" }
      }
    }
    $n = Expand-PackageSafely $zip $work
    Write-JobLog $id 'info' "Extracted $n file(s) from $($Job.attachment.name) to $work"
    $cmd = $(if ($Op -eq 'install') { $Job.payload.installCommand } else { $Job.payload.uninstallCommand })
    if (-not $cmd) { throw "No $Op command was given for this package" }
    Write-Status $id 'running' "$Op"
    Write-JobLog $id 'info' "Running as SYSTEM in $($work): $cmd"
    $timeout = [int]$Job.timeoutSeconds
    $r = Invoke-Logged $id "$env:SystemRoot\System32\cmd.exe" "/d /s /c `"$cmd`"" $work $timeout
    if ($r.timedOut) { return [ordered]@{ exitCode = -1; rebootRequired = $false; timedOut = $true; summary = "Did not finish within $timeout s and was stopped" } }
    $result = [ordered]@{ exitCode = $r.exitCode; rebootRequired = ($r.exitCode -eq 3010); summary = "$Op command exited $($r.exitCode)" }
    if ($rule) {
      $after = Test-Detection $id $rule
      Write-JobLog $id 'info' "After: $($after.detail)"
      $result.detected = $after.installed
      $result.detail = $after.detail
    }
    return $result
  } finally {
    # Cleaned up also when it failed.
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-WingetJob($Job) {
  $id = $Job.id
  $w = Resolve-Winget
  if (-not $w.path) { throw "winget was not found: $($w.error). Install App Installer for all users, or use a zip package instead." }
  Write-JobLog $id 'info' "winget: $($w.path) ($($w.source))"
  $deps = @(Add-WingetDependencies $w.path)
  if ($deps.Count) { Write-JobLog $id 'info' "Its framework packages on PATH: $(($deps | ForEach-Object { Split-Path -Leaf $_ }) -join ', ')" }
  $pkg = [string]$Job.payload.id
  $ver = [string]$Job.payload.version
  $op = [string]$Job.payload.op
  if ($pkg -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$') { throw "'$pkg' is not a winget package id" }
  if ($ver -and $ver -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$') { throw "'$ver' is not a version" }
  $timeout = [int]$Job.timeoutSeconds
  $common = '--accept-source-agreements --disable-interactivity'
  # Already there? winget list exits 0 when the id is installed.
  $list = Invoke-Logged "$id" $w.path "list --id `"$pkg`" --exact $common" $Running 300
  $installed = ($list.exitCode -eq 0)
  if (($op -eq 'install') -and $installed -and -not $ver) { return [ordered]@{ exitCode = 0; rebootRequired = $false; unchanged = $true; detected = $true; detail = "$pkg is installed"; summary = "Nothing to do: $pkg is installed" } }
  if (($op -eq 'uninstall') -and -not $installed) { return [ordered]@{ exitCode = 0; rebootRequired = $false; unchanged = $true; detected = $false; detail = "$pkg is not installed"; summary = "Nothing to do: $pkg is not installed" } }
  if ($op -eq 'install') {
    $wargs = "install --id `"$pkg`" --exact --silent --scope machine --accept-package-agreements $common"
    if ($ver) { $wargs = "$wargs --version `"$ver`"" }
  } else {
    $wargs = "uninstall --id `"$pkg`" --exact --silent $common"
  }
  Write-Status $id 'running' "winget $op $pkg"
  Write-JobLog $id 'info' "Running as SYSTEM: winget $wargs"
  $r = Invoke-Logged $id $w.path $wargs $Running $timeout
  if ($r.timedOut) { return [ordered]@{ exitCode = -1; rebootRequired = $false; timedOut = $true; summary = "Did not finish within $timeout s and was stopped" } }
  # "Already installed" and "no newer version" are not failures (0x8A150061, 0x8A15002B).
  $code = $r.exitCode
  $unchanged = ($code -eq -1978335135 -or $code -eq -1978335189)
  if ($unchanged) { $code = 0 }
  $after = Invoke-Logged "$id" $w.path "list --id `"$pkg`" --exact $common" $Running 300
  return [ordered]@{ exitCode = $code; wingetExitCode = $r.exitCode; rebootRequired = $false; unchanged = $unchanged; detected = ($after.exitCode -eq 0); detail = "$pkg is $(if ($after.exitCode -eq 0) { 'installed' } else { 'not installed' })"; summary = "winget $op $pkg exited $($r.exitCode)" }
}

function Complete-Job([string]$Id, $Result, [string]$JobFile) {
  $Result.finishedAt = (Now)
  $Result.helperVersion = $Version
  $Result | ConvertTo-Json -Depth 6 | Set-Content -Path (Join-Path $Done "$Id.result.json") -Encoding UTF8
  Move-Item -Path $JobFile -Destination (Join-Path $Done "$Id.job.json") -Force
  Remove-Item (Join-Path $Running "$Id.status.json") -Force -ErrorAction SilentlyContinue
}

# Dot-sourced: functions only.
if ($MyInvocation.InvocationName -eq '.') { return }

# One runner at a time: an exclusive lock file.
try {
  $lockStream = [System.IO.File]::Open((Join-Path $Root 'runner.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
  exit 0
}

# Resume what a reboot interrupted, then take new work in the order it arrived.
$files = @(Get-ChildItem $Running -Filter '*.job.json' -ErrorAction SilentlyContinue | ForEach-Object { @{ file = $_; resumed = $true } }) +
         @(Get-ChildItem $Inbox -Filter '*.job.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc | ForEach-Object { @{ file = $_; resumed = $false } })
foreach ($entry in $files) {
  $f = $entry.file
  $job = Get-Content $f.FullName -Raw | ConvertFrom-Json
  $jobFile = Join-Path $Running $f.Name
  if ($f.DirectoryName -ne $Running) { Move-Item $f.FullName $jobFile -Force }
  $id = $job.id
  $script:Redact = @()
  # Only Windows Update is safe to start again after a restart; a script or an install that
  # was interrupted is not run twice: it is reported, and the app's safety chain decides.
  if ($entry.resumed -and $job.type -ne 'windows-update') {
    Split-Parameters $job $jobFile
    Remove-Item -LiteralPath (Join-Path $Running "$id.params.json") -Force -ErrorAction SilentlyContinue
    Write-JobLog $id 'error' 'The machine restarted while this job ran; it is not run again'
    Complete-Job $id ([ordered]@{ state = 'failed'; exitCode = -1; rebootRequired = $false; summary = 'Interrupted by a restart of the machine; not run again' }) $jobFile
    continue
  }
  Write-JobLog $id 'info' "Job $($job.type) started by helper $Version"
  try {
    Split-Parameters $job $jobFile
    if ($job.attachment) {
      $hash = Test-Attachment (Join-Path $Inbox $job.attachment.name) $job.attachment.sha256
      Write-JobLog $id 'info' "Attachment $($job.attachment.name) verified (SHA-256 $hash)"
    }
    switch ($job.type) {
      'windows-update' { $result = Invoke-WindowsUpdate $job }
      'script' { $result = Invoke-ScriptJob $job }
      'detect' { $result = Invoke-DetectJob $job }
      'install-zip' { $result = Invoke-ZipJob $job 'install' }
      'uninstall-zip' { $result = Invoke-ZipJob $job 'uninstall' }
      'winget' { $result = Invoke-WingetJob $job }
      default { throw "Unknown job type: $($job.type)" }
    }
    $expected = @($job.expectedExitCodes); if ($expected.Count -eq 0) { $expected = @(0) }
    $result.state = $(if (-not $result.timedOut -and ($expected -contains $result.exitCode)) { 'succeeded' } else { 'failed' })
  } catch {
    Write-JobLog $id 'error' $_.Exception.Message
    $result = [ordered]@{ state = 'failed'; exitCode = -1; rebootRequired = $false; summary = (Protect-Text $_.Exception.Message) }
    # A zip that failed its checksum is removed too.
    if ($job.attachment) { Remove-Item -LiteralPath (Join-Path $Inbox $job.attachment.name) -Force -ErrorAction SilentlyContinue }
  } finally {
    Remove-Item -LiteralPath (Join-Path $Running "$id.params.json") -Force -ErrorAction SilentlyContinue
  }
  Write-JobLog $id 'info' "Job finished: $($result.state) ($($result.summary))"
  Complete-Job $id $result $jobFile
  $script:Redact = @()
}

# Prune old logs and results.
$days = 30
try { $days = [int](Get-Content (Join-Path $Root 'bin\PRUNE_DAYS') -ErrorAction Stop | Select-Object -First 1) } catch {}
$cutoff = (Get-Date).AddDays(-$days)
Get-ChildItem $Logs, $Done -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $cutoff } | Remove-Item -Force -ErrorAction SilentlyContinue
$lockStream.Close()
