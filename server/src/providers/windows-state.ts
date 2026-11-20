// Windows state through the Windows Update Agent API (searching works from a
// remote session; only installing does not). Also reboot pending, last
// successful install, OS build and uptime.
import type { PendingUpdate, TargetState } from './types';
import { emitJson } from '../transport/powershell';
import { lifecycleFor, windowsServerProduct } from '../lib/eol';

export const WINDOWS_STATE_SCRIPT = `
$os = Get-CimInstance Win32_OperatingSystem
$ubr = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -ErrorAction SilentlyContinue).UBR
$rebootKeys = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired',
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'
)
$rebootPending = [bool]($rebootKeys | Where-Object { Test-Path $_ })
try { if ((New-Object -ComObject Microsoft.Update.SystemInfo).RebootRequired) { $rebootPending = $true } } catch {}
$lastInstall = $null
try { $lastInstall = (New-Object -ComObject Microsoft.Update.AutoUpdate).Results.LastInstallationSuccessDate } catch {}
$updates = @()
$searchError = $null
try {
  $session = New-Object -ComObject Microsoft.Update.Session
  $searcher = $session.CreateUpdateSearcher()
  $result = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
  foreach ($u in $result.Updates) {
    $cats = @($u.Categories | ForEach-Object { $_.Name })
    $updates += [ordered]@{
      title = $u.Title
      kb = @($u.KBArticleIDs | ForEach-Object { "KB$_" })
      severity = $u.MsrcSeverity
      categories = $cats
      cves = @($u.CveIDs | ForEach-Object { $_ })
      rebootBehavior = [int]$u.InstallationBehavior.RebootBehavior
      released = $(if ($u.LastDeploymentChangeTime) { $u.LastDeploymentChangeTime.ToString('o') } else { $null })
    }
  }
} catch { $searchError = $_.Exception.Message }
$r = [ordered]@{
  caption = $os.Caption
  version = $os.Version
  build = [int]$os.BuildNumber
  ubr = $ubr
  productType = [int]$os.ProductType
  uptimeSeconds = [int]((Get-Date) - $os.LastBootUpTime).TotalSeconds
  rebootPending = $rebootPending
  lastInstall = $(if ($lastInstall) { ([datetime]$lastInstall).ToString('o') } else { $null })
  updates = $updates
  searchError = $searchError
}
${emitJson('$r')}
`;

export interface WindowsStateRaw {
  caption: string;
  version: string;
  build: number;
  ubr: number | null;
  productType: number;
  uptimeSeconds: number;
  rebootPending: boolean;
  lastInstall: string | null;
  updates: Array<{ title: string; kb: string[]; severity: string | null; categories: string[]; cves: string[]; rebootBehavior: number; released: string | null }> | null;
  searchError: string | null;
}

const asArray = <T>(v: T[] | T | null | undefined): T[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

export function buildWindowsState(raw: WindowsStateRaw, now: Date): TargetState {
  const warnings: string[] = [];
  if (raw.searchError) warnings.push(`Windows Update search failed: ${raw.searchError}`);
  const updates: PendingUpdate[] = asArray(raw.updates).map((u) => {
    const categories = asArray(u.categories);
    const kb = asArray(u.kb);
    return {
      name: kb[0] ?? u.title,
      currentVersion: null,
      newVersion: kb[0] ?? null,
      security: categories.includes('Security Updates') || !!u.severity,
      severity: u.severity || null,
      advisories: kb,
      cves: asArray(u.cves),
      title: u.title,
    };
  });
  const server = raw.productType !== 1;
  const product = server ? windowsServerProduct(raw.build) : raw.build >= 22000 ? '11' : '10';
  const eol = product ? lifecycleFor(server ? 'windows-server' : 'windows-client', product, now) : null;
  return {
    collectedAt: now.toISOString(),
    reachable: true,
    os: {
      name: raw.caption?.trim() ?? 'Windows',
      version: raw.version,
      id: 'windows',
      build: raw.ubr != null ? `${raw.build}.${raw.ubr}` : String(raw.build),
      kernel: null,
      eol,
    },
    packageManager: 'wua',
    pendingUpdates: updates,
    rebootRequired: !!raw.rebootPending,
    uptimeSeconds: raw.uptimeSeconds,
    lastInstallAt: raw.lastInstall,
    warnings,
  };
}
