// Owner actions on a target: start a patch job, edit health checks, install the
// Windows helper (after showing exactly what will be installed).
import { useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { ErrorNote, Modal } from './ui';
import { navigate } from '../router';
import type { Target } from '../types';

export function PatchDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const { busy, error, run } = useAction();
  const start = async (dryRun: boolean, when: 'now' | 'window') => {
    const res = await run(() => api.post<{ jobs: Array<{ jobId: string }> }>('/api/jobs', { type: 'patch', targetIds: [target.id], dryRun, when }));
    if (res) navigate(`/jobs/${res.jobs[0].jobId}`);
  };
  return (
    <Modal title={`Patch ${target.name}`} onClose={onClose} footer={<button onClick={onClose}>Cancel</button>}>
      <ErrorNote error={error} />
      <p className="small muted">
        Every job takes a safety net first (a Proxmox snapshot, or a verified backup), and rolls back by itself if the health check fails
        afterwards. A dry run only checks and prints the plan.
      </p>
      <div className="stack">
        <button onClick={() => start(true, 'now')} disabled={busy}>Dry run now: check and show the plan</button>
        <button className="primary" onClick={() => start(false, 'now')} disabled={busy}>Patch now</button>
        <button onClick={() => start(false, 'window')} disabled={busy || !target.ringId}>Patch in the next maintenance window{target.ringId ? '' : ' (needs a ring)'}</button>
      </div>
    </Modal>
  );
}

interface Check {
  id: string;
  kind: 'tcp' | 'http' | 'command';
  config: Record<string, unknown>;
}

export function HealthChecksDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const list = useApi<{ checks: Check[] }>(`/api/targets/${target.id}/health-checks`);
  const [kind, setKind] = useState<'tcp' | 'http' | 'command'>('http');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const { busy, error, run } = useAction();
  const add = async () => {
    const config = kind === 'tcp' ? { port: Number(a) } : kind === 'http' ? { url: a, expectStatus: Number(b || 200) } : { command: a, expectExit: Number(b || 0) };
    if (await run(() => api.post(`/api/targets/${target.id}/health-checks`, { kind, config }))) {
      setA('');
      setB('');
      list.reload();
    }
  };
  const remove = async (id: string) => {
    if (await run(() => api.del(`/api/health-checks/${id}`))) list.reload();
  };
  const describe = (c: Check) => (c.kind === 'tcp' ? `TCP port ${c.config.port} open` : c.kind === 'http' ? `${c.config.url} answers ${c.config.expectStatus}` : `"${c.config.command}" exits ${c.config.expectExit}`);
  return (
    <Modal title={`Health checks: ${target.name}`} onClose={onClose} wide footer={<button className="primary" onClick={onClose}>Done</button>}>
      <ErrorNote error={error || list.error} />
      <p className="small muted">
        Always checked after patching: the target is reachable and every service that ran before still runs. Add checks for what matters
        to you, such as a web page that must answer 200.
      </p>
      <table className="small section">
        <tbody>
          {list.data?.checks.map((c) => (
            <tr key={c.id}><td>{describe(c)}</td><td className="right"><button className="small danger" onClick={() => remove(c.id)} disabled={busy}>Remove</button></td></tr>
          ))}
          {list.data && !list.data.checks.length && <tr><td className="muted">No extra checks.</td></tr>}
        </tbody>
      </table>
      <div className="form-grid">
        <div className="field">
          <label>Kind</label>
          <select value={kind} onChange={(e) => setKind(e.target.value as 'tcp' | 'http' | 'command')}>
            <option value="http">HTTP status</option>
            <option value="tcp">TCP port</option>
            <option value="command">Command exit code</option>
          </select>
        </div>
        <div className="field">
          <label>{kind === 'tcp' ? 'Port' : kind === 'http' ? 'URL' : 'Command (runs on the target)'}</label>
          <input value={a} onChange={(e) => setA(e.target.value)} placeholder={kind === 'tcp' ? '443' : kind === 'http' ? 'https://service.lan/health' : 'systemctl is-active nginx'} />
        </div>
        {kind !== 'tcp' && (
          <div className="field">
            <label>{kind === 'http' ? 'Expected status' : 'Expected exit code'}</label>
            <input value={b} onChange={(e) => setB(e.target.value)} placeholder={kind === 'http' ? '200' : '0'} />
          </div>
        )}
      </div>
      <button onClick={add} disabled={busy || !a}>Add check</button>
    </Modal>
  );
}

export function HelperDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const info = useApi<{ version: string; folder: string; task: string; runner: string; install: string }>('/api/windows-helper');
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const install = async () => {
    const res = await run(() => api.post<{ result: { version: string } }>(`/api/targets/${target.id}/helper`));
    if (res) setDone(res.result.version);
  };
  return (
    <Modal title={`Windows helper on ${target.name}`} onClose={onClose} wide footer={
      <>
        <button onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
        {!done && <button className="primary" onClick={install} disabled={busy || !info.data}>{busy ? 'Installing…' : 'Install'}</button>}
      </>
    }>
      <ErrorNote error={error || info.error} />
      {done && <div className="alert ok">Helper {done} installed.</div>}
      <p>
        Windows does not allow installing updates from a remote session, so a small helper does it on the machine. It is a helper, not an
        agent: it has no network listener, makes no outbound connections and stores no credentials. The app writes a job file over SSH and
        starts it.
      </p>
      {info.data && (
        <dl className="kv section">
          <dt>Version</dt><dd>{info.data.version}</dd>
          <dt>Folder</dt><dd>{info.data.folder}</dd>
          <dt>Scheduled task</dt><dd>{info.data.task}</dd>
        </dl>
      )}
      <p className="small muted">Anyone who can write to its job folders can run code as SYSTEM; that is why only SYSTEM and Administrators can. To remove it, run uninstall.ps1 from deploy/windows/helper.</p>
      {info.data && (
        <>
          <details><summary className="small">Runner script</summary><pre className="log">{info.data.runner}</pre></details>
          <details><summary className="small">Install script</summary><pre className="log">{info.data.install}</pre></details>
        </>
      )}
    </Modal>
  );
}
