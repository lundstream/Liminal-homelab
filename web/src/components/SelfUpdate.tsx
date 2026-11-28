// Item 56: the app updates itself behind a snapshot of its own VM (docs/self-update.md). Settings, This app.
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Link, navigate } from '../router';
import { Badge, ErrorNote, formatDate } from './ui';

interface TagInfo { tag: string; commit: string; date: string; signature: string; offered: boolean; newer: boolean; descendant: boolean }
interface View {
  running: { version: string; commit: string | null };
  identity: { productUuid: string | null; origin: string; commit: string; version: string; writtenAt: string } | null;
  guest: { targetName: string; node: string; vmid: number; name: string; checkedAt: string } | null;
  locateErrors: string[];
  unsupported: string | null;
  origin: string | null;
  confirmedRemote: string | null;
  confirmedIsOrigin: boolean;
  tags: { checkedAt: string; error: string | null; signers?: boolean; tags: TagInfo[] } | null;
  status: { at: string; state: string; tag?: string; reason?: string; what?: string } | null;
  activeJob: { id: string; status: string } | null;
  lastJob: { id: string; status: string; summary: string | null; finishedAt: string | null } | null;
}

export function SelfUpdateCard() {
  const v = useApi<{ update: View }>('/api/v1/self/update', { refreshMs: 10_000 });
  const act = useAction();
  const u = v.data?.update;
  if (!u) return <div className="card pad"><h2 style={{ marginTop: 0 }}>Update this app</h2><ErrorNote error={v.error} /></div>;
  const run = async (fn: () => Promise<unknown>) => {
    if (await act.run(fn)) v.reload();
  };
  const offered = (u.tags?.tags ?? []).filter((t) => t.offered);
  const notOffered = (u.tags?.tags ?? []).filter((t) => !t.offered);
  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Update this app <Badge kind="warn">experimental</Badge></h2>
      <p className="small muted">
        Like your machines: a snapshot of the app&apos;s own VM in Proxmox first, then the update, a check from outside, and a rollback of its own
        VM when the check fails. Only for an installation that runs in a Proxmox guest the app reaches with its own token, and only to a version
        tag of the repository it was cloned from, fetched and verified by this machine after you confirm that address. How it works and what can
        go wrong: docs/self-update.md.
      </p>
      <div className="alert warn small">
        Experimental. Two ways back do not work by themselves yet: when the new version leaves the database unreadable for the previous one, the
        rollback cannot be asked for; and when the app&apos;s own check fails only after the updater&apos;s check passed, nobody asks for it. The
        snapshot is still there in both cases, and the job says so: roll the VM back to it in Proxmox (docs/known-limitations.md has the commands).
        The update by hand (deploy/update.sh) keeps working beside it.
      </div>
      <ErrorNote error={act.error} />
      <dl className="kv small section">
        <dt>Runs</dt><dd>{u.running.version}{u.running.commit ? ` · commit ${u.running.commit.slice(0, 12)}` : ''}</dd>
        <dt>This VM</dt>
        <dd>
          {u.guest ? <>VM {u.guest.vmid} ({u.guest.name}) on {u.guest.node}, found by its SMBIOS UUID through {u.guest.targetName}</> : 'not found yet'}
          {u.identity?.productUuid && <> <button className="small" disabled={act.busy} onClick={() => run(() => api.post('/api/v1/self/update/locate', {}))}>{u.guest ? 'Look again' : 'Find it in Proxmox'}</button></>}
          {u.locateErrors.length > 0 && <div className="faint">{u.locateErrors.join('; ')}</div>}
        </dd>
      </dl>
      {u.unsupported ? <div className="alert info small">{u.unsupported}</div> : (
        <>
          <h3>Where new versions come from</h3>
          {u.confirmedIsOrigin ? (
            <p className="small">
              <Badge kind="ok">confirmed</Badge> <span className="mono wrap-anywhere">{u.confirmedRemote}</span>{' '}
              <button className="small" disabled={act.busy} onClick={() => run(() => api.put('/api/v1/self/update/remote', { remote: null }))}>Stop fetching</button>
            </p>
          ) : (
            <p className="small">
              This installation was cloned from <span className="mono wrap-anywhere">{u.origin}</span>. Nothing is fetched from it until you confirm it.{' '}
              <button className="small" disabled={act.busy || !u.origin} onClick={() => run(() => api.put('/api/v1/self/update/remote', { remote: u.origin }))}>Confirm this address</button>
            </p>
          )}
          {u.confirmedIsOrigin && (
            <>
              <div className="row" style={{ gap: 8 }}>
                <button disabled={act.busy} onClick={() => run(() => api.post('/api/v1/self/update/check', {}))}>Look for new versions</button>
                {u.tags && <span className="small muted">Last looked {formatDate(u.tags.checkedAt)}{u.tags.signers === false ? '; tag signatures are not configured on this machine (git: gpg.ssh.allowedSignersFile)' : ''}</span>}
              </div>
              {u.tags?.error && <div className="alert bad small" style={{ marginTop: 8 }}>{u.tags.error}</div>}
              {u.tags && !u.tags.error && !offered.length && <p className="small muted">No newer verified version. A version is a tag like v1.2.3 that continues this installation&apos;s history.</p>}
              {offered.length > 0 && (
                <div className="table-wrap section"><table className="small">
                  <thead><tr><th>Version</th><th>Commit</th><th>Tagged</th><th>Signature</th><th /></tr></thead>
                  <tbody>
                    {offered.map((t) => (
                      <tr key={t.tag}>
                        <td><b>{t.tag}</b></td>
                        <td className="mono">{t.commit.slice(0, 12)}</td>
                        <td>{formatDate(t.date)}</td>
                        <td>{t.signature === 'good' ? <Badge kind="ok">good</Badge> : 'not configured'}</td>
                        <td className="right">
                          <button className="primary small" disabled={act.busy || !!u.activeJob} onClick={() => {
                            if (!confirm(`Update the app to ${t.tag} (${t.commit.slice(0, 12)})? A snapshot of its own VM is taken first; if the new version fails its check, Proxmox rolls the VM back.`)) return;
                            void act.run(() => api.post<{ jobId: string }>('/api/v1/self/update', { tag: t.tag, commit: t.commit })).then((r) => r && navigate(`/jobs/${r.jobId}`));
                          }}>Update to {t.tag}</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
              {notOffered.length > 0 && <p className="small faint">Not offered: {notOffered.map((t) => `${t.tag} (${!t.newer ? 'not newer' : !t.descendant ? 'not a continuation of the running commit' : 'bad signature'})`).join(', ')}.</p>}
            </>
          )}
        </>
      )}
      {u.activeJob && <p className="small"><Badge kind="info">updating</Badge> <Link to={`/jobs/${u.activeJob.id}`}>The update job</Link></p>}
      {u.lastJob && !u.activeJob && <p className="small muted">Last update: <Link to={`/jobs/${u.lastJob.id}`}>{u.lastJob.summary ?? u.lastJob.status}</Link></p>}
      {u.status?.state === 'rollback_failed' && <div className="alert bad small">The updater could not ask for the rollback: {u.status.reason}. {u.status.what}</div>}
    </div>
  );
}
