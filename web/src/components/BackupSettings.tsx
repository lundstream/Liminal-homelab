// Item 39: Settings, Backups. A Proxmox Backup Server, read through a token that may only list
// backups (DatastoreAudit); the app never deletes, prunes or changes anything there. Its preflight
// checks the certificate, the token and that the token has no more rights than it needs.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, CheckList, ErrorNote, formatDate } from './ui';
import type { CheckLine } from './ui';

interface Config { host: string; port: number; tokenId: string; maxAgeDays: number; hasSecret: boolean; fingerprint: string | null }
interface Guest { itemId: string; name: string; vmid: number; type: string; targetId: string | null; last: string | null; ageDays: number | null; verified: 'ok' | 'failed' | null; store: string | null; count: number; lacking: boolean; unclear: string | null }
interface Overview { config: Config | null; readAt: string | null; ok: boolean; error: string | null; groupsAt: string | null; guests: Guest[]; groups: Array<{ type: string; id: string }> }

export function BackupSettings() {
  const o = useApi<Overview>('/api/v1/backups');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('8007');
  const [tokenId, setTokenId] = useState('');
  const [secret, setSecret] = useState('');
  const [maxAge, setMaxAge] = useState('7');
  const [test, setTest] = useState<{ ok: boolean; checks: CheckLine[]; newFingerprint: string | null } | null>(null);
  const save = useAction();
  const act = useAction();
  useEffect(() => {
    const c = o.data?.config;
    if (!c) return;
    setHost(c.host); setPort(String(c.port)); setTokenId(c.tokenId); setMaxAge(String(c.maxAgeDays));
  }, [o.data]);
  if (!o.data) return <ErrorNote error={o.error} />;
  const c = o.data.config;

  const submit = async () => {
    setTest(null);
    const body = { host: host.trim(), port: Number(port), tokenId: tokenId.trim(), maxAgeDays: Number(maxAge), ...(secret ? { secret } : {}) };
    if (await save.run(() => api.put('/api/v1/backups', body))) { setSecret(''); o.reload(); }
  };
  const runTest = async () => {
    setTest(null);
    const r = await act.run(() => api.post<{ ok: boolean; checks: CheckLine[]; newFingerprint: string | null }>('/api/v1/backups/test', {}));
    if (r) setTest(r);
    o.reload();
  };
  const trust = async (fingerprint: string) => {
    if (!c) return;
    if (await act.run(() => api.post('/api/v1/trust', { kind: 'tls', host: c.host, port: c.port, fingerprint }))) await runTest();
  };
  const readNow = async () => {
    if (await act.run(() => api.post('/api/v1/backups/read', {}))) o.reload();
  };
  const remove = async () => {
    if (confirm('Stop reading this backup server? Nothing on the server changes.') && await save.run(() => api.del('/api/v1/backups'))) { setTest(null); o.reload(); }
  };
  const lacking = o.data.guests.filter((g) => g.lacking).length;

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Backups</h2>
      <p className="small muted">
        Reads which backups a Proxmox Backup Server holds for each guest: the newest, its age, and whether the server has verified it. Read
        only, through an API token with the role DatastoreAudit: it can list backups, never read, change, prune or delete them, and the app sends
        the server nothing but read requests. Set up the token as docs/setup-proxmox.md says (Backup status); the test below checks that it has
        no more rights than that.
      </p>
      <ErrorNote error={save.error} />
      <div className="form-grid">
        <div className="field"><label>Backup server address</label><input value={host} onChange={(e) => setHost(e.target.value)} placeholder="pbs.lan or 192.168.1.30" /></div>
        <div className="field"><label>Port</label><input value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} /></div>
        <div className="field"><label>Token id</label><input value={tokenId} onChange={(e) => setTokenId(e.target.value)} placeholder="liminal@pbs!status" /></div>
        <div className="field">
          <label>Token secret</label>
          <input type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={c?.hasSecret ? 'Saved; type to replace' : ''} />
          <div className="hint">Encrypted with the app's key and never shown again. Kept only for this address and token id.</div>
        </div>
        <div className="field">
          <label>A guest needs a backup newer than (days)</label>
          <input value={maxAge} inputMode="numeric" onChange={(e) => setMaxAge(e.target.value)} />
          <div className="hint">Guests without one are counted on the overview and named on the Status page.</div>
        </div>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button className="primary" onClick={submit} disabled={save.busy || !host.trim() || !tokenId.trim()}>Save</button>
        <button onClick={runTest} disabled={act.busy || !c?.hasSecret}>Test the server</button>
        <button onClick={readNow} disabled={act.busy || !c?.fingerprint}>Read the backups now</button>
        {c && <button className="danger" onClick={remove} disabled={save.busy}>Remove</button>}
      </div>
      <ErrorNote error={act.error} />
      {c?.fingerprint && <p className="small muted">Certificate pinned: <span className="mono wrap-any">{c.fingerprint}</span></p>}
      {test && (
        <div style={{ marginTop: 12 }}>
          <CheckList checks={test.checks} />
          {test.newFingerprint && (
            <div className="alert warn small" style={{ marginTop: 8 }}>
              Certificate <span className="mono wrap-any">{test.newFingerprint}</span>. Compare it with the server (its Dashboard, Show Fingerprint) before you
              trust it. <button className="small" onClick={() => trust(test.newFingerprint!)} disabled={act.busy}>Trust and continue</button>
            </div>
          )}
        </div>
      )}

      {c && (
        <>
          <h3>What it holds</h3>
          {!o.data.readAt && <p className="small muted">Not read yet: test the server, then read the backups (they are read every hour).</p>}
          {o.data.readAt && !o.data.ok && <div className="alert bad small">The last read failed: {o.data.error}{o.data.groupsAt ? ` The list below was read ${formatDate(o.data.groupsAt)}.` : ''}</div>}
          {o.data.groupsAt && (
            <>
              <p className="small">
                Read {formatDate(o.data.groupsAt)}. {lacking ? `${lacking} ${lacking === 1 ? 'guest has' : 'guests have'} no backup newer than ${c.maxAgeDays} days.` : `Every guest has a backup newer than ${c.maxAgeDays} days.`}
              </p>
              <div className="table-wrap">
                <table className="small">
                  <thead><tr><th>Guest</th><th>Newest backup</th><th>Age</th><th>Verified</th><th>Backups</th><th>Datastore</th></tr></thead>
                  <tbody>
                    {o.data.guests.map((g) => (
                      <tr key={g.itemId}>
                        <td><span className="mono faint">{g.vmid}</span> {g.name}{!g.targetId && <span className="faint"> (not a target)</span>}{g.unclear && <div className="small"><Badge kind="warn">cannot be told apart</Badge> {g.unclear}</div>}</td>
                        <td>{g.last ? formatDate(g.last) : <Badge kind="warn">none</Badge>}</td>
                        <td>{g.ageDays === null ? '–' : g.lacking ? <Badge kind="warn">{Math.floor(g.ageDays)} d</Badge> : `${Math.floor(g.ageDays)} d`}</td>
                        <td>{g.verified === 'ok' ? <Badge kind="ok">verified</Badge> : g.verified === 'failed' ? <Badge kind="bad">failed</Badge> : g.last ? 'not yet' : '–'}</td>
                        <td>{g.count}</td>
                        <td className="mono">{g.store ?? '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
