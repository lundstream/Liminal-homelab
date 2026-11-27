// Windows state through the Windows Update Agent API (searching works from a
// remote session; only installing does not). Also reboot pending, last
// successful install, OS build and uptime, and (item 49) the installed programs.
import { MAX_INSTALLED, type InstalledList, type InstalledPackage, type PendingUpdate, type TargetState } from './types';
import { emitJson } from '../transport/powershell';
import { lifecycleFor, windowsServerProduct } from '../lib/eol';

/**
 * Item 49: the installed programs, from the uninstall entries in HKLM (64-bit and 32-bit views), read
 * only. Entries without a DisplayName, system components and updates of another entry are left out, as
 * Programs and Features leaves them out. Per-user entries (HKCU of each user) are not read; winget is
 * not asked (docs/inventory.md). Sets $installed and $installedError.
 */
export const WINDOWS_INSTALLED_SCRIPT = `
$installed = New-Object System.Collections.Generic.List[object]
$installedError = $null
try {
  $nativeArch = $(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } elseif ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' })
  $views = @(
    @{ key = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; arch = $nativeArch },
    @{ key = 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; arch = 'x86' }
  )
  foreach ($view in $views) {
    if (-not (Test-Path -LiteralPath $view.key)) { continue }
    foreach ($k in @(Get-ChildItem -LiteralPath $view.key -ErrorAction SilentlyContinue)) {
      if ($installed.Count -gt ${MAX_INSTALLED}) { break }
      $p = $null
      try { $p = Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction Stop } catch { continue }
      $name = ([string]$p.DisplayName).Trim()
      if (-not $name) { continue }
      if ([string]$p.SystemComponent -eq '1') { continue }
      if ([string]$p.ParentKeyName) { continue }
      $installed.Add([ordered]@{ name = $name; version = ([string]$p.DisplayVersion).Trim(); publisher = ([string]$p.Publisher).Trim(); installDate = ([string]$p.InstallDate).Trim(); arch = $view.arch })
    }
  }
} catch { $installedError = $_.Exception.Message }
`;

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
${WINDOWS_INSTALLED_SCRIPT}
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
  installed = $installed
  installedError = $installedError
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
  /** Item 49: the uninstall entries (absent from a script older than item 49). */
  installed?: Array<{ name: string; version: string | null; publisher: string | null; installDate: string | null; arch: string }> | null;
  installedError?: string | null;
}

const asArray = <T>(v: T[] | T | null | undefined): T[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** InstallDate is "YYYYMMDD" by convention; anything else is not trusted as a date. */
export function installDateOf(v: string | null | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec((v ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Item 49: the registry's uninstall entries as an installed list. The script already left out
 * entries without a DisplayName, with SystemComponent=1, and updates of another entry (ParentKeyName).
 */
export function parseWindowsInstalled(raw: Pick<WindowsStateRaw, 'installed' | 'installedError'>): InstalledList | null {
  if (raw.installed === undefined && raw.installedError === undefined) return null;
  if (raw.installedError) return { source: 'registry', packages: [], truncated: false, error: cut(String(raw.installedError), 300) };
  const seen = new Set<string>();
  const packages: InstalledPackage[] = [];
  for (const e of asArray(raw.installed)) {
    const name = String(e?.name ?? '').trim();
    if (!name) continue;
    const version = String(e.version ?? '').trim();
    const arch = String(e.arch ?? '').trim();
    const k = `${name}\u0000${arch}\u0000${version}`;
    if (seen.has(k)) continue;
    seen.add(k);
    packages.push({ name: cut(name, 200), version: cut(version, 120), arch: cut(arch, 32), publisher: e.publisher ? cut(String(e.publisher).trim(), 200) || null : null, installedOn: installDateOf(e.installDate) });
  }
  // An empty list can be true (Server Core with nothing added); the core never takes it as "all removed".
  return { source: 'registry', packages: packages.slice(0, MAX_INSTALLED), truncated: packages.length > MAX_INSTALLED, error: null };
}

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
  const installed = parseWindowsInstalled(raw);
  if (installed?.error) warnings.push(`The installed programs could not be read: ${installed.error}`);
  return {
    ...(installed ? { installed } : {}),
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
