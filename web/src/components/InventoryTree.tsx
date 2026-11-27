// The one tree: Proxmox node > guest > targets running in it > containers.
import { createContext, useContext, useState } from 'react';
import { api } from '../api';
import { Link, navigate } from '../router';
import { StateBadges } from './TargetState';
import { useAction } from '../hooks';
import { Badge, ErrorNote, Modal, StatusBadge, TimeAgo } from './ui';
import { KIND_LABEL, type InventoryItem, type InventoryTreeData, type StateSummary, type Target, type TreeTarget } from '../types';
import { BRAND } from '../brand';

function ItemFlags({ item, onChange }: { item: InventoryItem; onChange: () => void }) {
  const { busy, error, run } = useAction();
  const ack = () => run(() => api.post(`/api/v1/inventory/${item.id}/acknowledge`)).then(onChange);
  const forget = () => {
    if (confirm(`Remove ${item.name} from the inventory? It has not been seen since it vanished.`)) {
      void run(() => api.del(`/api/v1/inventory/${item.id}`)).then(onChange);
    }
  };
  return (
    <>
      {item.vanishedAt ? (
        <>
          <Badge kind="bad" title={`Last seen ${new Date(item.lastSeenAt).toLocaleString()}`}>Vanished</Badge>
          <button className="small" onClick={forget} disabled={busy}>Remove</button>
        </>
      ) : item.isNew ? (
        <>
          <Badge kind="info" title={`First seen ${new Date(item.firstSeenAt).toLocaleString()}`}>New</Badge>
          <button className="small" onClick={ack} disabled={busy}>Acknowledge</button>
        </>
      ) : null}
      {error && <span className="small" style={{ color: 'var(--bad)' }}>{error}</span>}
    </>
  );
}

const shortDigest = (d: unknown) => (typeof d === 'string' ? d.replace('sha256:', '').slice(0, 12) : 'local build');

const StatesCtx = createContext<Map<string, StateSummary>>(new Map());

/** Item 39: each guest's newest backup on the backup server, by inventory item id (only when one is set). */
export interface GuestBackupView { last: string | null; ageDays: number | null; verified: 'ok' | 'failed' | null; lacking: boolean; unclear: string | null }
const BackupsCtx = createContext<Map<string, GuestBackupView> | null>(null);
function BackupMeta({ itemId }: { itemId: string }) {
  const map = useContext(BackupsCtx);
  const b = map?.get(itemId);
  if (!map || !b) return null;
  if (b.unclear) return <span title={b.unclear}><Badge kind="warn">backup unclear</Badge></span>;
  if (!b.last) return <Badge kind="warn">no backup</Badge>;
  const age = b.ageDays! < 1 ? 'today' : `${Math.floor(b.ageDays!)} d ago`;
  return <span className="meta">{b.lacking ? <Badge kind="warn">backup {age}</Badge> : `backup ${age}`}{b.verified === 'ok' ? ' · verified' : b.verified === 'failed' ? ' · verify FAILED' : ' · not verified'}</span>;
}

function ContainerUpdate({ hostTargetId, name }: { hostTargetId: string; name: string }) {
  const states = useContext(StatesCtx);
  const [open, setOpen] = useState(false);
  const c = states.get(hostTargetId)?.state?.containers?.find((x) => x.name === name);
  if (!c) return null;
  if (c.updateAvailable) {
    return (
      <>
        <Badge kind="warn" title={`registry ${c.registryDigest?.slice(7, 19)}`}>newer image</Badge>
        <button className="small" onClick={() => setOpen(true)}>Update…</button>
        {open && <ContainerUpdateDialog hostTargetId={hostTargetId} name={name} onClose={() => setOpen(false)} />}
      </>
    );
  }
  if (c.error) return <Badge title={c.error}>not checked</Badge>;
  return c.imageAgeDays !== null ? <span className="meta faint">image {c.imageAgeDays} d old</span> : null;
}

function ContainerUpdateDialog({ hostTargetId, name, onClose }: { hostTargetId: string; name: string; onClose: () => void }) {
  const { busy, error, run } = useAction();
  const start = async (dryRun: boolean) => {
    const res = await run(() => api.post<{ jobs: Array<{ jobId: string }> }>('/api/v1/jobs', { type: 'container_update', targetIds: [hostTargetId], containers: [name], dryRun }));
    if (res) navigate(`/jobs/${res.jobs[0].jobId}`);
  };
  return (
    <Modal title={`Update ${name}`} onClose={onClose} footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button onClick={() => start(true)} disabled={busy}>Dry run</button>
        <button className="primary" onClick={() => start(false)} disabled={busy}>Update now</button>
      </>
    }>
      <ErrorNote error={error} />
      <p>The container's configuration and image are recorded first. If the new image fails its health check, the previous image and configuration come back automatically.</p>
      <div className="alert warn">Image rollback does not undo data changes inside volumes. If the new version migrates its data, restoring the old image does not migrate it back.</div>
      <p className="small muted">For that case, the Docker host can be snapshotted before each batch: Targets &gt; the Docker host &gt; Edit.</p>
    </Modal>
  );
}

function Containers({ items, onChange }: { items: InventoryItem[]; onChange: () => void }) {
  if (!items.length) return null;
  return (
    <ul className="tree">
      {items.map((c) => (
        <li key={c.id}>
          <div className="tree-row">
            <span className="name">{c.name}</span>
            <span className="meta mono">{String(c.data.image)}</span>
            <span className="meta mono" title={String(c.data.digest ?? '')}>{shortDigest(c.data.digest)}</span>
            {c.data.compose ? <Badge title="Updated through its compose project">compose: {String((c.data.compose as { project: string }).project)}</Badge> : null}
            {c.data.self ? <Badge kind="accent" title={`${BRAND.shortName} never updates its own containers`}>{BRAND.shortName}</Badge> : null}
            {c.data.state !== 'running' && <Badge kind="warn">{String(c.data.state)}</Badge>}
            <ContainerUpdate hostTargetId={c.targetId} name={c.name} />
            <ItemFlags item={c} onChange={onChange} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function TargetRows({ list, onChange }: { list: TreeTarget[]; onChange: () => void }) {
  if (!list.length) return null;
  return (
    <ul className="tree">
      {list.map(({ target, containers }) => (
        <li key={target.id}>
          <div className="tree-row">
            <span className="name"><Link to={`/machines/${target.id}`}>{target.name}</Link></span>
            <span className="meta">{KIND_LABEL[target.kind]} machine</span>
            <StatusBadge status={target.status} title={target.statusMessage} />
            {target.kind === 'docker' && <span className="meta">{containers.length} container{containers.length === 1 ? '' : 's'}</span>}
            <TargetStateCell target={target} onChange={onChange} />
          </div>
          <Containers items={containers} onChange={onChange} />
        </li>
      ))}
    </ul>
  );
}

function TargetStateCell({ target, onChange }: { target: Target; onChange: () => void }) {
  const states = useContext(StatesCtx);
  return <StateBadges target={target} summary={states.get(target.id)} onChanged={onChange} />;
}

export function InventoryTree({ data, states, backups = null, onChange }: { data: InventoryTreeData; states: Map<string, StateSummary>; backups?: Map<string, GuestBackupView> | null; onChange: () => void }) {
  return (
    <StatesCtx.Provider value={states}>
      <BackupsCtx.Provider value={backups}>
        <Tree data={data} onChange={onChange} />
      </BackupsCtx.Provider>
    </StatesCtx.Provider>
  );
}

function Tree({ data, onChange }: { data: InventoryTreeData; onChange: () => void }) {
  const { busy, error, run } = useAction();
  const discover = () => run(() => api.post('/api/v1/inventory/discover', {})).then(onChange);

  const empty = !data.hypervisors.length && !data.standalone.length;
  return (
    <div className="card">
      <div className="row between" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
        <div className="row">
          <strong>Inventory</strong>
          {data.counts.new > 0 && <Badge kind="info">{data.counts.new} new</Badge>}
          {data.counts.vanished > 0 && <Badge kind="bad">{data.counts.vanished} vanished</Badge>}
        </div>
        <button className="small" onClick={discover} disabled={busy}>{busy ? 'Discovering…' : 'Discover now'}</button>
      </div>
      <div style={{ padding: '8px 10px' }}>
        <ErrorNote error={error} />
        {empty && <div className="empty">Nothing discovered yet. Add your Proxmox node (or a Docker host) under Machines, Add machine: its guests and containers then appear here by themselves.</div>}
        {data.hypervisors.map((h) => (
          <ul className="tree" key={h.target.id}>
            {h.nodes.length === 0 && (
              <li className="tree-row">
                <span className="name"><Link to={`/machines/${h.target.id}`}>{h.target.name}</Link></span>
                <StatusBadge status={h.target.status} title={h.target.statusMessage} />
                <span className="meta">{h.target.lastDiscoveryError ? `Discovery failed: ${String(h.target.lastDiscoveryError)}` : 'Not discovered yet'}</span>
              </li>
            )}
            {h.nodes.map((n) => (
              <li key={n.item.id}>
                <div className="tree-row">
                  <span className="name">{n.item.name}</span>
                  <span className="meta">Proxmox node · {String(n.item.data.status ?? '')}{n.item.data.ip ? ` · ${String(n.item.data.ip)}` : ''}</span>
                  <StatusBadge status={h.target.status} title={h.target.statusMessage} />
                  <TargetStateCell target={h.target} onChange={onChange} />
                  <span className="meta">discovered <TimeAgo value={h.target.lastDiscoveryAt as string | null} /></span>
                  <span className="meta faint" title="Updates of the node itself are reported here but not applied: host patching is planned, not built yet">host patching: not in this version</span>
                  <ItemFlags item={n.item} onChange={onChange} />
                </div>
                <ul className="tree">
                  {n.guests.map((g) => (
                    <li key={g.item.id} style={g.item.data.template ? { opacity: 0.6 } : undefined}>
                      <div className="tree-row">
                        <span className="faint mono">{String(g.item.data.vmid)}</span>
                        <span className="name">{g.item.name}</span>
                        <span className="meta">
                          {g.item.kind === 'vm' ? 'VM' : 'LXC'}
                          {g.item.data.template ? ' template' : ` · ${String(g.item.data.status)}`}
                          {(g.item.data.ips as string[] | undefined)?.length ? ` · ${(g.item.data.ips as string[]).join(', ')}` : ''}
                        </span>
                        {!g.targets.length && !g.item.data.template && <span className="meta faint">not managed</span>}
                        {!g.item.data.template && <BackupMeta itemId={g.item.id} />}
                        <ItemFlags item={g.item} onChange={onChange} />
                      </div>
                      <TargetRows list={g.targets} onChange={onChange} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ))}
        {data.standalone.length > 0 && (
          <>
            <h3>Not matched to a guest</h3>
            <ul className="tree">
              {data.standalone.map((s) => (
                <li key={s.target.id}>
                  <div className="tree-row">
                    <span className="name"><Link to={`/machines/${s.target.id}`}>{s.target.name}</Link></span>
                    <span className="meta">{KIND_LABEL[s.target.kind]} machine · {s.target.address}</span>
                    <StatusBadge status={s.target.status} title={s.target.statusMessage} />
                    <span className="meta faint">
                      {s.match.reason === 'ambiguous'
                        ? `matches several guests (${s.match.candidates.join(', ')}); link it by hand: the machine's page, Edit`
                        : 'no guest with this address or name (bare metal, or the Proxmox node is not added)'}
                    </span>
                  </div>
                  <Containers items={s.containers} onChange={onChange} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
