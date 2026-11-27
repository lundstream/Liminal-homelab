import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, CheckList, CopyButton, ErrorNote, Modal, StatusBadge, TimeAgo, formatDate } from '../components/ui';
import { KIND_LABEL, type ConnectionTest, type Credential, type Target, type TargetKind, type TrustedIdentity } from '../types';
import type { PageProps } from '../components/Shell';
import { BRAND } from '../brand';
import { useZones, ZoneSelect } from '../zones';
import { HealthChecksDialog, HelperDialog, PatchDialog, PreflightDialog } from '../components/TargetActions';
import { NextStepHint } from '../components/NextSteps';
import { Link, navigate, useLocation } from '../router';

type Tab = 'targets' | 'credentials' | 'trust';
const NEW_KEY = '__new__';

export function TargetsPage(_props: PageProps) {
  // Item 53: /machines?tab=credentials (the search) opens a tab; a click keeps the address in step.
  const { query } = useLocation();
  const asked = query.get('tab');
  const [tab, setTab] = useState<Tab>(asked === 'credentials' || asked === 'trust' ? asked : 'targets');
  useEffect(() => {
    if (asked === 'credentials' || asked === 'trust' || asked === null) setTab(asked ?? 'targets');
  }, [asked]);
  const pick = (t: Tab) => {
    setTab(t);
    navigate(t === 'targets' ? location.pathname : `${location.pathname}?tab=${t}`, { replace: true });
  };
  return (
    <>
      <h1>Machines</h1>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'targets'} className={tab === 'targets' ? 'active' : ''} onClick={() => pick('targets')}>Machines</button>
        <button role="tab" aria-selected={tab === 'credentials'} className={tab === 'credentials' ? 'active' : ''} onClick={() => pick('credentials')}>Credentials</button>
        <button role="tab" aria-selected={tab === 'trust'} className={tab === 'trust' ? 'active' : ''} onClick={() => pick('trust')}>Trusted identities</button>
      </div>
      {tab === 'targets' && <TargetsTab />}
      {tab === 'credentials' && <CredentialsTab />}
      {tab === 'trust' && <TrustTab />}
    </>
  );
}

function PublicKeyBlock({ cred, targetUser }: { cred: Credential; targetUser?: string }) {
  return (
    <>
      <p className="small muted">
        Add this line to <code>~/.ssh/authorized_keys</code> of <code>{targetUser ?? cred.username}</code> (Linux, Proxmox node), or to{' '}
        <code>C:\ProgramData\ssh\administrators_authorized_keys</code> on Windows. Setup guides: docs/least-privilege.md.
      </p>
      <pre className="log">{cred.publicInfo.publicKey}</pre>
      <div className="row" style={{ marginTop: 8 }}>
        <CopyButton text={cred.publicInfo.publicKey ?? ''} label="Copy public key" />
        <span className="small faint mono">{cred.publicInfo.fingerprint}</span>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
function TargetsTab() {
  const targets = useApi<{ targets: Target[] }>('/api/v1/targets');
  const creds = useApi<{ credentials: Credential[] }>('/api/v1/credentials');
  const zones = useZones();
  const [editing, setEditing] = useState<Target | 'new' | null>(null);
  const [testing, setTesting] = useState<Target | null>(null);
  const [installKey, setInstallKey] = useState<{ target: Target; key: Credential } | null>(null);
  const [moving, setMoving] = useState<Target | null>(null);
  const [action, setAction] = useState<{ kind: 'patch' | 'checks' | 'helper' | 'preflight'; target: Target } | null>(null);

  const reloadAll = () => {
    targets.reload();
    creds.reload();
    zones.reload();
  };
  // Item 37: the Status page links to a machine as /targets?focus=<id>.
  const focus = useLocation().query.get('focus');
  const loaded = !!targets.data;
  useEffect(() => {
    if (focus && loaded) document.getElementById(`target-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus, loaded]);

  return (
    <>
      <div className="row between section">
        <p className="muted small" style={{ margin: 0 }}>
          {BRAND.shortName} connects out to each machine; nothing is installed on them. Add the Proxmox node first, then the guests. A name opens everything the app knows about that machine.
        </p>
        <button className="primary" onClick={() => setEditing('new')}>Add machine</button>
      </div>
      <ErrorNote error={targets.error} />
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              {zones.multi && <th>Zone</th>}
              <th>Address</th>
              <th>Connection</th>
              <th>Last checked</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {targets.data?.targets.map((t) => (
              <tr key={t.id} id={`target-${t.id}`} className={focus === t.id ? 'focused' : undefined}>
                <td style={{ fontWeight: 550 }}><Link to={`/machines/${t.id}`}>{t.name}</Link></td>
                <td>{KIND_LABEL[t.kind]}</td>
                {zones.multi && <td>{zones.name(t.zoneId)}</td>}
                <td className="mono">
                  {t.address}
                  {t.kind !== 'proxmox' && t.port !== 22 ? `:${t.port}` : ''}
                </td>
                <td>
                  <StatusBadge status={t.status} title={t.statusMessage} />
                  {t.status !== 'ok' && t.statusMessage && <div className="small muted">{t.statusMessage}</div>}
                </td>
                <td className="nowrap"><TimeAgo value={t.lastCheckedAt} /></td>
                <td className="right nowrap">
                  {(t.kind === 'linux' || t.kind === 'windows') && <><button className="small" onClick={() => setAction({ kind: 'patch', target: t })}>Patch</button>{' '}</>}
                  {t.kind !== 'proxmox' && <><button className="small" onClick={() => setAction({ kind: 'checks', target: t })}>Checks</button>{' '}</>}
                  {t.kind === 'windows' && <><button className="small" onClick={() => setAction({ kind: 'helper', target: t })}>Helper</button>{' '}</>}
                  <button className="small" onClick={() => setTesting(t)}>Test</button>{' '}
                  <button className="small" onClick={() => setAction({ kind: 'preflight', target: t })} title="Read-only: will a patch job work here? Changes nothing">Preflight</button>{' '}
                  <button className="small" onClick={() => setEditing(t)}>Edit</button>
                  {zones.multi && <>{' '}<button className="small" onClick={() => setMoving(t)}>Move</button></>}
                </td>
              </tr>
            ))}
            {targets.data && !targets.data.targets.length && (
              <tr>
                <td colSpan={7} className="empty">No machines yet. Start with your Proxmox node: <b>Add machine</b>, type <i>Proxmox node</i>, with an API token (docs/setup-proxmox.md). Then add each Linux or Windows guest the same way; the app finds which VM each one is.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {editing && (
        <TargetForm
          target={editing === 'new' ? null : editing}
          credentials={creds.data?.credentials ?? []}
          onClose={() => setEditing(null)}
          onSaved={(t, isNew, key) => {
            setEditing(null);
            reloadAll();
            if (isNew && key) setInstallKey({ target: t, key });
            else if (isNew) setTesting(t);
          }}
        />
      )}
      {installKey && (
        <Modal title={`Install the key for ${installKey.target.name}`} onClose={() => setInstallKey(null)} wide footer={
          <>
            <button onClick={() => setInstallKey(null)}>Later</button>
            <button className="primary" onClick={() => { setTesting(installKey.target); setInstallKey(null); }}>I installed it: test the connection</button>
          </>
        }>
          <p>A new key was generated for this machine alone. Install its public half on the machine, then test.</p>
          <PublicKeyBlock cred={installKey.key} />
        </Modal>
      )}
      {moving && <MoveTargetDialog target={moving} credentials={creds.data?.credentials ?? []} onClose={() => setMoving(null)} onMoved={() => { setMoving(null); reloadAll(); }} />}
      {testing && <TestDialog target={testing} onClose={() => { setTesting(null); targets.reload(); }} />}
      {action?.kind === 'patch' && <PatchDialog target={action.target} onClose={() => setAction(null)} />}
      {action?.kind === 'checks' && <HealthChecksDialog target={action.target} onClose={() => setAction(null)} />}
      {action?.kind === 'helper' && <HelperDialog target={action.target} onClose={() => { setAction(null); targets.reload(); }} />}
      {action?.kind === 'preflight' && <PreflightDialog target={action.target} onClose={() => { setAction(null); targets.reload(); }} />}
    </>
  );
}

function CredentialOptions({ list }: { list: Credential[] }) {
  return (
    <>
      {list.map((c) => (
        <option key={c.id} value={c.id}>{c.name} ({c.username})</option>
      ))}
    </>
  );
}

export function TargetForm(props: {
  target: Target | null;
  credentials: Credential[];
  onClose: () => void;
  onSaved: (t: Target, isNew: boolean, generatedKey: Credential | null) => void;
}) {
  const t = props.target;
  const zones = useZones();
  const [zoneId, setZoneId] = useState(t?.zoneId ?? zones.defaultId ?? '');
  const [kind, setKind] = useState<TargetKind>(t?.kind ?? 'linux');
  const [name, setName] = useState(t?.name ?? '');
  const [address, setAddress] = useState(t?.address ?? '');
  const [port, setPort] = useState(String(t?.port ?? 22));
  // Per-target keys are the default for new targets (decisions D-041).
  const [credentialId, setCredentialId] = useState(t ? (t.credentialId ?? '') : NEW_KEY);
  const [sshCredentialId, setSshCredentialId] = useState(t ? (t.sshCredentialId ?? '') : NEW_KEY);
  const [newKeyUser, setNewKeyUser] = useState('liminal');
  const [apiPort, setApiPort] = useState(String(t?.settings.apiPort ?? 8006));
  const [dockerSocket, setDockerSocket] = useState(t?.settings.dockerSocket ?? '');
  const [hostSnapshot, setHostSnapshot] = useState(!!t?.settings.snapshotHostBeforeBatch);
  // Off by default: new containers get no ring unless the owner picks one here (item 18a).
  const [newContainerRing, setNewContainerRing] = useState(t?.settings.newContainerRingId ?? '');
  // Tags pick machines for schedules (item 16.1).
  const [tags, setTags] = useState((t?.settings.tags ?? []).join(' '));
  const rings = useApi<{ rings: Array<{ id: string; name: string; zoneId: string | null }> }>(kind === 'docker' ? '/api/v1/rings' : null);
  const [guestLink, setGuestLink] = useState<string>(t?.guestLinkManual ? String(t.guestItemId ?? '') : 'auto');
  const guests = useApi<{ guests: Array<{ id: string; name: string; kind: string; data: Record<string, unknown> }> }>(t && t.kind !== 'proxmox' ? '/api/v1/inventory/guests' : null);
  const { busy, error, run } = useAction();

  const inZone = props.credentials.filter((c) => c.zoneId === zoneId);
  const tokenCreds = inZone.filter((c) => c.kind === 'proxmox_token');
  const keyCreds = inZone.filter((c) => c.kind === 'ssh_key');
  const wantsNewKey = !t && (kind === 'proxmox' ? sshCredentialId === NEW_KEY : credentialId === NEW_KEY);

  const save = async () => {
    const settings: Record<string, unknown> = {};
    if (kind === 'proxmox') {
      settings.apiPort = Number(apiPort) || 8006;
      settings.sshPort = Number(port) || 22;
    }
    if (kind === 'docker' && dockerSocket) settings.dockerSocket = dockerSocket;
    if (kind === 'docker') settings.snapshotHostBeforeBatch = hostSnapshot;
    if (kind === 'docker') settings.newContainerRingId = newContainerRing || null;
    if (kind === 'linux' || kind === 'windows') settings.tags = tags.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    const res = await run(async () => {
      if (!t) {
        const body = {
          kind, name, address, port: Number(port) || 22, zoneId, settings,
          credentialId: kind === 'proxmox' ? credentialId : (credentialId === NEW_KEY ? null : credentialId),
          sshCredentialId: kind === 'proxmox' ? (sshCredentialId === NEW_KEY || !sshCredentialId ? null : sshCredentialId) : null,
          ...(wantsNewKey ? { newKey: { username: newKeyUser } } : {}),
        };
        return api.post<{ target: Target; generatedKey: Credential | null }>('/api/v1/targets', body);
      }
      const body = {
        name, address, port: Number(port) || 22, settings,
        credentialId: credentialId || null,
        sshCredentialId: kind === 'proxmox' ? sshCredentialId || null : undefined,
      };
      const saved = await api.patch<{ target: Target }>(`/api/v1/targets/${t.id}`, body);
      const wanted = guestLink === 'auto' ? null : guestLink;
      if (t.kind !== 'proxmox' && wanted !== (t.guestLinkManual ? t.guestItemId : null)) {
        return { ...(await api.put<{ target: Target }>(`/api/v1/targets/${t.id}/guest`, { guestItemId: wanted })), generatedKey: null };
      }
      return { ...saved, generatedKey: null };
    });
    if (res) props.onSaved(res.target, !t, res.generatedKey);
  };

  const remove = async () => {
    if (!t || !confirm(`Delete ${t.name} from the app? Its history stays in the audit log. A key made for this machine alone is deleted with it; remove its public half from the machine yourself.`)) return;
    const res = await run(() => api.del(`/api/v1/targets/${t.id}`));
    if (res) props.onSaved(t, false, null);
  };

  const credReady = kind === 'proxmox' ? !!credentialId && credentialId !== NEW_KEY : !!credentialId;
  return (
    <Modal
      title={t ? `Edit ${t.name}` : 'Add machine'}
      onClose={props.onClose}
      footer={
        <>
          {t && <button className="danger" onClick={remove} disabled={busy} style={{ marginRight: 'auto' }}>Delete</button>}
          <button onClick={props.onClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={busy || !name || !address || (!t && !credReady) || (wantsNewKey && !newKeyUser)}>
            {t ? 'Save' : 'Add machine'}
          </button>
        </>
      }
    >
      <ErrorNote error={error} />
      <div className="form-grid">
        <div className="field">
          <label>Type</label>
          <select value={kind} disabled={!!t} onChange={(e) => {
            const k = e.target.value as TargetKind;
            setKind(k);
            setCredentialId(k === 'proxmox' ? '' : NEW_KEY);
          }}>
            {(Object.keys(KIND_LABEL) as TargetKind[]).map((k) => (
              <option key={k} value={k}>{KIND_LABEL[k]}</option>
            ))}
          </select>
        </div>
        {!t && <ZoneSelect value={zoneId} onChange={(z) => { setZoneId(z); if (kind === 'proxmox') setCredentialId(''); }} />}
        <div className="field">
          <label>Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'proxmox' ? 'pve' : 'docker01'} />
        </div>
        <div className="field">
          <label>Address</label>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="192.168.1.10 or host.lan" />
        </div>
        <div className="field">
          <label>{kind === 'proxmox' ? 'SSH port of the node' : 'SSH port'}</label>
          <input value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
        </div>
        {(kind === 'linux' || kind === 'windows') && (
          <div className="field">
            <label>Tags (optional)</label>
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="web lab" />
            <div className="hint">Separated by spaces. Schedules can pick machines by tag; Proxmox tags of the linked guest count too.</div>
          </div>
        )}
        {kind === 'proxmox' && (
          <div className="field">
            <label>API port</label>
            <input value={apiPort} onChange={(e) => setApiPort(e.target.value)} inputMode="numeric" />
          </div>
        )}
        {kind === 'proxmox' ? (
          <>
            <div className="field">
              <label>API token</label>
              <select value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
                <option value="">Choose…</option>
                <CredentialOptions list={tokenCreds} />
              </select>
              {!tokenCreds.length && <div className="hint">Create the token first (Credentials tab, docs/least-privilege.md).</div>}
            </div>
            <div className="field">
              <label>SSH key for the node</label>
              <select value={sshCredentialId} onChange={(e) => setSshCredentialId(e.target.value)}>
                {!t && <option value={NEW_KEY}>New key for this node (recommended)</option>}
                <option value="">None (inventory only, no host patching)</option>
                <CredentialOptions list={keyCreds} />
              </select>
            </div>
          </>
        ) : (
          <div className="field">
            <label>SSH key</label>
            <select value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
              {!t && <option value={NEW_KEY}>New key for this machine (recommended)</option>}
              {t && <option value="">Choose…</option>}
              <CredentialOptions list={keyCreds} />
            </select>
          </div>
        )}
        {wantsNewKey && (
          <div className="field">
            <label>SSH user on the machine</label>
            <input value={newKeyUser} onChange={(e) => setNewKeyUser(e.target.value)} placeholder="liminal, root or Administrator" />
          </div>
        )}
        {kind === 'docker' && (
          <div className="field">
            <label>Docker socket</label>
            <input value={dockerSocket} onChange={(e) => setDockerSocket(e.target.value)} placeholder="/var/run/docker.sock" />
          </div>
        )}
      </div>
      {wantsNewKey && <p className="small muted">A key is generated for this machine alone. You will see its public half to install before the first test.</p>}
      {t && kind !== 'proxmox' && (
        <div className="field">
          <label>Runs in Proxmox guest</label>
          <select value={guestLink} onChange={(e) => setGuestLink(e.target.value)}>
            <option value="auto">Match automatically (by IP or host name)</option>
            {guests.data?.guests.map((g) => (
              <option key={g.id} value={g.id}>{String(g.data.vmid)} {g.name} ({g.kind === 'vm' ? 'VM' : 'LXC'})</option>
            ))}
          </select>
          <div className="hint">The guest provides the snapshot that makes patching this machine safe.</div>
        </div>
      )}
      {kind === 'windows' && <p className="small muted">Windows needs OpenSSH Server and the key in administrators_authorized_keys. See docs/setup-windows.md.</p>}
      {kind === 'docker' && (
        <>
          <label className="check field">
            <input type="checkbox" checked={hostSnapshot} onChange={(e) => setHostSnapshot(e.target.checked)} />
            Snapshot the Docker host VM before each batch of container updates
          </label>
          <div className="field">
            <label>New containers on this host join</label>
            <select value={newContainerRing} onChange={(e) => setNewContainerRing(e.target.value)}>
              <option value="">No ring (I assign each one myself)</option>
              {rings.data?.rings.filter((r) => !r.zoneId || r.zoneId === zoneId).map((r) => (
                <option key={r.id} value={r.id}>Ring {r.name}</option>
              ))}
            </select>
            <div className="hint">
              Applies to containers found from now on; existing containers keep their ring. Without a ring a container is listed but never
              updated automatically.
            </div>
          </div>
          <p className="small muted">
            Container rollback restores the previous image and configuration, not data inside volumes. The host snapshot is a manual
            fallback for that case (kept 24 hours). The SSH user must be allowed to use the Docker socket (docker group). Portainer is not
            needed.
          </p>
        </>
      )}
    </Modal>
  );
}

function MoveTargetDialog({ target, credentials, onClose, onMoved }: { target: Target; credentials: Credential[]; onClose: () => void; onMoved: () => void }) {
  const zones = useZones();
  const others = zones.zones.filter((z) => z.id !== target.zoneId);
  const [zoneId, setZoneId] = useState(others[0]?.id ?? '');
  const [credentialId, setCredentialId] = useState('');
  const [sshCredentialId, setSshCredentialId] = useState('');
  const { busy, error, run } = useAction();
  const inZone = credentials.filter((c) => c.zoneId === zoneId);
  const main = inZone.filter((c) => c.kind === (target.kind === 'proxmox' ? 'proxmox_token' : 'ssh_key'));
  const keys = inZone.filter((c) => c.kind === 'ssh_key');

  const move = async () => {
    const body = { zoneId, credentialId: credentialId || null, sshCredentialId: target.kind === 'proxmox' ? sshCredentialId || null : null };
    if (await run(() => api.post(`/api/v1/targets/${target.id}/move`, body))) onMoved();
  };

  return (
    <Modal title={`Move ${target.name} to another zone`} onClose={onClose} footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={move} disabled={busy || !zoneId}>Move</button>
      </>
    }>
      <ErrorNote error={error} />
      <div className="alert warn">
        Credentials never cross zones. The machine loses its current credential binding and must pass a new connection test before
        anything runs against it.
      </div>
      <div className="field">
        <label>New zone</label>
        <select value={zoneId} onChange={(e) => { setZoneId(e.target.value); setCredentialId(''); setSshCredentialId(''); }}>
          {others.map((z) => <option key={z.id} value={z.id}>{zones.name(z.id)}</option>)}
        </select>
      </div>
      <div className="field">
        <label>{target.kind === 'proxmox' ? 'API token in the new zone' : 'SSH key in the new zone'}</label>
        <select value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
          <option value="">None for now</option>
          <CredentialOptions list={main} />
        </select>
      </div>
      {target.kind === 'proxmox' && (
        <div className="field">
          <label>SSH key for the node in the new zone</label>
          <select value={sshCredentialId} onChange={(e) => setSshCredentialId(e.target.value)}>
            <option value="">None for now</option>
            <CredentialOptions list={keys} />
          </select>
        </div>
      )}
    </Modal>
  );
}

export function TestDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const { busy, error, run } = useAction();
  const started = useRef(false);

  const test = async () => {
    const res = await run(() => api.post<{ result: ConnectionTest }>(`/api/v1/targets/${target.id}/test`));
    if (res) setResult(res.result);
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void test();
  }, []);

  const trust = async () => {
    if (!result?.needsTrust) return;
    const ok = await run(() => api.post('/api/v1/trust', result.needsTrust));
    if (ok) await test();
  };

  const nt = result?.needsTrust;
  return (
    <Modal title={`Connection test: ${target.name}`} onClose={onClose} wide footer={
      <>
        <button onClick={test} disabled={busy}>Test again</button>
        <button className="primary" onClick={onClose}>Close</button>
      </>
    }>
      <ErrorNote error={error} />
      {busy && !result && <p className="muted">Connecting to {target.address}…</p>}
      {result && (
        <>
          <div className={`alert ${result.ok ? 'ok' : nt ? 'warn' : 'bad'}`}>
            <strong>{result.ok ? 'Connected. ' : nt ? 'Confirm identity. ' : 'Failed. '}</strong>
            {result.message}
          </div>
          {result.hint && !result.ok && <p className="small muted">{result.hint}</p>}
          {result.ok && <NextStepHint />}
          {nt && (
            <div className="card pad section">
              {nt.changed && (
                <div className="alert bad">
                  The {nt.kind === 'ssh' ? 'host key' : 'certificate'} is different from the one trusted before. Only accept it if you
                  know the machine was reinstalled or its certificate renewed.
                </div>
              )}
              <p>
                {nt.kind === 'ssh' ? 'SSH host key' : 'TLS certificate'} of <span className="mono">{nt.host}:{nt.port}</span>:
              </p>
              <p className="mono" style={{ wordBreak: 'break-all' }}>{nt.fingerprint}</p>
              <p className="small muted">
                {nt.kind === 'ssh'
                  ? 'Compare it on the machine: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub (Windows: C:\\ProgramData\\ssh\\ssh_host_ed25519_key.pub).'
                  : 'Compare it in the Proxmox UI: node > System > Certificates > pve-ssl.pem, fingerprint.'}
              </p>
              <button className={nt.changed ? 'danger' : 'primary'} onClick={trust} disabled={busy}>
                {nt.changed ? 'Replace the trusted identity' : 'Trust and continue'}
              </button>
            </div>
          )}
          <CheckList checks={result.checks} />
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
function CredentialsTab() {
  const creds = useApi<{ credentials: Credential[] }>('/api/v1/credentials');
  const zones = useZones();
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<Credential | null>(null);
  const [moving, setMoving] = useState<Credential | null>(null);
  const { error, run } = useAction();

  const remove = async (c: Credential) => {
    if (!confirm(`Delete credential ${c.name}?`)) return;
    if (await run(() => api.del(`/api/v1/credentials/${c.id}`))) creds.reload();
  };

  return (
    <>
      <div className="row between section">
        <p className="muted small" style={{ margin: 0 }}>
          Secrets are encrypted at rest with a key that lives outside the database. They are never shown again after saving.
        </p>
        <button className="primary" onClick={() => setAdding(true)}>Add credential</button>
      </div>
      <ErrorNote error={error || creds.error} />
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              {zones.multi && <th>Zone</th>}
              <th>User / token id</th>
              <th>Fingerprint</th>
              <th>Used by</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {creds.data?.credentials.map((c) => (
              <tr key={c.id}>
                <td style={{ fontWeight: 550 }}>{c.name}</td>
                <td>{c.kind === 'ssh_key' ? 'SSH key' : 'Proxmox API token'}</td>
                {zones.multi && <td>{zones.name(c.zoneId)}</td>}
                <td className="mono">{c.username}</td>
                <td className="mono small">{c.publicInfo.fingerprint ?? '–'}</td>
                <td>{c.usedBy}</td>
                <td className="right nowrap">
                  {c.publicInfo.publicKey && <button className="small" onClick={() => setShown(c)}>Public key</button>}{' '}
                  {zones.multi && <><button className="small" onClick={() => setMoving(c)}>Move</button>{' '}</>}
                  <button className="small danger" onClick={() => remove(c)} disabled={c.usedBy > 0}>Delete</button>
                </td>
              </tr>
            ))}
            {creds.data && !creds.data.credentials.length && (
              <tr>
                <td colSpan={7} className="empty">No credentials yet. A machine reached over SSH gets a key of its own when you add it; a Proxmox API token is added here first (docs/setup-proxmox.md).</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {adding && (
        <CredentialForm
          onClose={() => setAdding(false)}
          onSaved={(c) => {
            setAdding(false);
            creds.reload();
            zones.reload();
            if (c.publicInfo.generated) setShown(c);
          }}
        />
      )}
      {shown && (
        <Modal title={`Public key: ${shown.name}`} onClose={() => setShown(null)} wide>
          <PublicKeyBlock cred={shown} />
        </Modal>
      )}
      {moving && <MoveCredentialDialog cred={moving} onClose={() => setMoving(null)} onMoved={() => { setMoving(null); creds.reload(); zones.reload(); }} />}
    </>
  );
}

function MoveCredentialDialog({ cred, onClose, onMoved }: { cred: Credential; onClose: () => void; onMoved: () => void }) {
  const zones = useZones();
  const others = zones.zones.filter((z) => z.id !== cred.zoneId);
  const [zoneId, setZoneId] = useState(others[0]?.id ?? '');
  const { busy, error, run } = useAction();
  const move = async () => {
    if (await run(() => api.post(`/api/v1/credentials/${cred.id}/move`, { zoneId }))) onMoved();
  };
  return (
    <Modal title={`Move ${cred.name} to another zone`} onClose={onClose} footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={move} disabled={busy || !zoneId}>Move</button>
      </>
    }>
      <ErrorNote error={error} />
      {cred.usedBy > 0 && (
        <div className="alert warn">
          {cred.usedBy} machine{cred.usedBy > 1 ? 's use' : ' uses'} this credential. Credentials never cross zones, so they lose it and need a
          new credential and a new connection test.
        </div>
      )}
      <div className="field">
        <label>New zone</label>
        <select value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
          {others.map((z) => <option key={z.id} value={z.id}>{zones.name(z.id)}</option>)}
        </select>
      </div>
    </Modal>
  );
}

function CredentialForm({ onClose, onSaved }: { onClose: () => void; onSaved: (c: Credential) => void }) {
  const zones = useZones();
  const [zoneId, setZoneId] = useState(zones.defaultId ?? '');
  const [kind, setKind] = useState<'ssh_key' | 'proxmox_token'>('proxmox_token');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [mode, setMode] = useState<'generate' | 'paste'>('generate');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [tokenSecret, setTokenSecret] = useState('');
  const { busy, error, run } = useAction();

  const save = async () => {
    const common = { name, kind, username, ...(zoneId ? { zoneId } : {}) };
    const body = kind === 'ssh_key'
      ? { ...common, ...(mode === 'generate' ? { generate: true } : { privateKey, passphrase: passphrase || undefined }) }
      : { ...common, tokenSecret };
    const res = await run(() => api.post<{ credential: Credential }>('/api/v1/credentials', body));
    if (res) onSaved(res.credential);
  };

  return (
    <Modal title="Add credential" onClose={onClose} footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !name || !username}>Save</button>
      </>
    }>
      <ErrorNote error={error} />
      <div className="form-grid">
        <div className="field">
          <label>Type</label>
          <select value={kind} onChange={(e) => setKind(e.target.value as 'ssh_key' | 'proxmox_token')}>
            <option value="proxmox_token">Proxmox API token</option>
            <option value="ssh_key">SSH key (shared by several machines)</option>
          </select>
        </div>
        <ZoneSelect value={zoneId} onChange={setZoneId} />
        <div className="field">
          <label>Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'ssh_key' ? 'shared key' : 'pve token'} />
        </div>
      </div>
      {kind === 'ssh_key' ? (
        <>
          <p className="small muted">Adding a machine generates a key for it alone, which is the safer default. Use a shared key only on purpose.</p>
          <div className="field">
            <label>SSH user</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="liminal, root or Administrator" />
          </div>
          <div className="field row">
            <label className="check"><input type="radio" checked={mode === 'generate'} onChange={() => setMode('generate')} /> Generate a new ed25519 key</label>
            <label className="check"><input type="radio" checked={mode === 'paste'} onChange={() => setMode('paste')} /> Paste an existing private key</label>
          </div>
          {mode === 'paste' && (
            <>
              <div className="field">
                <label>Private key</label>
                <textarea value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" />
              </div>
              <div className="field">
                <label>Passphrase (if the key has one)</label>
                <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="off" />
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <div className="field">
            <label>Token id</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="liminal@pve!patch" />
          </div>
          <div className="field">
            <label>Token secret</label>
            <input type="password" value={tokenSecret} onChange={(e) => setTokenSecret(e.target.value)} autoComplete="off" />
            <div className="hint">Create the role and token as in docs/least-privilege.md.</div>
          </div>
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
function TrustTab() {
  const trust = useApi<{ identities: TrustedIdentity[] }>('/api/v1/trust');
  return (
    <>
      <p className="muted small">
        SSH host keys and TLS certificates confirmed on first connection. A changed identity stops every connection to that host until
        you confirm it again.
      </p>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Kind</th>
              <th>Host</th>
              <th>Fingerprint</th>
              <th>Trusted</th>
            </tr>
          </thead>
          <tbody>
            {trust.data?.identities.map((i) => (
              <tr key={i.id}>
                <td><Badge>{i.kind === 'ssh' ? 'SSH host key' : 'TLS certificate'}</Badge></td>
                <td className="mono">{i.host}:{i.port}</td>
                <td className="mono small" style={{ wordBreak: 'break-all' }}>{i.fingerprint}</td>
                <td className="nowrap">{formatDate(i.trustedAt)}</td>
              </tr>
            ))}
            {trust.data && !trust.data.identities.length && (
              <tr>
                <td colSpan={4} className="empty">Nothing trusted yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
