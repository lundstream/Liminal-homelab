// Software packages (item 16.3): what they are, how each source is checked, and
// what one version does on a target. A saved version never changes; a change is a
// new version. Only data lives here: the core runs everything.
import { ModuleRequestError, type ModuleAction, type ModuleActionDetail, type ModuleDetection } from '../api';

export type Source = 'system' | 'script' | 'zip' | 'winget';
export type Platform = 'linux' | 'windows';

export const SOURCES: Record<Source, { platform: Platform; label: string }> = {
  system: { platform: 'linux', label: "the distribution's package manager (apt or dnf)" },
  script: { platform: 'linux', label: 'a script from the library' },
  winget: { platform: 'windows', label: 'winget' },
  zip: { platform: 'windows', label: 'a zip package' },
};

export type Spec =
  | { source: 'system'; packageName: string; packageVersion: string | null; timeoutSeconds: number }
  | { source: 'script'; scriptId: string; scriptVersion: number; detection: ModuleDetection | null }
  | { source: 'winget'; wingetId: string; wingetVersion: string | null; timeoutSeconds: number }
  | {
    source: 'zip'; fileId: string; fileName: string; sha256: string; size: number; installCommand: string; uninstallCommand: string | null;
    detection: ModuleDetection | null; expectedExitCodes: number[]; timeoutSeconds: number;
  };

export interface PackageRecord {
  id: string;
  name: string;
  description: string;
  platform: Platform;
  source: Source;
  archived: boolean;
  createdAt: string;
  createdBy: string;
}

export interface VersionRecord {
  packageId: string;
  version: number;
  note: string;
  spec: Spec;
  createdAt: string;
  createdBy: string;
}

const bad = (m: string): never => {
  throw new ModuleRequestError(400, m);
};

/** Package names and versions as apt, dnf and winget write them. */
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+:~-]{0,127}$/;
const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function cleanName(name: unknown): string {
  const n = String(name ?? '').trim();
  if (!n || n.length > 80) bad('Give the package a name (at most 80 characters)');
  return n;
}

function timeoutOf(v: unknown, def: number): number {
  const t = v === undefined || v === null || v === '' ? def : Number(v);
  if (!Number.isInteger(t) || t < 30 || t > 6 * 3600) bad('The time limit is 30 seconds to 6 hours');
  return t;
}

export function checkDetection(d: unknown, platform: Platform): ModuleDetection | null {
  if (d === null || d === undefined) return null;
  const r = d as Record<string, unknown>;
  if (r.kind === 'file') {
    const path = String(r.path ?? '').trim();
    if (!path || path.length > 400) bad('A file detection rule needs the path of the file');
    if (platform === 'windows' && !/^[A-Za-z]:\\/.test(path)) bad('On Windows, give the full path, such as C:\\Program Files\\App\\app.exe');
    if (platform === 'linux' && !path.startsWith('/')) bad('On Linux, give the full path, such as /usr/bin/htop');
    return { kind: 'file', path };
  }
  if (r.kind === 'registry') {
    if (platform !== 'windows') bad('Registry rules are for Windows');
    const key = String(r.key ?? '').trim();
    if (!/^(HKLM:?|HKEY_LOCAL_MACHINE)\\.+/i.test(key) || key.length > 400) bad('A registry rule needs a key under HKLM, such as HKLM\\SOFTWARE\\Vendor\\App');
    const value = r.value ? String(r.value).trim().slice(0, 200) : null;
    const equals = r.equals ? String(r.equals).slice(0, 400) : null;
    if (equals && !value) bad('To compare a registry value, name the value');
    return { kind: 'registry', key, value, equals };
  }
  if (r.kind === 'command') {
    const command = String(r.command ?? '').trim();
    if (!command || command.length > 2000) bad('A command detection rule needs the command');
    const expectExit = Number(r.expectExit ?? 0);
    if (!Number.isInteger(expectExit)) bad('The expected exit code is a whole number');
    return { kind: 'command', command, expectExit };
  }
  return bad('A detection rule is a file, a registry value (Windows) or a command');
}

/** Checks a version's spec for its source; the stored file and the library script are checked by the caller. */
export function checkSpec(source: Source, raw: Record<string, unknown>): Spec {
  const platform = SOURCES[source]?.platform ?? bad('Unknown kind of package');
  switch (source) {
    case 'system': {
      const packageName = String(raw.packageName ?? '').trim();
      if (!TOKEN.test(packageName)) bad('The package name is the name apt or dnf knows, such as htop');
      const packageVersion = raw.packageVersion ? String(raw.packageVersion).trim() : null;
      if (packageVersion && !TOKEN.test(packageVersion)) bad('The version is as apt or dnf writes it, such as 3.4.1-5');
      return { source, packageName, packageVersion, timeoutSeconds: timeoutOf(raw.timeoutSeconds, 1800) };
    }
    case 'script': {
      const scriptId = String(raw.scriptId ?? '');
      const scriptVersion = Number(raw.scriptVersion);
      if (!UUID.test(scriptId) || !Number.isInteger(scriptVersion) || scriptVersion < 1) bad('Pick a script from the library and its version');
      return { source, scriptId, scriptVersion, detection: checkDetection(raw.detection, platform) };
    }
    case 'winget': {
      const wingetId = String(raw.wingetId ?? '').trim();
      if (!WINGET_ID.test(wingetId)) bad('The winget id is like Notepad++.Notepad++ (winget search shows it)');
      const wingetVersion = raw.wingetVersion ? String(raw.wingetVersion).trim() : null;
      if (wingetVersion && !WINGET_ID.test(wingetVersion)) bad('The version is as winget shows it, such as 8.8.7');
      return { source, wingetId, wingetVersion, timeoutSeconds: timeoutOf(raw.timeoutSeconds, 1800) };
    }
    case 'zip': {
      const fileId = String(raw.fileId ?? '');
      if (!UUID.test(fileId)) bad('Upload the zip first');
      const installCommand = String(raw.installCommand ?? '').trim();
      if (!installCommand || installCommand.length > 2000) bad('Give the install command, run in the folder the zip is extracted to (such as msiexec /i app.msi /qn)');
      const uninstallCommand = raw.uninstallCommand ? String(raw.uninstallCommand).trim().slice(0, 2000) : null;
      const codes = Array.isArray(raw.expectedExitCodes) && raw.expectedExitCodes.length ? raw.expectedExitCodes.map(Number) : [0, 3010];
      if (codes.length > 20 || codes.some((c) => !Number.isInteger(c))) bad('Expected exit codes are whole numbers, such as 0 and 3010');
      return {
        source, fileId, fileName: '', sha256: '', size: 0, installCommand, uninstallCommand, detection: checkDetection(raw.detection, platform),
        expectedExitCodes: codes, timeoutSeconds: timeoutOf(raw.timeoutSeconds, 1800),
      };
    }
  }
}

export function opsOf(spec: Spec): Array<'install' | 'uninstall'> {
  if (spec.source === 'script') return ['install'];
  if (spec.source === 'zip' && !spec.uninstallCommand) return ['install'];
  return ['install', 'uninstall'];
}

export function detectionLine(d: ModuleDetection | null): string {
  if (!d) return 'no detection rule: it runs every time';
  if (d.kind === 'file') return `installed when ${d.path} exists`;
  if (d.kind === 'registry') return `installed when ${d.key}${d.value ? ` value ${d.value}` : ''}${d.equals ? ` is "${d.equals}"` : ' exists'}`;
  return `installed when "${d.command}" exits ${d.expectExit}`;
}

/** What one version is and does, for the scheduler and the core's job chain. */
export function detailOf(p: PackageRecord, v: VersionRecord): ModuleActionDetail {
  const s = v.spec;
  let action: ModuleAction;
  let summary: string;
  switch (s.source) {
    case 'system':
      action = { kind: 'package', name: s.packageName, version: s.packageVersion, timeoutSeconds: s.timeoutSeconds };
      summary = `${s.packageName}${s.packageVersion ? ` ${s.packageVersion}` : ' (the version the package lists offer)'} with apt or dnf, as root; "already installed" from the package database`;
      break;
    case 'script':
      action = { kind: 'library-script', scriptId: s.scriptId, scriptVersion: s.scriptVersion, detection: s.detection };
      summary = `By a script from the library (version ${s.scriptVersion}), as root; ${detectionLine(s.detection)}`;
      break;
    case 'winget':
      action = { kind: 'winget', id: s.wingetId, version: s.wingetVersion, timeoutSeconds: s.timeoutSeconds };
      summary = `winget ${s.wingetId}${s.wingetVersion ? ` version ${s.wingetVersion}` : ' (latest)'}, machine-wide, as SYSTEM`;
      break;
    case 'zip':
      action = {
        kind: 'zip', fileId: s.fileId, installCommand: s.installCommand, uninstallCommand: s.uninstallCommand, detection: s.detection,
        expectedExitCodes: s.expectedExitCodes, timeoutSeconds: s.timeoutSeconds,
      };
      summary = `${s.fileName} (${s.size} bytes, SHA-256 ${s.sha256.slice(0, 12)}…): "${s.installCommand}" as SYSTEM; ${detectionLine(s.detection)}`;
      break;
  }
  return { name: p.name, platform: p.platform, ops: opsOf(s), summary, action };
}
