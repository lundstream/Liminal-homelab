// Linux state over SSH: pending updates (apt or dnf), which are security
// updates, reboot required, OS version and end-of-life. One SSH command prints
// sections; pure parsers below turn them into TargetState (unit tested with
// fixture output).
import { MAX_INSTALLED, type InstalledList, type InstalledPackage, type OsInfo, type PendingUpdate, type TargetState } from './types';
import { lifecycleFor } from '../lib/eol';
import { compareVersions, newest } from '../lib/version';

export function linuxStateScript(refresh: boolean): string {
  return `
set +e
SUDO=""; [ "$(id -u)" != 0 ] && SUDO="sudo -n"
echo "##os"; cat /etc/os-release 2>/dev/null
echo "##hostname"; hostname
echo "##kernel"; uname -r
echo "##uptime"; cut -d' ' -f1 /proc/uptime
echo "##kernels"; ls -1 /boot 2>/dev/null | sed -n 's/^vmlinuz-//p'
echo "##reboot-file"; if [ -f /var/run/reboot-required ]; then echo yes; else echo no; fi
echo "##rootfs"; findmnt -n -o FSTYPE,SOURCE / 2>/dev/null
echo "##pve"; pveversion 2>/dev/null
if command -v apt-get >/dev/null 2>&1; then
  echo "##pm"; echo apt
  ${refresh ? 'echo "##refresh"; out=$($SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -qq 2>&1); rc=$?; echo "$out" | tail -n 20; echo "rc=$rc"' : ''}
  sim=$(LC_ALL=C apt-get -s -o Debug::NoLocking=1 dist-upgrade 2>&1)
  echo "##sim"; echo "$sim"
  # Item 47: the source package of each update, installed and candidate (read only).
  names=$(echo "$sim" | awk '/^Inst /{print $2}')
  echo "##installed-src"; [ -n "$names" ] && dpkg-query -W -f='\${Package}\\t\${Version}\\t\${source:Package}\\t\${source:Version}\\n' $names 2>/dev/null
  echo "##candidate-src"; [ -n "$names" ] && LC_ALL=C apt-cache show --no-all-versions $names 2>/dev/null | grep -E '^(Package|Version|Source):'
  echo "##candidates"; LC_ALL=C apt-cache policy pve-manager 2>/dev/null | sed -n 's/^ *\\(Installed\\|Candidate\\): /\\1=/p'
  # Item 49: what is installed, read from dpkg's database (read only, no root needed).
  echo "##installed-dpkg"; dpkg-query -W -f='\${db:Status-Abbrev}\\t\${Package}\\t\${Version}\\t\${Architecture}\\t\${source:Package}\\n' 2>&1; echo "rc=$?"
elif command -v dnf >/dev/null 2>&1; then
  echo "##pm"; echo dnf
  echo "##sim"; LC_ALL=C $SUDO dnf -q check-update ${refresh ? '--refresh' : ''} 2>&1; echo "rc=$?"
  echo "##security"; LC_ALL=C $SUDO dnf -q updateinfo list --security --available 2>&1
  echo "##needs-restarting"; $SUDO dnf -q needs-restarting -r >/dev/null 2>&1; echo "rc=$?"
  # Item 49: what is installed, read from the rpm database (read only, no root needed).
  echo "##installed-rpm"; rpm -qa --qf '%{NAME}\\t%|EPOCH?{%{EPOCH}:}:{}|%{VERSION}-%{RELEASE}\\t%{ARCH}\\t%{SOURCERPM}\\n' 2>&1; echo "rc=$?"
else
  echo "##pm"; echo none
fi
echo "##end"
`;
}

export function splitSections(out: string): Record<string, string> {
  const sections: Record<string, string> = {};
  let current = '';
  for (const line of out.split(/\r?\n/)) {
    const m = /^##([a-z-]+)$/.exec(line);
    if (m) {
      current = m[1];
      sections[current] = '';
    } else if (current) {
      sections[current] += line + '\n';
    }
  }
  return sections;
}

export function parseOsRelease(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

/** Parses `apt-get -s dist-upgrade`: every package that would be installed or upgraded. */
export function parseAptSimulation(text: string): PendingUpdate[] {
  const updates: PendingUpdate[] = [];
  for (const line of text.split('\n')) {
    // Inst libssl3t64 [3.5.1-1] (3.5.4-1~deb13u1 Debian-Security:13/stable-security [amd64])
    // Inst linux-image-6.12.57+deb13-amd64 (6.12.57-1 Debian-Security:13/stable-security [amd64])
    const m = /^Inst (\S+)(?: \[([^\]]+)\])? \((\S+) (.*?)(?: \[[^\]]*\])?\)/.exec(line);
    if (!m) continue;
    const [, name, current, next, origins] = m;
    updates.push({
      name,
      currentVersion: current ?? null,
      newVersion: next,
      security: /security/i.test(origins),
      severity: null,
      title: current ? null : 'new package pulled in by the upgrade',
    });
  }
  return updates;
}

/**
 * Item 47: the source package of each update. `installed` is dpkg-query's
 * "package\tversion\tsource\tsource version" lines; `candidate` the Package, Version and Source lines
 * of `apt-cache show --no-all-versions` (Source is "name" or "name (version)", or absent when it is the
 * package itself). The kernel's signed wrappers are tracked under their source, `linux`.
 */
export function parseAptSources(installed: string, candidate: string): Map<string, { name: string; version: string | null; currentVersion: string | null }> {
  const out = new Map<string, { name: string; version: string | null; currentVersion: string | null }>();
  const strip = (p: string) => p.replace(/:[a-z0-9-]+$/, '');
  const norm = (src: string) => (/^linux-signed(-[a-z0-9]+)?$/.test(src) ? 'linux' : src);
  // The signed kernel's own version is not the kernel's: Debian tracks `linux` by the binary's version.
  const signed = (src: string) => /^linux-signed(-[a-z0-9]+)?$/.test(src);
  const inst = new Map<string, { src: string; srcVersion: string; version: string }>();
  for (const line of installed.split('\n')) {
    const [pkg, ver, src, srcVersion] = line.split('\t');
    if (pkg && src) inst.set(strip(pkg), { src, srcVersion: signed(src) ? (ver ?? '').trim() : (srcVersion ?? '').trim(), version: (ver ?? '').trim() });
  }
  let pkg = '';
  let version = '';
  let source: string | null = null;
  const flush = () => {
    if (!pkg) return;
    const m = source ? /^(\S+)(?: \(([^)]+)\))?$/.exec(source.trim()) : null;
    const name = norm(m?.[1] ?? pkg);
    const i = inst.get(pkg);
    out.set(pkg, { name, version: (m && signed(m[1]) ? version : m?.[2] ?? version) || null, currentVersion: i && norm(i.src) === name ? i.srcVersion || null : null });
  };
  for (const line of candidate.split('\n')) {
    const m = /^(Package|Version|Source): (.*)$/.exec(line.trim());
    if (!m) continue;
    if (m[1] === 'Package') {
      flush();
      pkg = strip(m[2].trim());
      version = '';
      source = null;
    } else if (m[1] === 'Version') version = m[2].trim();
    else source = m[2];
  }
  flush();
  // Installed packages apt-cache did not describe keep what dpkg knows.
  for (const [p, i] of inst) {
    if (!out.has(p)) out.set(p, { name: norm(i.src), version: null, currentVersion: i.srcVersion || null });
  }
  return out;
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** The "rc=N" line a section ends with, and the lines before it. Null rc: the output was cut off. */
function sectionLines(text: string): { lines: string[]; rc: number | null } {
  const lines = text.split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const last = lines[lines.length - 1] ?? '';
  const m = /^rc=(\d+)$/.exec(last.trim());
  if (m) lines.pop();
  return { lines, rc: m ? Number(m[1]) : null };
}

function listResult(source: InstalledList['source'], packages: InstalledPackage[], noise: string[], rc: number | null, what: string): InstalledList {
  const seen = new Set<string>();
  const unique: InstalledPackage[] = [];
  for (const p of packages) {
    const k = `${p.name}\u0000${p.arch}\u0000${p.version}`;
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(p);
  }
  const truncated = rc === null || unique.length > MAX_INSTALLED;
  const kept = unique.slice(0, MAX_INSTALLED);
  let error: string | null = null;
  if (rc !== null && rc !== 0) error = `${what} exited with ${rc}${noise.length ? `: ${cut(noise.slice(0, 3).join(' '), 300)}` : ''}`;
  // Every Debian or RHEL system has packages: an empty list is a failure, never "everything was removed".
  else if (!kept.length) error = `${what} listed nothing${noise.length ? `: ${cut(noise.slice(0, 3).join(' '), 300)}` : ''}`;
  return { source, packages: error ? [] : kept, truncated: error ? false : truncated, error };
}

/**
 * Item 49: dpkg-query's "status\tpackage\tversion\tarchitecture\tsource" lines, then "rc=N". Status
 * is dpkg's three-letter abbreviation ("ii "); packages that are not installed ("un") or only have
 * their configuration files left ("rc") are not installed.
 */
export function parseDpkgInstalled(text: string): InstalledList {
  const { lines, rc } = sectionLines(text);
  const packages: InstalledPackage[] = [];
  const noise: string[] = [];
  for (const line of lines) {
    const f = line.split('\t');
    if (f.length < 4 || !/^[a-z][a-zA-Z]/.test(f[0])) {
      if (line.trim()) noise.push(line.trim());
      continue;
    }
    const status = f[0][1];
    if (status === 'n' || status === 'c') continue;
    const name = f[1].trim();
    if (!name) continue;
    const source = (f[4] ?? '').trim().replace(/ \(.*\)$/, '');
    packages.push({ name: cut(name, 200), version: cut(f[2].trim(), 120), arch: cut(f[3].trim(), 32), source: source && source !== name ? cut(source, 200) : null });
  }
  return listResult('dpkg', packages, noise, rc, 'dpkg-query');
}

/** Item 49: `rpm -qa` lines "name\t[epoch:]version-release\tarch\tsource rpm", then "rc=N". */
export function parseRpmInstalled(text: string): InstalledList {
  const { lines, rc } = sectionLines(text);
  const packages: InstalledPackage[] = [];
  const noise: string[] = [];
  for (const line of lines) {
    const f = line.split('\t');
    if (f.length < 3 || !f[0].trim() || /\s/.test(f[0].trim())) {
      if (line.trim()) noise.push(line.trim());
      continue;
    }
    const name = f[0].trim();
    const arch = f[2].trim() === '(none)' ? '' : f[2].trim();
    // openssl-3.2.2-6.el9_5.src.rpm -> openssl
    const srpm = (f[3] ?? '').trim();
    const source = /^(.+)-[^-]+-[^-]+\.(?:no)?src\.rpm$/.exec(srpm)?.[1] ?? null;
    packages.push({ name: cut(name, 200), version: cut(f[1].trim(), 120), arch: cut(arch, 32), source: source && source !== name ? cut(source, 200) : null });
  }
  return listResult('rpm', packages, noise, rc, 'rpm -qa');
}

/** Packages that a dist-upgrade would remove (used to protect the running kernel). */
export function parseAptRemovals(text: string): string[] {
  return text.split('\n').map((l) => /^Remv (\S+)/.exec(l)?.[1]).filter((x): x is string => !!x);
}

/** Parses `dnf check-update` plus `dnf updateinfo list --security`. */
export function parseDnf(checkUpdate: string, security: string): PendingUpdate[] {
  const sec = new Map<string, { advisory: string; severity: string }>();
  for (const line of security.split('\n')) {
    // RHSA-2026:1234 Important/Sec. openssl-libs-1:3.2.2-6.el9_5.x86_64
    const m = /^(\S+)\s+(\S+?)\/Sec\.\s+(\S+)$/.exec(line.trim());
    if (!m) continue;
    const nevra = m[3];
    const name = nevra.replace(/-(\d+:)?[^-]+-[^-]+\.[^.]+$/, '');
    sec.set(name, { advisory: m[1], severity: m[2] });
  }
  const updates: PendingUpdate[] = [];
  for (const line of checkUpdate.split('\n')) {
    // openssl-libs.x86_64   1:3.2.2-6.el9_5   baseos
    const m = /^(\S+)\.(\w+)\s+(\S+)\s+(\S+)\s*$/.exec(line.trim());
    if (!m || line.startsWith('Last metadata') || line.startsWith('rc=')) continue;
    const name = m[1];
    const s = sec.get(name);
    updates.push({
      name,
      currentVersion: null,
      newVersion: m[3],
      security: !!s,
      severity: s?.severity ?? null,
      advisories: s ? [s.advisory] : [],
    });
  }
  return updates;
}

function kernelFromPackage(name: string): string | null {
  // linux-image-6.12.57+deb13-amd64, proxmox-kernel-6.14.11-4-pve-signed
  const m = /^(?:linux-image-|proxmox-kernel-)(\d[^ ]*?)(?:-signed)?$/.exec(name);
  return m ? m[1] : null;
}

export interface LinuxStateExtra {
  hostname: string;
  runningKernel: string;
  newestKernel: string | null;
  rootFs: { type: string; source: string } | null;
  pveVersion: string | null;
  pveCandidate: { installed: string | null; candidate: string | null } | null;
  removals: string[];
  refreshError: string | null;
}

export function buildLinuxState(raw: string, now: Date): { state: TargetState; extra: LinuxStateExtra } {
  const s = splitSections(raw);
  const osr = parseOsRelease(s.os ?? '');
  const running = (s.kernel ?? '').trim();
  const installedKernels = (s.kernels ?? '').split('\n').map((k) => k.trim()).filter(Boolean);
  const pm = (s.pm ?? '').trim() as 'apt' | 'dnf' | 'none';
  const warnings: string[] = [];

  let updates: PendingUpdate[] = [];
  let removals: string[] = [];
  let dnfReboot: boolean | null = null;
  if (pm === 'apt') {
    updates = parseAptSimulation(s.sim ?? '');
    removals = parseAptRemovals(s.sim ?? '');
    if (s['installed-src'] !== undefined || s['candidate-src'] !== undefined) {
      const src = parseAptSources(s['installed-src'] ?? '', s['candidate-src'] ?? '');
      for (const u of updates) {
        const x = src.get(u.name.replace(/:[a-z0-9-]+$/, ''));
        if (x) u.source = { name: x.name, version: x.version ?? u.newVersion ?? null, currentVersion: x.currentVersion };
      }
    }
    if (/^E: /m.test(s.sim ?? '')) warnings.push(`apt reported an error: ${(s.sim ?? '').split('\n').find((l) => l.startsWith('E: '))}`);
  } else if (pm === 'dnf') {
    const sim = s.sim ?? '';
    const rc = /rc=(\d+)/.exec(sim)?.[1];
    if (rc === '1') warnings.push('dnf check-update failed');
    updates = parseDnf(sim, s.security ?? '');
    const nr = /rc=(\d+)/.exec(s['needs-restarting'] ?? '')?.[1];
    dnfReboot = nr === '1' ? true : nr === '0' ? false : null;
  } else {
    warnings.push('No supported package manager (apt or dnf) found');
  }

  let refreshError: string | null = null;
  if (s.refresh !== undefined) {
    const rc = /rc=(\d+)/.exec(s.refresh)?.[1];
    if (rc && rc !== '0') {
      refreshError = s.refresh.replace(/rc=\d+\s*$/, '').trim().split('\n').slice(-3).join(' ');
      warnings.push(`Package lists could not be refreshed: ${refreshError}`);
    }
  }

  // Reboot: the flag file, dnf's verdict, or a newer kernel installed than the one running.
  const newestKernel = newest(installedKernels);
  const kernelBehind = newestKernel && running ? compareVersions(newestKernel, running) > 0 : false;
  const rebootFile = (s['reboot-file'] ?? '').trim() === 'yes';
  const rebootRequired = rebootFile || dnfReboot === true || kernelBehind;

  const id = osr.ID ?? 'linux';
  const versionId = osr.VERSION_ID ?? '';
  const os: OsInfo = {
    name: osr.PRETTY_NAME ?? `${id} ${versionId}`,
    version: versionId,
    id,
    codename: osr.VERSION_CODENAME ?? null,
    kernel: running || null,
    eol: lifecycleFor(id, versionId, now),
  };
  if (!os.eol) warnings.push(`No end-of-life data for ${os.name}`);

  const rootParts = (s.rootfs ?? '').trim().split(/\s+/);
  const pveLine = (s.pve ?? '').trim();
  const cand = s.candidates ? Object.fromEntries((s.candidates).trim().split('\n').filter(Boolean).map((l) => l.split('=') as [string, string])) : null;

  // Item 49: the installed list, from the same output. Without "##end" the output was cut off.
  let installed: InstalledList | null = null;
  if (s['installed-dpkg'] !== undefined) installed = parseDpkgInstalled(s['installed-dpkg']);
  else if (s['installed-rpm'] !== undefined) installed = parseRpmInstalled(s['installed-rpm']);
  if (installed && s.end === undefined && !installed.error) installed.truncated = true;
  if (installed?.error) warnings.push(`The installed packages could not be read: ${installed.error}`);

  const state: TargetState = {
    collectedAt: now.toISOString(),
    reachable: true,
    os,
    packageManager: pm === 'none' ? null : pm,
    pendingUpdates: updates,
    rebootRequired,
    uptimeSeconds: Math.round(Number((s.uptime ?? '').trim().split(/\s+/)[0]) || 0) || null,
    warnings,
    ...(installed ? { installed } : {}),
  };
  return {
    state,
    extra: {
      hostname: (s.hostname ?? '').trim(),
      runningKernel: running,
      newestKernel,
      rootFs: rootParts[0] ? { type: rootParts[0], source: rootParts[1] ?? '' } : null,
      // "pve-manager/9.0.11/3bf5476b8a4699e2 (running kernel: ...)"
      pveVersion: pveLine ? (/pve-manager\/([^/\s]+)/.exec(pveLine)?.[1] ?? null) : null,
      pveCandidate: cand ? { installed: cand.Installed && cand.Installed !== '(none)' ? cand.Installed : null, candidate: cand.Candidate ?? null } : null,
      removals,
      refreshError,
    },
  };
}

export { kernelFromPackage };
