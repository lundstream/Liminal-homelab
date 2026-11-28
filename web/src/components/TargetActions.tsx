// Owner actions on a target: start a patch job, edit health checks, install the
// Windows helper (after showing exactly what will be installed).
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, CheckList, ErrorNote, Modal, formatDate, type CheckLine } from './ui';
import { navigate } from '../router';
import type { Target } from '../types';

interface PreflightResult {
  ok: boolean;
  connection: { ok: boolean; message: string; hint?: string; checks: CheckLine[]; needsTrust?: unknown };
  checks: CheckLine[];
  summary: string;
  at: string;
}

/**
 * The read-only preflight (item 20): the connection test, then whether a patch job
 * will work here, each failed line with what to change and where. Changes nothing.
 */
export function PreflightDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const [result, setResult] = useState<PreflightResult | null>(null);
  const { busy, error, run } = useAction();
  const start = async () => {
    setResult(null);
    const res = await run(() => api.post<{ result: PreflightResult }>(`/api/v1/targets/${target.id}/preflight`));
    if (res) setResult(res.result);
  };
  // Runs once when the dialog opens; "Run again" repeats it.
  useEffect(() => {
    void start();
  }, []);
  const failed = result ? [...result.connection.checks, ...result.checks].filter((c) => !c.ok && !c.warning).length : 0;
  return (
    <Modal title={`Preflight: ${target.name}`} onClose={onClose} wide footer={
      <>
        {result?.ok && (target.kind === 'linux' || target.kind === 'windows') && (
          <button disabled={busy} onClick={() => void run(() => api.post<{ jobs: Array<{ jobId: string }> }>('/api/v1/jobs', { type: 'patch', targetIds: [target.id], dryRun: true, when: 'now' })).then((r) => r && navigate(`/jobs/${r.jobs[0].jobId}`))}>Next: dry run</button>
        )}
        <button onClick={start} disabled={busy}>{busy ? 'Checking…' : 'Run again'}</button>
        <button className="primary" onClick={onClose}>Close</button>
      </>
    }>
      <p className="small muted">
        Reads only: nothing is installed, started, snapshotted or changed on {target.name} or its hypervisor. It checks what the first real
        patch job will need, and says what to change where it is not there yet.
      </p>
      <ErrorNote error={error} />
      {busy && !result && <p className="muted">Checking {target.name}…</p>}
      {result && (
        <>
          <div className={`alert ${result.ok ? 'ok' : 'bad'} preflight-head`} role="status">
            <Badge kind={result.ok ? 'ok' : 'bad'}>{result.ok ? 'Ready' : `${failed} to fix`}</Badge>
            <span>{result.summary}</span>
          </div>
          <h3>Connection</h3>
          {result.connection.ok
            ? <CheckList checks={result.connection.checks} />
            : <CheckList checks={[...result.connection.checks, { name: 'Connection test', ok: false, detail: result.connection.message, fix: result.connection.hint ?? (result.connection.needsTrust ? 'Targets > Test: confirm the identity first.' : undefined) }]} />}
          {result.checks.length > 0 && (
            <>
              <h3>Ready to patch</h3>
              <CheckList checks={result.checks} />
            </>
          )}
          <p className="small faint" style={{ marginTop: 10 }}>Checked {formatDate(result.at)}.</p>
        </>
      )}
    </Modal>
  );
}

export function PatchDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const { busy, error, run } = useAction();
  const start = async (dryRun: boolean, when: 'now' | 'window') => {
    const res = await run(() => api.post<{ jobs: Array<{ jobId: string }> }>('/api/v1/jobs', { type: 'patch', targetIds: [target.id], dryRun, when }));
    if (res) navigate(`/jobs/${res.jobs[0].jobId}`);
  };
  return (
    <Modal title={`Patch ${target.name}`} onClose={onClose} footer={<button onClick={onClose}>Cancel</button>}>
      <ErrorNote error={error} />
      <p className="small muted">
        Every patch job takes a safety net first (a Proxmox snapshot, or a verified backup), and rolls back by itself if the health check fails
        afterwards; a domain controller with other domain controllers is stopped and left for you instead. A dry run only checks and prints the plan.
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
  const list = useApi<{ checks: Check[] }>(`/api/v1/targets/${target.id}/health-checks`);
  const [kind, setKind] = useState<'tcp' | 'http' | 'command'>('http');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const { busy, error, run } = useAction();
  const add = async () => {
    const config = kind === 'tcp' ? { port: Number(a) } : kind === 'http' ? { url: a, expectStatus: Number(b || 200) } : { command: a, expectExit: Number(b || 0) };
    if (await run(() => api.post(`/api/v1/targets/${target.id}/health-checks`, { kind, config }))) {
      setA('');
      setB('');
      list.reload();
    }
  };
  const remove = async (id: string) => {
    if (await run(() => api.del(`/api/v1/health-checks/${id}`))) list.reload();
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
            {target.kind !== 'docker' && <option value="command">Command exit code</option>}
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
  const info = useApi<{ version: string; folder: string; task: string; runner: string; install: string }>('/api/v1/windows-helper');
  const { busy, error, run } = useAction();
  // The install runs as a job: its page shows every step, and a failure with the
  // exact PowerShell call, exit code and output (item 18d).
  const install = async () => {
    const res = await run(() => api.post<{ jobId: string }>(`/api/v1/targets/${target.id}/helper`));
    if (res) navigate(`/jobs/${res.jobId}`);
  };
  return (
    <Modal title={`Windows helper on ${target.name}`} onClose={onClose} wide footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={install} disabled={busy || !info.data}>{busy ? 'Starting…' : 'Install'}</button>
      </>
    }>
      <ErrorNote error={error || info.error} />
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
      <div className="alert info small">No safety net for this one: installing the helper takes no snapshot or backup and is not rolled back if it fails. It writes only its own folder and scheduled task, and the uninstall script removes both.</div>
      {info.data && (
        <>
          <details><summary className="small">Runner script</summary><pre className="log">{info.data.runner}</pre></details>
          <details><summary className="small">Install script</summary><pre className="log">{info.data.install}</pre></details>
        </>
      )}
    </Modal>
  );
}
