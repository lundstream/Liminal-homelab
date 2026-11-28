// State badges for a target (item 4) and the list of its pending updates.
import { useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, Modal, TimeAgo, formatDate } from './ui';
import type { PendingUpdateRow, StateSummary, Target } from '../types';
import { Link } from '../router';

export function StateBadges({ target, summary, onChanged }: { target: Target; summary: StateSummary | undefined; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const first = useAction();
  // A Proxmox node without an SSH key is inventory only (the guide's setup, D-179): it has no
  // package or kernel state, so neither "state failed" nor "Collect now" belongs beside it.
  if (target.kind === 'proxmox' && !target.sshCredentialId) {
    return <span className="meta faint" title="The app reads this node's guests through its API; package and kernel state would need an SSH key.">inventory only</span>;
  }
  // Collecting must always be one click away, also before the first collection and when the
  // last one said "up to date" (D-159: after rolling a VM back by hand there was no way to
  // reach "Collect now").
  if (!summary) {
    return (
      <>
        <span className="meta faint">state not collected yet</span>{' '}
        <button className="link small" disabled={first.busy} onClick={() => void first.run(() => api.post(`/api/v1/targets/${target.id}/collect`)).then((r) => r && onChanged?.())}>
          {first.busy ? 'Collecting…' : 'Collect now'}
        </button>
      </>
    );
  }
  const s = summary.state;
  return (
    <>
      {!summary.ok && <Badge kind="bad" title={summary.error ?? ''}>state failed</Badge>}
      {s && (
        <>
          {summary.pending > 0 ? (
            <button className="link small" onClick={() => setOpen(true)} title="Show pending updates">
              {target.kind === 'docker' ? `${summary.pending} image update${summary.pending > 1 ? 's' : ''}` : `${summary.pending} update${summary.pending > 1 ? 's' : ''}`}
              {summary.security > 0 && ` (${summary.security} security)`}
            </button>
          ) : (
            <button className="link small" onClick={() => setOpen(true)} title="Show pending updates; collect again">up to date</button>
          )}
          {s.rebootRequired && <Badge kind="warn">reboot needed</Badge>}
          {s.os?.eol?.isEol && <Badge kind="bad" title={s.os.eol.note}>end of life</Badge>}
          {s.proxmox?.majorUpgradeAvailable && <Badge kind="info" title="Major upgrades are never performed automatically">PVE {s.proxmox.majorUpgradeAvailable} available</Badge>}
          {s.warnings.length > 0 && <Badge kind="warn" title={s.warnings.join('\n')}>{s.warnings.length} warning{s.warnings.length > 1 ? 's' : ''}</Badge>}
        </>
      )}
      {open && <UpdatesDialog target={target} summary={summary} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </>
  );
}

function UpdatesDialog({ target, summary, onClose, onChanged }: { target: Target; summary: StateSummary; onClose: () => void; onChanged?: () => void }) {
  return (
    <Modal title={`Pending updates: ${target.name}`} onClose={onClose} wide="page" footer={<button className="primary" onClick={onClose}>Close</button>}>
      <UpdatesPanel target={target} summary={summary} onChanged={onChanged} />
    </Modal>
  );
}

/** Item 53: the pending updates of a machine with what they fix, in the dialog and on the machine's own page. */
export function UpdatesPanel({ target, summary, onChanged }: { target: Target; summary: StateSummary | undefined; onChanged?: () => void }) {
  const list = useApi<{ updates: PendingUpdateRow[] }>(`/api/v1/targets/${target.id}/updates`);
  const { busy, error, run } = useAction();
  const s = summary?.state ?? null;
  const collect = async () => {
    if (await run(() => api.post(`/api/v1/targets/${target.id}/collect`))) {
      list.reload();
      onChanged?.();
    }
  };
  const release = async (u: PendingUpdateRow) => {
    if (!confirm(`Offer ${u.name} ${short(u.newVersion)} again? It was rolled back before; the next job will try it again.`)) return;
    if (await run(() => api.del(`/api/v1/pending-updates/${u.id}/hold`))) {
      list.reload();
      onChanged?.();
    }
  };
  // One rollback of a whole upgrade holds every version it tried (126 on the lab's scenario B);
  // releasing them one by one is not a way to try again (D-170). Each release is its own audited call.
  const held = (list.data?.updates ?? []).filter((u) => u.heldAt);
  const releaseAll = async () => {
    if (!confirm(`Offer all ${held.length} held-back versions again? They were rolled back before; the next job will try them again.`)) return;
    const ok = await run(async () => {
      for (const u of held) await api.del(`/api/v1/pending-updates/${u.id}/hold`);
      return true;
    });
    if (ok) {
      list.reload();
      onChanged?.();
    }
  };
  return (
    <>
      <div className="row section updates-actions">
        <span className="small muted" style={{ marginRight: 'auto' }}>{summary?.collectedAt ? <>Collected <TimeAgo value={summary.collectedAt} /></> : 'Not collected yet'}</span>
        {held.length > 1 && <button onClick={releaseAll} disabled={busy}>Offer all {held.length} again</button>}
        <button onClick={collect} disabled={busy}>{busy ? 'Collecting…' : 'Collect now'}</button>
      </div>
      <ErrorNote error={error || list.error} />
      {s?.os && (
        <dl className="kv section">
          <dt>System</dt>
          <dd>{s.os.name}{s.os.build ? ` (build ${s.os.build})` : ''}{s.os.kernel ? `, kernel ${s.os.kernel}` : ''}</dd>
          {s.os.eol && (<><dt>Support</dt><dd>{s.os.eol.note}</dd></>)}
          {s.proxmox && (<><dt>Kernel</dt><dd>running {s.proxmox.runningKernel}{s.proxmox.kernelUpgradePending ? `, ${s.proxmox.newestKernel} installed (reboot pending)` : ''}; root on {s.proxmox.rootIsZfs ? 'ZFS' : s.proxmox.rootFsType}</dd></>)}
          {s.packageManager === 'wua' && (<><dt>Last install</dt><dd>{formatDate(s.lastInstallAt)}</dd></>)}
        </dl>
      )}
      <FixesSummary updates={list.data?.updates ?? []} />
      <div className="table-wrap">
        <table className="small">
          <thead>
            <tr>
              {target.kind === 'docker' ? <th>Container</th> : <th>Package / update</th>}
              <th>Current</th>
              <th>New</th>
              <th>Security</th>
              <th>First seen</th>
            </tr>
          </thead>
          <tbody>
            {byKnownExploited(list.data?.updates ?? []).map((u) => (
              <tr key={u.id}>
                <td>
                  <span style={{ fontWeight: 550 }}>{u.name}</span>
                  {u.data.title && <div className="faint">{u.data.title}</div>}
                  {!u.fixes && u.data.cves && u.data.cves.length > 0 && <div className="faint mono wrap-anywhere">{u.data.cves.join(', ')}</div>}
                  {u.fixes && u.fixes.cves.length > 0 && (
                    <div className="small" style={{ marginTop: 2 }}>
                      {u.fixes.kev.length > 0 && <><Badge kind="bad" title="In CISA's catalogue of known exploited vulnerabilities">known exploited</Badge> <span className="wrap-anywhere" style={{ color: 'var(--bad)' }}>{u.fixes.kev.join(', ')}</span>{' '}</>}
                      <span className="faint wrap-anywhere" title={`${u.fixes.source}, fetched ${formatDate(u.fixes.fetchedAt)}`}>
                        fixes {u.fixes.cves.length === 1 ? u.fixes.cves[0] : `${u.fixes.cves.length} CVEs (${u.fixes.cves.slice(0, 3).join(', ')}${u.fixes.cves.length > 3 ? ', …' : ''})`}
                      </span>
                    </div>
                  )}
                </td>
                <td className="mono">{short(u.currentVersion)}</td>
                <td className="mono">
                  {short(u.newVersion)}
                  {u.heldAt && (
                    <div className="row" style={{ gap: 6, marginTop: 4 }}>
                      <Badge kind="bad" title="This version was part of a run that was rolled back; which package made it fail is not known, so every version in the run is skipped until you release it. A newer version is offered as usual.">held back</Badge>
                      {u.heldByJobId && <Link to={`/jobs/${u.heldByJobId}`} className="small">job</Link>}
                      <button className="small" disabled={busy} onClick={() => release(u)}>Offer again</button>
                    </div>
                  )}
                </td>
                <td>{u.security ? <Badge kind="warn">{u.severity || 'security'}</Badge> : <span className="faint">–</span>}</td>
                <td className="nowrap"><TimeAgo value={u.firstSeenAt} /></td>
              </tr>
            ))}
            {list.data && !list.data.updates.length && (
              <tr><td colSpan={5} className="empty">Nothing pending at the last collection. <b>Collect now</b> reads the machine again.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

const short = (v: string | null) => (!v ? '–' : v.startsWith('sha256:') ? v.slice(7, 19) : v);

/** Item 47: the updates that fix a known exploited vulnerability first, then those with known CVEs, then the rest as listed. */
function byKnownExploited(list: PendingUpdateRow[]): PendingUpdateRow[] {
  const rank = (u: PendingUpdateRow) => (u.fixes?.kev.length ? 2 : u.fixes?.cves.length ? 1 : 0);
  return [...list].sort((a, b) => rank(b) - rank(a));
}

/**
 * Item 47: what is known about the CVEs these updates fix, from which source and when. It never
 * says the machine is free of vulnerabilities: only what a source says the waiting updates fix.
 */
function FixesSummary({ updates }: { updates: PendingUpdateRow[] }) {
  const withFixes = updates.filter((u) => u.fixes && u.fixes.cves.length);
  if (!withFixes.length) return null;
  const cves = new Set(withFixes.flatMap((u) => u.fixes!.cves));
  const kev = [...new Set(withFixes.flatMap((u) => u.fixes!.kev))].sort();
  const kevUpdates = withFixes.filter((u) => u.fixes!.kev.length);
  const sources = [...new Set(withFixes.map((u) => u.fixes!.source))];
  const oldest = withFixes.map((u) => u.fixes!.fetchedAt).sort()[0];
  return (
    <div className={`alert ${kev.length ? 'bad' : 'info'}`}>
      {kev.length > 0
        ? <><strong>{kevUpdates.length === 1 ? '1 pending update fixes' : `${kevUpdates.length} pending updates fix`} a known exploited vulnerability</strong> ({kev.join(', ')}, in CISA's catalogue). </>
        : null}
      {withFixes.length === 1 ? '1 update' : `${withFixes.length} updates`} here fix {cves.size === 1 ? '1 known CVE' : `${cves.size} known CVEs`}. Source: {sources.join(', ')}, fetched {formatDate(oldest)}. Updates without a CVE here are not known to be safe: no source named one for them.
    </div>
  );
}
