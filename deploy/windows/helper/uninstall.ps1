# Removes the Windows job runner (helper): the scheduled task and its folder,
# including logs. Run as an administrator.
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1
$ErrorActionPreference = 'Stop'
$Root = Join-Path $env:ProgramData 'LiminalHelper'
Unregister-ScheduledTask -TaskName 'LiminalHelper' -TaskPath '\Liminal\' -Confirm:$false -ErrorAction SilentlyContinue
if (Test-Path $Root) { Remove-Item -Recurse -Force $Root }
Write-Output 'removed'
