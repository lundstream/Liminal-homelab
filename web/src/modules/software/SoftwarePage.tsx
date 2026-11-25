// Software installation (items 16.3 and 16.4), the module's page. Adding a package
// is one short form; then "Pick machines and a schedule" opens the core's schedule
// form with the package chosen. Every new version starts with a dry run, and every
// install runs inside the core's safety chain.
import { useState } from 'react';
import { api } from '../../api';
import { useAction, useApi } from '../../hooks';
import { Badge, ErrorNote, Modal, formatDate } from '../../components/ui';
import { navigate } from '../../router';
import type { ModulePageProps } from '..';

type Source = 'system' | 'script' | 'zip' | 'winget';
type Detection = { kind: 'file'; path: string } | { kind: 'registry'; key: string; value?: string | null; equals?: string | null } | { kind: 'command'; command: string; expectExit: number };
interface Version { version: number; note: string; createdAt: string; spec: Record<string, unknown> & { source: Source } }
interface Pkg { id: string; name: string; description: string; platform: 'linux' | 'windows'; source: Source; archived: boolean; createdAt: string; versions: Version[] }
interface ScriptItem { id: string; name: string; language: 'sh' | 'powershell'; versions: Array<{ version: number; note: string }> }

const BASE = '/api/v1/modules/software';
const HOW: Record<Source, string> = { system: 'apt or dnf', script: 'library script', winget: 'winget', zip: 'zip package' };
const CHOICES: Array<{ source: Source; label: string; hint: string }> = [
  { source: 'system', label: 'Linux: a package (apt or dnf)', hint: 'By name, as the distribution knows it' },
  { source: 'script', label: 'Linux: a script from the library', hint: 'For software without a package' },
  { source: 'winget', label: 'Windows: winget', hint: 'By winget id; verified only against fakes' },
  { source: 'zip', label: 'Windows: a zip package', hint: 'Upload, install command, detection; verified only against fakes' },
];

const opsOf = (v: Version | undefined) => (!v ? [] : v.spec.source === 'script' || (v.spec.source === 'zip' && !v.spec.uninstallCommand) ? ['install'] : ['install', 'uninstall']);
const schedule = (p: Pkg, v: number, op: 'install' | 'uninstall') => navigate(`/schedules?new=1&kind=software.package&item=${p.id}&version=${v}&op=${op}`);

function what(v: Version): string {
  const s = v.spec as Record<string, unknown>;
  switch (v.spec.source) {
    case 'system': return `${s.packageName}${s.packageVersion ? ` ${s.packageVersion}` : ''}`;
    case 'script': return `script, v${s.scriptVersion}`;
    case 'winget': return `${s.wingetId}${s.wingetVersion ? ` ${s.wingetVersion}` : ''}`;
    case 'zip': return `${s.fileName}`;
  }
}

export function SoftwarePage(_props: ModulePageProps) {
  const [archived, setArchived] = useState(false);
  const list = useApi<{ packages: Pkg[] }>(`${BASE}/packages${archived ? '?archived=1' : ''}`);
  const [form, setForm] = useState<{ pkg: Pkg | null } | null>(null);
  const [added, setAdded] = useState<{ pkg: Pkg; version: number } | null>(null);
  const { error, run } = useAction();
  const archive = async (p: Pkg) => {
    if (await run(() => api.post(`${BASE}/packages/${p.id}/archive`, { archived: !p.archived }))) list.reload();
  };
  return (
    <>
      <div className="row between">
        <h1>Software</h1>
        <div className="row">
          <label className="check small"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived</label>
          <button className="primary" onClick={() => { setAdded(null); setForm({ pkg: null }); }}>Add a package</button>
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 0, maxWidth: 820 }}>
        Add a package in one short form, then pick the machines and a schedule. A saved version never changes; every new version starts with a dry run,
        and every install runs inside the safety chain: a snapshot first, a health check after, a rollback if it fails. A second run of an install that is
        already there does nothing and says so.
      </p>
      <ErrorNote error={list.error ?? error} />
      {added && (
        <div className="alert ok row between">
          <span><strong>{added.pkg.name}</strong> version {added.version} is saved. Next: the machines and when.</span>
          <button className="primary small" onClick={() => schedule(added.pkg, added.version, 'install')}>Pick machines and a schedule</button>
        </div>
      )}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Package</th><th>Where</th><th>How</th><th>Newest</th><th /></tr></thead>
          <tbody>
            {list.data?.packages.map((p) => {
              const v = p.versions[0];
              return (
                <tr key={p.id}>
                  <td style={{ fontWeight: 550 }}>{p.name} {p.archived && <Badge>archived</Badge>}<div className="small muted" style={{ fontWeight: 400 }}>{p.description}</div></td>
                  <td className="small">{p.platform === 'linux' ? 'Linux' : 'Windows'}{p.platform === 'windows' && <> <Badge kind="warn" title="Installs through the Windows helper have only been verified against fakes so far">fakes only</Badge></>}</td>
                  <td className="small">{HOW[p.source]}{v ? <div className="mono faint">{what(v)}</div> : null}</td>
                  <td className="small nowrap">{v ? <>v{v.version} <span className="muted">{formatDate(v.createdAt)}</span>{v.note ? <div className="faint">{v.note}</div> : null}</> : '–'}</td>
                  <td className="right">
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'nowrap' }}>
                      {v && !p.archived && <button className="small primary" onClick={() => schedule(p, v.version, 'install')}>Install on…</button>}
                      {v && !p.archived && opsOf(v).includes('uninstall') && <button className="small" onClick={() => schedule(p, v.version, 'uninstall')}>Remove from…</button>}
                      <button className="small" onClick={() => setForm({ pkg: p })}>New version…</button>
                      <button className="small link" onClick={() => archive(p)}>{p.archived ? 'Unarchive' : 'Archive'}</button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {list.data && !list.data.packages.length && <tr><td colSpan={5} className="empty">No packages yet. "Add a package": a name and where it comes from is enough for a Linux package or a winget id.</td></tr>}
          </tbody>
        </table>
      </div>
      {form && <PackageForm pkg={form.pkg} onClose={() => setForm(null)} onSaved={(pkg, version) => { setForm(null); setAdded({ pkg, version }); list.reload(); }} />}
    </>
  );
}

function DetectionFields({ platform, value, onChange }: { platform: 'linux' | 'windows'; value: Detection | null; onChange: (d: Detection | null) => void }) {
  const kind = value?.kind ?? 'none';
  const set = (k: string) => onChange(k === 'none' ? null : k === 'file' ? { kind: 'file', path: '' } : k === 'registry' ? { kind: 'registry', key: '', value: '', equals: '' } : { kind: 'command', command: '', expectExit: 0 });
  return (
    <div className="field">
      <label>Already installed when</label>
      <div className="row" style={{ marginBottom: 6 }}>
        {(['none', 'file', ...(platform === 'windows' ? ['registry'] : []), 'command'] as const).map((k) => (
          <label key={k} className="check small"><input type="radio" checked={kind === k} onChange={() => set(k)} /> {({ none: 'no rule (runs every time)', file: 'a file exists', registry: 'a registry value', command: 'a command exits with' } as Record<string, string>)[k]}</label>
        ))}
      </div>
      {value?.kind === 'file' && <input value={value.path} onChange={(e) => onChange({ kind: 'file', path: e.target.value })} placeholder={platform === 'windows' ? 'C:\\Program Files\\App\\app.exe' : '/usr/games/sl'} className="mono" />}
      {value?.kind === 'registry' && (
        <div className="form-grid">
          <input value={value.key} onChange={(e) => onChange({ ...value, key: e.target.value })} placeholder="HKLM\SOFTWARE\Vendor\App" className="mono" aria-label="Registry key" />
          <input value={value.value ?? ''} onChange={(e) => onChange({ ...value, value: e.target.value })} placeholder="value name (optional)" aria-label="Value name" />
          <input value={value.equals ?? ''} onChange={(e) => onChange({ ...value, equals: e.target.value })} placeholder="equals (optional)" aria-label="Expected value" />
        </div>
      )}
      {value?.kind === 'command' && (
        <div className="row">
          <input value={value.command} onChange={(e) => onChange({ ...value, command: e.target.value })} placeholder={platform === 'windows' ? 'Test-Path "C:\\App\\app.exe"' : 'dpkg -s sl'} className="mono" style={{ flex: 1 }} aria-label="Detection command" />
          <input value={String(value.expectExit)} onChange={(e) => onChange({ ...value, expectExit: Number(e.target.value) || 0 })} style={{ width: 60 }} aria-label="Expected exit code" />
        </div>
      )}
      <div className="hint">A detection command runs only in a real run, as {platform === 'windows' ? 'SYSTEM' : 'root'}, never in a dry run.</div>
    </div>
  );
}

function PackageForm({ pkg, onClose, onSaved }: { pkg: Pkg | null; onClose: () => void; onSaved: (p: Pkg, version: number) => void }) {
  const latest = pkg?.versions[0]?.spec as Record<string, any> | undefined;
  const [name, setName] = useState(pkg?.name ?? '');
  const [description, setDescription] = useState(pkg?.description ?? '');
  const [source, setSource] = useState<Source>(pkg?.source ?? 'system');
  const [packageName, setPackageName] = useState<string>(latest?.packageName ?? '');
  const [packageVersion, setPackageVersion] = useState<string>(latest?.packageVersion ?? '');
  const [wingetId, setWingetId] = useState<string>(latest?.wingetId ?? '');
  const [wingetVersion, setWingetVersion] = useState<string>(latest?.wingetVersion ?? '');
  const [scriptId, setScriptId] = useState<string>(latest?.scriptId ?? '');
  const [scriptVersion, setScriptVersion] = useState<number>(latest?.scriptVersion ?? 0);
  const [detection, setDetection] = useState<Detection | null>(latest?.detection ?? null);
  const [file, setFile] = useState<{ id: string; name: string; size: number; sha256: string } | null>(latest?.fileId ? { id: latest.fileId, name: latest.fileName, size: latest.size, sha256: latest.sha256 } : null);
  const [installCommand, setInstallCommand] = useState<string>(latest?.installCommand ?? '');
  const [uninstallCommand, setUninstallCommand] = useState<string>(latest?.uninstallCommand ?? '');
  const [codes, setCodes] = useState<string>((latest?.expectedExitCodes ?? [0, 3010]).join(', '));
  const [timeoutS, setTimeoutS] = useState<string>(String(latest?.timeoutSeconds ?? 1800));
  const [note, setNote] = useState('');
  const [uploading, setUploading] = useState(false);
  const scripts = useApi<{ scripts: ScriptItem[] }>(source === 'script' ? '/api/v1/scripts' : null);
  const { busy, error, setError, run } = useAction();
  const platform = source === 'system' || source === 'script' ? 'linux' : 'windows';
  const linuxScripts = (scripts.data?.scripts ?? []).filter((s) => s.language === 'sh');
  const chosen = linuxScripts.find((s) => s.id === scriptId);

  const upload = async (f: File) => {
    setUploading(true);
    setError(null);
    try {
      const res = await fetch(`${BASE}/files`, { method: 'POST', credentials: 'same-origin', headers: { 'X-Liminal': '1', 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name) }, body: f });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
      setFile(data.file);
    } catch (e) {
      setFile(null);
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const spec = () => {
    switch (source) {
      case 'system': return { packageName: packageName || name, packageVersion: packageVersion || null, timeoutSeconds: Number(timeoutS) };
      case 'script': return { scriptId, scriptVersion: scriptVersion || chosen?.versions[0]?.version, detection };
      case 'winget': return { wingetId, wingetVersion: wingetVersion || null, timeoutSeconds: Number(timeoutS) };
      case 'zip': return { fileId: file?.id, installCommand, uninstallCommand: uninstallCommand || null, detection, expectedExitCodes: codes.split(/[\s,]+/).filter(Boolean).map(Number), timeoutSeconds: Number(timeoutS) };
    }
  };
  const save = async () => {
    const r = await run(() => (pkg
      ? api.post<{ package: Pkg; version: number }>(`${BASE}/packages/${pkg.id}/versions`, { spec: spec(), note })
      : api.post<{ package: Pkg; version: number }>(`${BASE}/packages`, { name, description, source, spec: spec(), note: note || undefined })));
    if (r) onSaved(r.package, r.version);
  };

  return (
    <Modal title={pkg ? `New version of ${pkg.name}` : 'Add a package'} onClose={onClose} wide footer={
      <>
        <span className="small muted" style={{ marginRight: 'auto' }}>Saved versions never change. Next: the machines and when.</span>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || uploading || (!pkg && !name.trim()) || (source === 'zip' && !file)}>Save</button>
      </>
    }>
      <ErrorNote error={error} />
      {!pkg && (
        <>
          <div className="form-grid">
            <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="htop" autoFocus /></div>
            <div className="field"><label>Description (optional)</label><input value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          </div>
          <div className="field">
            <label>Where it comes from</label>
            <div className="stack" style={{ gap: 4 }}>
              {CHOICES.map((c) => (
                <label key={c.source} className="check"><input type="radio" checked={source === c.source} onChange={() => { setSource(c.source); setDetection(null); }} /> {c.label} <span className="faint small">{c.hint}</span></label>
              ))}
            </div>
          </div>
        </>
      )}
      {platform === 'windows' && <div className="alert warn small">Installs on Windows run as SYSTEM through the Windows helper (version 1.1.0 or later). That path has only been verified against fakes so far: try it on one machine first.</div>}
      {source === 'system' && (
        <div className="form-grid">
          <div className="field"><label>Package name</label><input value={packageName} onChange={(e) => setPackageName(e.target.value)} placeholder={name || 'htop'} className="mono" /><div className="hint">Empty: the name above.</div></div>
          <div className="field"><label>Version (optional)</label><input value={packageVersion} onChange={(e) => setPackageVersion(e.target.value)} placeholder="the newest the lists offer" className="mono" /></div>
        </div>
      )}
      {source === 'script' && (
        <>
          <div className="form-grid">
            <div className="field">
              <label>Script</label>
              <select value={scriptId} onChange={(e) => { setScriptId(e.target.value); setScriptVersion(0); }}>
                <option value="">Choose…</option>
                {linuxScripts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              {scripts.data && !linuxScripts.length && <div className="hint">No shell scripts yet: add one under Schedules, Script library.</div>}
            </div>
            <div className="field">
              <label>Version</label>
              <select value={scriptVersion || chosen?.versions[0]?.version || ''} onChange={(e) => setScriptVersion(Number(e.target.value))} disabled={!chosen}>
                {chosen?.versions.map((v) => <option key={v.version} value={v.version}>v{v.version}{v.note ? `: ${v.note}` : ''}</option>)}
              </select>
            </div>
          </div>
          <DetectionFields platform="linux" value={detection} onChange={setDetection} />
        </>
      )}
      {source === 'winget' && (
        <div className="form-grid">
          <div className="field"><label>winget id</label><input value={wingetId} onChange={(e) => setWingetId(e.target.value)} placeholder="Notepad++.Notepad++" className="mono" /><div className="hint">As <span className="mono">winget search</span> shows it. Installed machine-wide.</div></div>
          <div className="field"><label>Version (optional)</label><input value={wingetVersion} onChange={(e) => setWingetVersion(e.target.value)} placeholder="latest" className="mono" /></div>
        </div>
      )}
      {source === 'zip' && (
        <>
          <div className="field">
            <label>Zip file</label>
            <input type="file" accept=".zip,application/zip" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            {uploading && <div className="hint">Uploading…</div>}
            {file && <div className="hint mono">{file.name}: {file.size} bytes, SHA-256 {file.sha256}</div>}
            <div className="hint">Stored with its SHA-256; the target checks it again before anything is extracted. A size limit applies (Settings, General).</div>
          </div>
          <div className="form-grid">
            <div className="field"><label>Install command</label><input value={installCommand} onChange={(e) => setInstallCommand(e.target.value)} placeholder="msiexec /i app.msi /qn /norestart" className="mono" /><div className="hint">Run with cmd.exe as SYSTEM in the folder the zip is extracted to.</div></div>
            <div className="field"><label>Uninstall command (optional)</label><input value={uninstallCommand} onChange={(e) => setUninstallCommand(e.target.value)} placeholder="msiexec /x {GUID} /qn" className="mono" /></div>
            <div className="field"><label>Expected exit codes</label><input value={codes} onChange={(e) => setCodes(e.target.value)} /><div className="hint">3010 means "installed, restart needed"; the job does not restart the machine.</div></div>
          </div>
          <DetectionFields platform="windows" value={detection} onChange={setDetection} />
        </>
      )}
      {(source === 'system' || source === 'winget' || source === 'zip') && (
        <div className="form-grid">
          <div className="field"><label>Time limit (seconds)</label><input value={timeoutS} onChange={(e) => setTimeoutS(e.target.value)} inputMode="numeric" /></div>
          {pkg && <div className="field"><label>What changed (optional)</label><input value={note} onChange={(e) => setNote(e.target.value)} /></div>}
        </div>
      )}
      {source === 'script' && pkg && <div className="field"><label>What changed (optional)</label><input value={note} onChange={(e) => setNote(e.target.value)} /></div>}
    </Modal>
  );
}
