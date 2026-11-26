# Installs or updates the Windows job runner (helper). Run as an administrator,
# by hand, by GPO, or over SSH by the app. Idempotent.
#   powershell -ExecutionPolicy Bypass -File install.ps1
# Creates C:\ProgramData\LiminalHelper\{bin,inbox,running,done,logs}, allows only
# SYSTEM and Administrators in it, copies runner.ps1, and registers the on-demand
# scheduled task \Liminal\LiminalHelper running as SYSTEM (no time trigger).

$ErrorActionPreference = 'Stop'
$Root = Join-Path $env:ProgramData 'LiminalHelper'

# When the app installs over SSH it sets $RunnerContent and $HelperVersion first, in the same
# script block (its bootstrap runs the script in a child scope: no -Scope here, D-166).
if (-not (Get-Variable -Name RunnerContent -ErrorAction SilentlyContinue)) {
  $here = Split-Path -Parent $MyInvocation.MyCommand.Path
  $RunnerContent = Get-Content -Raw -Path (Join-Path $here 'runner.ps1')
  $HelperVersion = (Get-Content -Path (Join-Path $here 'VERSION') | Select-Object -First 1)
}

foreach ($d in 'bin', 'inbox', 'running', 'done', 'logs') {
  New-Item -ItemType Directory -Force -Path (Join-Path $Root $d) | Out-Null
}

# Only SYSTEM (S-1-5-18) and Administrators (S-1-5-32-544); SIDs work in every language.
# The inheritable grants go on the folder itself; everything below it is reset to inherit them.
# (A recursive /inheritance:r with these folder-only grants left the files of an earlier install
# with an empty access list, so an update could not overwrite runner.ps1: D-176.)
# BEGIN acl
# A leftover lock from an earlier runner is recreated, with these permissions, by the next one;
# one with an empty access list made every runner exit without a word (seen on the lab). A lock
# a runner holds right now cannot be removed, and need not be.
Remove-Item -LiteralPath (Join-Path $Root 'runner.lock') -Force -ErrorAction SilentlyContinue
& icacls.exe $Root /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Setting permissions on $Root failed ($LASTEXITCODE)" }
& icacls.exe (Join-Path $Root '*') /reset /T /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Resetting permissions below $Root failed ($LASTEXITCODE)" }
# END acl

Set-Content -Path (Join-Path $Root 'bin\runner.ps1') -Value $RunnerContent -Encoding UTF8
Set-Content -Path (Join-Path $Root 'bin\VERSION') -Value $HelperVersion -Encoding ASCII

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Root\bin\runner.ps1`""
$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 8) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName 'LiminalHelper' -TaskPath '\Liminal\' -Action $action -Principal $principal -Settings $settings -Description 'Runs jobs written by the homelab patching app. On demand only.' -Force | Out-Null

Write-Output "helper=$HelperVersion"
