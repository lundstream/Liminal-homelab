# Stops every dev process of this repository: the tsx watchers (which outlive a
# killed server and respawn it on file changes), their children, and whatever
# listens on the dev ports. Run from the repo root: pwsh scripts/dev-stop.ps1
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$watchers = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*$repo*" -and $_.CommandLine -match 'tsx' -and $_.CommandLine -match 'watch' }
$ids = @($watchers | ForEach-Object { $_.ProcessId })
$children = Get-CimInstance Win32_Process | Where-Object { $ids -contains $_.ParentProcessId }
foreach ($p in @($children) + @($watchers)) { if ($p) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } }
Get-NetTCPConnection -State Listen -LocalPort 3400, 5400 -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
Write-Output "stopped $($ids.Count) watcher(s)"
