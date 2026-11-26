# Writes docs/competition/token-usage.md and token-usage.csv from Claude Code's
# own session logs on this workstation. Reads only; changes nothing but those two files.
#
#   pwsh scripts/token-usage.ps1            (or: powershell -File scripts\token-usage.ps1)
#
# A session is counted when its log mentions the repository folder name. A subagent's
# log (<project>/<session id>/subagents/agent-*.jsonl) is counted when its parent
# session is counted, or when it mentions the name itself. Each model reply is counted
# once (by message id), across all files. Cost is not calculated here: use
# "npx ccusage@latest session" for list prices; its totals per session include the
# session's subagents, like the "with subagents" table below.
param(
  [string]$Match = 'Liminal-homelab',
  [datetime]$From = '2026-11-20',
  [datetime]$Until = [datetime]::MaxValue,
  [string]$LogRoot = (Join-Path $env:USERPROFILE '.claude\projects'),
  [string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'docs\competition')
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $LogRoot)) { throw "No Claude Code logs at $LogRoot" }
if (-not (Test-Path -LiteralPath $OutDir))  { throw "Missing folder $OutDir" }

$sv = [cultureinfo]'sv-SE'
function Num([long]$n) { $n.ToString('N0', $sv).Replace([string][char]0x00A0, ' ').Replace([string][char]0x202F, ' ') }
function Short([string]$id) { $id.Substring(0, [Math]::Min(8, $id.Length)) }
function Mentions([string]$path) { @(Select-String -LiteralPath $path -Pattern $Match -SimpleMatch -List).Count -gt 0 }

# Every log file, with the session it belongs to: a session's own log is
# <project>/<id>.jsonl; everything below <project>/<id>/ belongs to session <id>.
$logs = @()
foreach ($proj in Get-ChildItem -LiteralPath $LogRoot -Directory) {
  foreach ($f in Get-ChildItem -LiteralPath $proj.FullName -Filter *.jsonl -File) {
    $logs += [pscustomobject]@{ File = $f; Parent = $null; Root = $f.BaseName }
    $sub = Join-Path $proj.FullName $f.BaseName
    if (Test-Path -LiteralPath $sub -PathType Container) {
      foreach ($a in Get-ChildItem -LiteralPath $sub -Filter *.jsonl -File -Recurse | Sort-Object FullName) {
        $logs += [pscustomobject]@{ File = $a; Parent = $f.BaseName; Root = $f.BaseName }
      }
    }
  }
  # A session folder whose own log is gone: its files count only if they mention the name.
  foreach ($d in Get-ChildItem -LiteralPath $proj.FullName -Directory) {
    if (Test-Path -LiteralPath (Join-Path $proj.FullName "$($d.Name).jsonl")) { continue }
    foreach ($a in Get-ChildItem -LiteralPath $d.FullName -Filter *.jsonl -File -Recurse | Sort-Object FullName) {
      $logs += [pscustomobject]@{ File = $a; Parent = $d.Name; Root = $d.Name }
    }
  }
}

$seen = @{}; $days = @{}; $sessions = @(); $counted = @{}
foreach ($l in $logs) {
  $file = $l.File
  if ($l.Parent) {
    if (-not ($counted.ContainsKey($l.Parent) -or (Mentions $file.FullName))) { continue }
  } else {
    if (-not (Mentions $file.FullName)) { continue }
    $counted[$l.Root] = 1
  }
  $what = ''
  $meta = [System.IO.Path]::ChangeExtension($file.FullName, '.meta.json')
  if ($l.Parent -and (Test-Path -LiteralPath $meta)) {
    try { $what = [string](Get-Content -LiteralPath $meta -Raw | ConvertFrom-Json).description } catch { $what = '' }
  }
  $s = [pscustomobject]@{
    Session = $(if ($l.Parent) { $file.BaseName } else { Short $file.BaseName })
    Huvudsession = $(if ($l.Parent) { Short $l.Parent } else { '' })
    Rot = Short $l.Root; Uppgift = $what
    Start = $null; Slut = $null; Modell = ''; Svar = 0; Input = [long]0; Output = [long]0; CacheSkriv = [long]0; CacheLas = [long]0 }
  foreach ($line in [System.IO.File]::ReadLines($file.FullName)) {
    try { $o = $line | ConvertFrom-Json } catch { continue }
    if (-not $o.timestamp) { continue }
    $t = ([datetime]$o.timestamp).ToLocalTime()
    if ($t -lt $From -or $t -gt $Until) { continue }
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

# A session's subagents come right after it, oldest first.
$order = @{}
foreach ($s in $sessions | Where-Object { -not $_.Huvudsession } | Sort-Object Start) { $order[$s.Rot] = $order.Count }
$sessions = $sessions | Sort-Object @{ e = { if ($order.ContainsKey($_.Rot)) { $order[$_.Rot] } else { 1e6 } } }, @{ e = { [bool]$_.Huvudsession } }, Start
$rows     = $days.Values | Sort-Object Dag
$tot = [pscustomobject]@{ Input = [long]0; Output = [long]0; CacheSkriv = [long]0; CacheLas = [long]0 }
foreach ($r in $rows) { $tot.Input += $r.Input; $tot.Output += $r.Output; $tot.CacheSkriv += $r.CacheSkriv; $tot.CacheLas += $r.CacheLas }
$sum = { param($x) $x.Input + $x.Output + $x.CacheSkriv + $x.CacheLas }

# Per session with its subagents, as ccusage counts a session.
$roots = [ordered]@{}
foreach ($s in $sessions) {
  if (-not $roots.Contains($s.Rot)) {
    $roots[$s.Rot] = [pscustomobject]@{ Session = $s.Rot; Underagenter = 0; Start = $s.Start; Slut = $s.Slut; Svar = 0; Input = [long]0; Output = [long]0; CacheSkriv = [long]0; CacheLas = [long]0 }
  }
  $r = $roots[$s.Rot]
  if ($s.Huvudsession) { $r.Underagenter++ }
  if ($s.Start -lt $r.Start) { $r.Start = $s.Start }
  if ($s.Slut -gt $r.Slut) { $r.Slut = $s.Slut }
  $r.Svar += $s.Svar; $r.Input += $s.Input; $r.Output += $s.Output; $r.CacheSkriv += $s.CacheSkriv; $r.CacheLas += $s.CacheLas
}

$md = @()
$md += '# Tokenanvändning, uppmätt'
$md += ''
$md += "Den här filen skrivs av ``scripts/token-usage.ps1`` och ska inte redigeras för hand."
$md += "Senast skapad: $((Get-Date).ToString('yyyy-MM-dd HH:mm')). Källa: Claude Codes egna sessionsloggar på"
$md += "arbetsstationen. Räknat från $($From.ToString('yyyy-MM-dd')), för sessioner som nämner ``$Match``,"
$md += 'och för underagenter (subagents) som de sessionerna startade. Varje svar från modellen räknas'
$md += 'en gång. Planering i chatt utanför Claude Code ingår inte.'
$md += ''
$md += '## Per session och underagent'
$md += ''
$md += 'En underagents namn är hela namnet på dess loggfil; kolumnen Huvudsession säger vilken session'
$md += 'som startade den.'
$md += ''
$md += '| Session | Huvudsession | Uppgift | Start | Slut | Modell | Svar | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |'
$md += '| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'
foreach ($s in $sessions) {
  $parent = $(if ($s.Huvudsession) { "``$($s.Huvudsession)``" } else { '' })
  $md += "| ``$($s.Session)`` | $parent | $($s.Uppgift.Replace('|', '/')) | $($s.Start.ToString('yyyy-MM-dd HH:mm')) | $($s.Slut.ToString('yyyy-MM-dd HH:mm')) | $($s.Modell) | $(Num $s.Svar) | $(Num $s.Input) | $(Num $s.Output) | $(Num $s.CacheSkriv) | $(Num $s.CacheLas) | $(Num (& $sum $s)) |"
}
$md += ''
$md += '## Per session med dess underagenter'
$md += ''
$md += 'Så räknar ccusage en session; summan ska stämma med `npx ccusage@latest session` på token när.'
$md += ''
$md += '| Session | Underagenter | Start | Slut | Svar | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |'
$md += '| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'
foreach ($r in $roots.Values) {
  $md += "| ``$($r.Session)`` | $($r.Underagenter) | $($r.Start.ToString('yyyy-MM-dd HH:mm')) | $($r.Slut.ToString('yyyy-MM-dd HH:mm')) | $(Num $r.Svar) | $(Num $r.Input) | $(Num $r.Output) | $(Num $r.CacheSkriv) | $(Num $r.CacheLas) | $(Num (& $sum $r)) |"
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
[System.IO.File]::WriteAllLines((Join-Path $OutDir 'token-usage.md'), $md, $utf8)
$csv = $sessions | Select-Object Session, Huvudsession, Uppgift,
  @{ n = 'Start'; e = { $_.Start.ToString('yyyy-MM-dd HH:mm') } },
  @{ n = 'Slut';  e = { $_.Slut.ToString('yyyy-MM-dd HH:mm') } },
  Modell, Svar, Input, Output, CacheSkriv, CacheLas,
  @{ n = 'Totalt'; e = { & $sum $_ } } | ConvertTo-Csv -NoTypeInformation -WarningAction SilentlyContinue
[System.IO.File]::WriteAllLines((Join-Path $OutDir 'token-usage.csv'), $csv, $utf8)

$sessions | Format-Table Session, Huvudsession, Start, Svar, Input, Output, CacheSkriv, CacheLas -AutoSize
$roots.Values | Format-Table Session, Underagenter, Svar, @{ n = 'Totalt'; e = { & $sum $_ } } -AutoSize
"Total: $(& $sum $tot)"
"Wrote token-usage.md and token-usage.csv to $OutDir"
