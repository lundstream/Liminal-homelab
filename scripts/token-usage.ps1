# Writes docs/competition/token-usage.md and token-usage.csv from Claude Code's
# own session logs on this workstation. Reads only; changes nothing but those two files.
#
#   pwsh scripts/token-usage.ps1            (or: powershell -File scripts\token-usage.ps1)
#
# A session is counted when its log mentions the repository folder name. Each
# model reply is counted once (by message id). Cost is not calculated here:
# use "npx ccusage@latest session" for list prices.
param(
  [string]$Match = 'Liminal-homelab',
  [datetime]$From = '2026-11-20',
  [string]$LogRoot = (Join-Path $env:USERPROFILE '.claude\projects')
)
$ErrorActionPreference = 'Stop'
$repo   = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $repo 'docs\competition'
if (-not (Test-Path -LiteralPath $LogRoot)) { throw "No Claude Code logs at $LogRoot" }
if (-not (Test-Path -LiteralPath $outDir))  { throw "Missing folder $outDir" }

$sv = [cultureinfo]'sv-SE'
function Num([long]$n) { $n.ToString('N0', $sv).Replace([string][char]0x00A0, ' ').Replace([string][char]0x202F, ' ') }

$seen = @{}; $days = @{}; $sessions = @()
$files = Get-ChildItem -LiteralPath $LogRoot -Directory |
  ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Filter *.jsonl -Recurse }

foreach ($file in $files) {
  $hits = @(Select-String -LiteralPath $file.FullName -Pattern $Match -SimpleMatch).Count
  if ($hits -eq 0) { continue }
  $s = [pscustomobject]@{ Session = $file.BaseName.Substring(0, [Math]::Min(8, $file.BaseName.Length))
    Start = $null; Slut = $null; Modell = ''; Svar = 0; Input = [long]0; Output = [long]0; CacheSkriv = [long]0; CacheLas = [long]0 }
  foreach ($line in [System.IO.File]::ReadLines($file.FullName)) {
    try { $o = $line | ConvertFrom-Json } catch { continue }
    if (-not $o.timestamp) { continue }
    $t = ([datetime]$o.timestamp).ToLocalTime()
    if ($t -lt $From) { continue }
    $u = $o.message.usage; $id = $o.message.id
    if (-not $u -or -not $id -or $seen.ContainsKey($id)) { continue }
    $seen[$id] = 1
    if (-not $s.Start) { $s.Start = $t }
    $s.Slut = $t; $s.Svar++
    if ($o.message.model -and $o.message.model -ne '<synthetic>') { $s.Modell = $o.message.model }
    $d = $t.ToString('yyyy-MM-dd')
    if (-not $days[$d]) { $days[$d] = [pscustomobject]@{ Dag = $d; Input = [long]0; Output = [long]0; CacheSkriv = [long]0; CacheLas = [long]0 } }
    foreach ($x in $s, $days[$d]) {
      $x.Input      += [long]$u.input_tokens
      $x.Output     += [long]$u.output_tokens
      $x.CacheSkriv += [long]$u.cache_creation_input_tokens
      $x.CacheLas   += [long]$u.cache_read_input_tokens
    }
  }
  if ($s.Svar -gt 0) { $sessions += $s }
}
if (-not $sessions) { throw "No session since $($From.ToString('yyyy-MM-dd')) mentions '$Match'." }

$sessions = $sessions | Sort-Object Start
$rows     = $days.Values | Sort-Object Dag
$tot = [pscustomobject]@{ Input = [long]0; Output = [long]0; CacheSkriv = [long]0; CacheLas = [long]0 }
foreach ($r in $rows) { $tot.Input += $r.Input; $tot.Output += $r.Output; $tot.CacheSkriv += $r.CacheSkriv; $tot.CacheLas += $r.CacheLas }
$sum = { param($x) $x.Input + $x.Output + $x.CacheSkriv + $x.CacheLas }

$md = @()
$md += '# Tokenanvändning, uppmätt'
$md += ''
$md += "Den här filen skrivs av ``scripts/token-usage.ps1`` och ska inte redigeras för hand."
$md += "Senast skapad: $((Get-Date).ToString('yyyy-MM-dd HH:mm')). Källa: Claude Codes egna sessionsloggar på"
$md += "arbetsstationen. Räknat från $($From.ToString('yyyy-MM-dd')), för sessioner som nämner ``$Match``."
$md += 'Varje svar från modellen räknas en gång. Planering i chatt utanför Claude Code ingår inte.'
$md += ''
$md += '## Per session'
$md += ''
$md += '| Session | Start | Slut | Modell | Svar | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |'
$md += '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'
foreach ($s in $sessions) {
  $md += "| ``$($s.Session)`` | $($s.Start.ToString('yyyy-MM-dd HH:mm')) | $($s.Slut.ToString('yyyy-MM-dd HH:mm')) | $($s.Modell) | $(Num $s.Svar) | $(Num $s.Input) | $(Num $s.Output) | $(Num $s.CacheSkriv) | $(Num $s.CacheLas) | $(Num (& $sum $s)) |"
}
$md += ''
$md += '## Per dag'
$md += ''
$md += '| Dag | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |'
$md += '| --- | ---: | ---: | ---: | ---: | ---: |'
foreach ($r in $rows) {
  $md += "| $($r.Dag) | $(Num $r.Input) | $(Num $r.Output) | $(Num $r.CacheSkriv) | $(Num $r.CacheLas) | $(Num (& $sum $r)) |"
}
$md += "| **Totalt** | **$(Num $tot.Input)** | **$(Num $tot.Output)** | **$(Num $tot.CacheSkriv)** | **$(Num $tot.CacheLas)** | **$(Num (& $sum $tot))** |"
$md += ''
$md += "Nytt arbete (indata, utdata och skrivning till cache): $(Num ($tot.Input + $tot.Output + $tot.CacheSkriv)) token."
$md += 'Förklaringen av cacheläsningar finns i `tokens.md`.'

$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines((Join-Path $outDir 'token-usage.md'), $md, $utf8)
$csv = $sessions | Select-Object Session,
  @{ n = 'Start'; e = { $_.Start.ToString('yyyy-MM-dd HH:mm') } },
  @{ n = 'Slut';  e = { $_.Slut.ToString('yyyy-MM-dd HH:mm') } },
  Modell, Svar, Input, Output, CacheSkriv, CacheLas | ConvertTo-Csv -NoTypeInformation
[System.IO.File]::WriteAllLines((Join-Path $outDir 'token-usage.csv'), $csv, $utf8)

$sessions | Format-Table Session, Start, Slut, Svar, Input, Output, CacheSkriv, CacheLas -AutoSize
"Wrote docs/competition/token-usage.md and token-usage.csv"
