// The script library (item 16.2): scripts with versions that never change once
// saved, parameters with defaults (secret ones sealed and never shown again),
// expected exit codes and a time limit. "Schedule" opens the schedule form with the
// script and its newest version chosen.
import { useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, Modal, formatDate } from '../components/ui';
import { navigate } from '../router';

interface Param { name: string; description: string; default: string | null; secret: boolean; required: boolean; hasDefault: boolean }
interface Version { id: string; version: number; note: string; body: string; params: Param[]; expectedExitCodes: number[]; timeoutSeconds: number; createdAt: string }
interface Script { id: string; name: string; description: string; language: 'sh' | 'powershell'; archived: boolean; createdAt: string; versions: Version[] }

const LANG = { sh: 'Shell (Linux, as root)', powershell: 'PowerShell (Windows, as SYSTEM)' } as const;

export function ScriptLibrary() {
  const [archived, setArchived] = useState(false);
  const list = useApi<{ scripts: Script[] }>(`/api/v1/scripts${archived ? '?archived=1' : ''}`);
  const [editing, setEditing] = useState<{ script: Script | null } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { error, run } = useAction();
  const toggleArchive = async (s: Script) => {
    if (await run(() => api.patch(`/api/v1/scripts/${s.id}`, { archived: !s.archived }))) list.reload();
  };
  return (
    <>
      <div className="row between" style={{ marginBottom: 10 }}>
        <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
          A saved version never changes; a schedule runs the version it is pinned to until you move it. Every new version starts with a dry run.
          Parameters reach a shell script as environment variables of the same name; a PowerShell script declares them with <span className="mono">param(...)</span>.
        </p>
        <div className="row">
          <label className="check small"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived</label>
          <button className="primary" onClick={() => setEditing({ script: null })}>New script</button>
        </div>
      </div>
      <ErrorNote error={list.error ?? error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Script</th><th>Runs on</th><th>Newest</th><th>Parameters</th><th /></tr></thead>
          <tbody>
            {list.data?.scripts.map((s) => {
              const latest = s.versions[0];
              return (
                <ScriptRow key={s.id} s={s} latest={latest} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)}
                  onNewVersion={() => setEditing({ script: s })} onArchive={() => toggleArchive(s)} />
              );
            })}
            {list.data && !list.data.scripts.length && <tr><td colSpan={5} className="empty">No scripts yet. A script runs as root on Linux or as SYSTEM on Windows, inside the same safety chain as patching.</td></tr>}
          </tbody>
        </table>
      </div>
      {editing && <ScriptEditor script={editing.script} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </>
  );
}

function ScriptRow({ s, latest, open, onToggle, onNewVersion, onArchive }: { s: Script; latest: Version | undefined; open: boolean; onToggle: () => void; onNewVersion: () => void; onArchive: () => void }) {
  const [shown, setShown] = useState<number | null>(null);
  const v = s.versions.find((x) => x.version === shown) ?? latest;
  return (
    <>
      <tr style={{ cursor: 'pointer' }} onClick={onToggle} aria-expanded={open}>
        <td style={{ fontWeight: 550 }}>{s.name} {s.archived && <Badge>archived</Badge>}<div className="small muted" style={{ fontWeight: 400 }}>{s.description}</div></td>
        <td className="small">{s.language === 'sh' ? 'Linux' : 'Windows'}{s.language === 'powershell' && <> <Badge kind="warn" title="Scripts through the Windows helper have only been verified against fakes so far">fakes only</Badge></>}</td>
        <td className="small nowrap">v{latest?.version} <span className="muted">{latest ? formatDate(latest.createdAt) : ''}</span></td>
        <td className="small">{latest?.params.map((p) => `${p.name}${p.secret ? ' (secret)' : ''}`).join(', ') || <span className="faint">none</span>}</td>
        <td className="right nowrap" onClick={(e) => e.stopPropagation()}>
          {!s.archived && latest && <button className="small" onClick={() => navigate(`/schedules?new=1&kind=script&item=${s.id}&version=${latest.version}&op=run`)}>Schedule…</button>}
        </td>
      </tr>
      {open && v && (
        <tr>
          <td colSpan={5} style={{ background: 'var(--surface-2, transparent)' }}>
            <div className="row between small" style={{ marginBottom: 6 }}>
              <div className="row">
                <span className="muted">Version</span>
                <select value={v.version} onChange={(e) => setShown(Number(e.target.value))}>
                  {s.versions.map((x) => <option key={x.version} value={x.version}>v{x.version}{x.note ? `: ${x.note}` : ''}</option>)}
                </select>
                <span className="muted">{LANG[s.language]} · exit {v.expectedExitCodes.join(' or ')} · stopped after {v.timeoutSeconds} s</span>
              </div>
              <div className="row">
                <button className="small" onClick={onNewVersion}>New version…</button>
                <button className="small" onClick={onArchive}>{s.archived ? 'Unarchive' : 'Archive'}</button>
              </div>
            </div>
            {v.params.length > 0 && (
              <table className="small" style={{ marginBottom: 8 }}>
                <tbody>
                  {v.params.map((p) => (
                    <tr key={p.name}><td className="mono nowrap">{p.name}</td><td>{p.description}</td><td className="nowrap">{p.secret ? (p.hasDefault ? 'secret default set' : 'secret') : p.default !== null ? <>default <span className="mono">{p.default}</span></> : 'no default'}{p.required ? ', required' : ''}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            <pre className="log mono small" style={{ maxHeight: 320, margin: 0 }}>{v.body}</pre>
          </td>
        </tr>
      )}
    </>
  );
}

interface ParamDraft { name: string; description: string; default: string; secret: boolean; required: boolean; keepDefault: boolean; hadDefault: boolean }

function ScriptEditor({ script, onClose, onSaved }: { script: Script | null; onClose: () => void; onSaved: () => void }) {
  const latest = script?.versions[0];
  const [name, setName] = useState(script?.name ?? '');
  const [description, setDescription] = useState(script?.description ?? '');
  const [language, setLanguage] = useState<'sh' | 'powershell'>(script?.language ?? 'sh');
  const [body, setBody] = useState(latest?.body ?? '#!/bin/sh\nset -eu\n# Parameters arrive as environment variables, for example "$DAYS".\n');
  const [params, setParams] = useState<ParamDraft[]>((latest?.params ?? []).map((p) => ({
    name: p.name, description: p.description, default: p.secret ? '' : p.default ?? '', secret: p.secret, required: p.required, keepDefault: p.secret && p.hasDefault, hadDefault: p.hasDefault,
  })));
  const [codes, setCodes] = useState((latest?.expectedExitCodes ?? [0]).join(', '));
  const [timeout, setTimeoutS] = useState(String(latest?.timeoutSeconds ?? 600));
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();

  const setP = (i: number, patch: Partial<ParamDraft>) => setParams((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const save = async () => {
    const version = {
      body,
      params: params.filter((p) => p.name.trim()).map((p) => ({
        name: p.name.trim(), description: p.description, secret: p.secret, required: p.required,
        ...(p.secret ? (p.default ? { default: p.default } : { keepDefault: p.keepDefault }) : { default: p.default || null }),
      })),
      expectedExitCodes: codes.split(/[\s,]+/).filter(Boolean).map(Number),
      timeoutSeconds: Number(timeout),
      note,
    };
    const ok = await run(() => (script ? api.post(`/api/v1/scripts/${script.id}/versions`, version) : api.post('/api/v1/scripts', { name, description, language, ...version })));
    if (ok) onSaved();
  };

  return (
    <Modal title={script ? `New version of ${script.name}` : 'New script'} onClose={onClose} wide footer={
      <>
        <span className="small muted" style={{ marginRight: 'auto' }}>Once saved, this version never changes.</span>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !body.trim() || (!script && !name.trim())}>{script ? `Save as v${(latest?.version ?? 0) + 1}` : 'Save as v1'}</button>
      </>
    }>
      <ErrorNote error={error} />
      {!script && (
        <div className="form-grid">
          <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="clean-tmp" /></div>
          <div className="field">
            <label>Language</label>
            <select value={language} onChange={(e) => {
              const l = e.target.value as 'sh' | 'powershell';
              setLanguage(l);
              if (!script && body.startsWith('#!/bin/sh\nset -eu\n#')) setBody(l === 'powershell' ? 'param()\n$ErrorActionPreference = \'Stop\'\n# Declare parameters in param(...); exit with the code you expect.\n' : body);
            }}>
              <option value="sh">{LANG.sh}</option>
              <option value="powershell">{LANG.powershell}</option>
            </select>
          </div>
        </div>
      )}
      {!script && <div className="field"><label>Description</label><input value={description} onChange={(e) => setDescription(e.target.value)} /></div>}
      {language === 'powershell' && <div className="alert warn small">PowerShell scripts run as SYSTEM through the Windows helper. That path has only been verified against fakes so far: try it on one machine first.</div>}
      <div className="field">
        <label>Script</label>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={12} className="mono" spellCheck={false} style={{ width: '100%', fontSize: 12.5 }} />
        <div className="hint">{language === 'sh' ? 'Runs with /bin/sh, or the interpreter named on its first line (#!/bin/bash). Its output goes to the job log as it runs.' : 'Runs with Windows PowerShell 5.1. Its output goes to the job log as it runs.'}</div>
      </div>
      <div className="field">
        <label>Parameters</label>
        {params.map((p, i) => (
          <div key={i} className="row small" style={{ marginBottom: 6, alignItems: 'flex-start' }}>
            <input value={p.name} onChange={(e) => setP(i, { name: e.target.value })} placeholder="NAME" className="mono" style={{ width: 130 }} aria-label="Parameter name" />
            <input value={p.description} onChange={(e) => setP(i, { description: e.target.value })} placeholder="what it is" style={{ flex: 1, minWidth: 140 }} aria-label="Description" />
            {p.secret
              ? <input type="password" autoComplete="new-password" value={p.default} onChange={(e) => setP(i, { default: e.target.value })} placeholder={p.keepDefault ? 'keep the default' : 'secret default (optional)'} style={{ width: 170 }} aria-label="Secret default" />
              : <input value={p.default} onChange={(e) => setP(i, { default: e.target.value })} placeholder="default" style={{ width: 170 }} aria-label="Default" />}
            <label className="check"><input type="checkbox" checked={p.secret} onChange={(e) => setP(i, { secret: e.target.checked, default: '' })} /> secret</label>
            <label className="check"><input type="checkbox" checked={p.required} onChange={(e) => setP(i, { required: e.target.checked })} /> required</label>
            <button className="small link" onClick={() => setParams((ps) => ps.filter((_, j) => j !== i))} aria-label={`Remove ${p.name || 'parameter'}`}>✕</button>
          </div>
        ))}
        <button className="small" onClick={() => setParams((ps) => [...ps, { name: '', description: '', default: '', secret: false, required: false, keepDefault: false, hadDefault: false }])}>Add a parameter</button>
        <div className="hint">A secret value is sealed, never shown again, and replaced by [secret] in job logs, mail and the text export.</div>
      </div>
      <div className="form-grid">
        <div className="field"><label>Expected exit codes</label><input value={codes} onChange={(e) => setCodes(e.target.value)} /><div className="hint">Any other exit code fails the run (and rolls back).</div></div>
        <div className="field"><label>Time limit (seconds)</label><input value={timeout} onChange={(e) => setTimeoutS(e.target.value)} inputMode="numeric" /><div className="hint">Then the script is stopped and the run fails.</div></div>
        <div className="field"><label>What changed (optional)</label><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={script ? 'fixed the path' : 'First version'} /></div>
      </div>
    </Modal>
  );
}
