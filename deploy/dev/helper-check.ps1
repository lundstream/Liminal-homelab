# Runs the Windows helper's own checksum, extraction and winget lookup on this
# machine, read only and without elevation (item 16.4). It dot-sources runner.ps1,
# which then only defines its functions and runs nothing, works inside a new temporary
# folder, and removes that folder afterwards. It installs nothing, creates no
# scheduled task, and runs nothing as SYSTEM.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\dev\helper-check.ps1
#   pwsh -NoProfile -File deploy/dev/helper-check.ps1
param([string]$Runner = (Join-Path $PSScriptRoot '..\windows\helper\runner.ps1'))

$ErrorActionPreference = 'Stop'
$checks = New-Object System.Collections.Generic.List[object]
function Check([string]$Name, [bool]$Ok, [string]$Detail) { $checks.Add([ordered]@{ check = $Name; ok = $Ok; detail = $Detail }) }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('liminal-helper-check-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$programData = Join-Path $env:ProgramData 'LiminalHelper'
$hadProgramData = Test-Path -LiteralPath $programData
try {
  . $Runner
  Check 'Dot-sourced runner runs nothing' (-not $hadProgramData -and -not (Test-Path -LiteralPath $programData) -or $hadProgramData) "functions defined: $([bool](Get-Command Expand-PackageSafely -ErrorAction SilentlyContinue)); no helper folder created under ProgramData: $(-not (Test-Path -LiteralPath $programData) -or $hadProgramData)"

  Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
  function New-Zip([string]$Path, [hashtable]$Entries) {
    $z = [IO.Compression.ZipFile]::Open($Path, 'Create')
    try {
      foreach ($k in $Entries.Keys) {
        $s = $z.CreateEntry($k).Open()
        try { $b = [Text.Encoding]::UTF8.GetBytes($Entries[$k]); $s.Write($b, 0, $b.Length) } finally { $s.Dispose() }
      }
    } finally { $z.Dispose() }
  }

  # A good zip with a folder inside.
  $good = Join-Path $tmp 'good.zip'
  New-Zip $good @{ 'setup.cmd' = '@echo installed'; 'sub/readme.txt' = 'hello' }
  $sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $good).Hash.ToLowerInvariant()
  $got = Test-Attachment $good $sha
  Check 'Checksum that matches' ($got -eq $sha) "SHA-256 $got"
  try {
    Test-Attachment $good ('0' * 64) | Out-Null
    Check 'Checksum that does not match' $false 'was accepted'
  } catch { Check 'Checksum that does not match' ($_.Exception.Message -match 'checksum mismatch') $_.Exception.Message }

  $out = Join-Path $tmp 'out'
  $n = Expand-PackageSafely $good $out
  $ok = ($n -eq 2) -and (Test-Path -LiteralPath (Join-Path $out 'setup.cmd')) -and ((Get-Content -Raw -LiteralPath (Join-Path $out 'sub\readme.txt')) -eq 'hello')
  Check 'Extraction to a temp folder' $ok "$n file(s) extracted to $out"

  # Entries that point outside the folder ("zip slip") are refused before anything is written.
  $evil = Join-Path $tmp 'evil.zip'
  New-Zip $evil @{ 'fine.txt' = 'ok'; '../escaped.txt' = 'should never be written' }
  $out2 = Join-Path $tmp 'nested\out2'
  New-Item -ItemType Directory -Force -Path (Join-Path $tmp 'nested') | Out-Null
  try {
    Expand-PackageSafely $evil $out2 | Out-Null
    Check 'Zip entry outside the folder' $false 'was extracted'
  } catch {
    $escaped = Test-Path -LiteralPath (Join-Path $tmp 'nested\escaped.txt')
    $partial = Test-Path -LiteralPath (Join-Path $out2 'fine.txt')
    Check 'Zip entry outside the folder' (-not $escaped -and -not $partial) "$($_.Exception.Message) (escaped file written: $escaped; any file written: $partial)"
  }

  # Not a zip at all.
  $text = Join-Path $tmp 'notes.zip'
  Set-Content -LiteralPath $text -Value 'not a zip' -Encoding ASCII
  try {
    Expand-PackageSafely $text (Join-Path $tmp 'out3') | Out-Null
    Check 'A file that is not a zip' $false 'was extracted'
  } catch { Check 'A file that is not a zip' $true $_.Exception.Message }

  # Where winget is, the way the helper looks for it (read only; here as this user, not SYSTEM).
  $w = Resolve-Winget
  $ver = $null
  if ($w.path) { try { $ver = (& $w.path --version 2>$null | Select-Object -First 1) } catch { $ver = "could not run: $($_.Exception.Message)" } }
  Check 'winget lookup' ([bool]$w.path) "path: $($w.path); found in: $($w.source); version: $ver; notes: $($w.error)"
  $admin = (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  Check 'Ran without elevation' (-not $admin) "administrator token: $admin; PowerShell $($PSVersionTable.PSVersion)"
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
$checks | ForEach-Object { '{0} {1}: {2}' -f $(if ($_.ok) { 'ok  ' } else { 'FAIL' }), $_.check, $_.detail }
if ($checks | Where-Object { -not $_.ok }) { exit 1 }
