import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, CheckList, CopyButton, ErrorNote, Modal, StatusBadge, TimeAgo, formatDate } from '../components/ui';
import { KIND_LABEL, type ConnectionTest, type Credential, type Target, type TargetKind, type TrustedIdentity } from '../types';
import type { PageProps } from '../components/Shell';
import { BRAND } from '../brand';

type Tab = 'targets' | 'credentials' | 'trust';

export function TargetsPage(_props: PageProps) {
  const [tab, setTab] = useState<Tab>('targets');
  return (
    <>
      <h1>Targets and credentials</h1>
      <div className="tabs">
        <button className={tab === 'targets' ? 'active' : ''} onClick={() => setTab('targets')}>Targets</button>
        <button className={tab === 'credentials' ? 'active' : ''} onClick={() => setTab('credentials')}>Credentials</button>
        <button className={tab === 'trust' ? 'active' : ''} onClick={() => setTab('trust')}>Trusted identities</button>
      </div>
      {tab === 'targets' && <TargetsTab />}
      {tab === 'credentials' && <CredentialsTab />}
      {tab === 'trust' && <TrustTab />}
    </>
  );
}

// ---------------------------------------------------------------------------
function TargetsTab() {
  const targets = useApi<{ targets: Target[] }>('/api/targets');
  const creds = useApi<{ credentials: Credential[] }>('/api/credentials');
  const [editing, setEditing] = useState<Target | 'new' | null>(null);
  const [testing, setTesting] = useState<Target | null>(null);

  return (
    <>
      <div className="row between section">
        <p className="muted small" style={{ margin: 0 }}>
          {BRAND.shortName} connects out to each target; nothing is installed on them. Add the Proxmox node first, then the guests.
        </p>
        <button className="primary" onClick={() => setEditing('new')} disabled={!creds.data?.credentials.length}>
          Add target
        </button>
      </div>
      {!creds.loading && !creds.data?.credentials.length && (
        <div className="alert info">Create a credential first (Credentials tab): an SSH key, and an API token for Proxmox.</div>
      )}
      <ErrorNote error={targets.error} />
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th>Address</th>
              <th>Connection</th>
              <th>Last checked</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {targets.data?.targets.map((t) => (
              <tr key={t.id}>
                <td style={{ fontWeight: 550 }}>{t.name}</td>
                <td>{KIND_LABEL[t.kind]}</td>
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
                  <button className="small" onClick={() => setTesting(t)}>Test</button>{' '}
                  <button className="small" onClick={() => setEditing(t)}>Edit</button>
                </td>
              </tr>
            ))}
            {targets.data && !targets.data.targets.length && (
              <tr>
                <td colSpan={6} className="empty">No targets yet.</td>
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
          onSaved={(t, isNew) => {
            setEditing(null);
            targets.reload();
            if (isNew) setTesting(t);
          }}
        />
      )}
      {testing && <TestDialog target={testing} onClose={() => { setTesting(null); targets.reload(); }} />}
    </>
  );
}

function TargetForm(props: { target: Target | null; credentials: Credential[]; onClose: () => void; onSaved: (t: Target, isNew: boolean) => void }) {
  const t = props.target;
  const [kind, setKind] = useState<TargetKind>(t?.kind ?? 'linux');
  const [name, setName] = useState(t?.name ?? '');
  const [address, setAddress] = useState(t?.address ?? '');
  const [port, setPort] = useState(String(t?.port ?? 22));
  const [credentialId, setCredentialId] = useState(t?.credentialId ?? '');
  const [sshCredentialId, setSshCredentialId] = useState(t?.sshCredentialId ?? '');
  const [apiPort, setApiPort] = useState(String(t?.settings.apiPort ?? 8006));
  const [dockerSocket, setDockerSocket] = useState(t?.settings.dockerSocket ?? '');
  const [guestLink, setGuestLink] = useState<string>(t?.guestLinkManual ? String(t.guestItemId ?? '') : 'auto');
  const guests = useApi<{ guests: Array<{ id: string; name: string; kind: string; data: Record<string, unknown> }> }>(t && t.kind !== 'proxmox' ? '/api/inventory/guests' : null);
  const { busy, error, run } = useAction();

  const tokenCreds = props.credentials.filter((c) => c.kind === 'proxmox_token');
  const keyCreds = props.credentials.filter((c) => c.kind === 'ssh_key');
  const mainCreds = kind === 'proxmox' ? tokenCreds : keyCreds;

  const save = async () => {
    const settings: Record<string, unknown> = {};
    if (kind === 'proxmox') {
      settings.apiPort = Number(apiPort) || 8006;
      settings.sshPort = Number(port) || 22;
    }
    if (kind === 'docker' && dockerSocket) settings.dockerSocket = dockerSocket;
    const body = {
      name, address, port: Number(port) || 22, credentialId,
      sshCredentialId: kind === 'proxmox' ? sshCredentialId || null : undefined, settings,
    };
    const res = await run(async () => {
      if (!t) return api.post<{ target: Target }>('/api/targets', { ...body, kind });
      const saved = await api.patch<{ target: Target }>(`/api/targets/${t.id}`, body);
      const wanted = guestLink === 'auto' ? null : guestLink;
      if (t.kind !== 'proxmox' && (wanted !== (t.guestLinkManual ? t.guestItemId : null))) {
        return api.put<{ target: Target }>(`/api/targets/${t.id}/guest`, { guestItemId: wanted });
      }
      return saved;
    });
    if (res) props.onSaved(res.target, !t);
  };

  const remove = async () => {
    if (!t || !confirm(`Delete target ${t.name}? Its history stays in the audit log.`)) return;
    const res = await run(() => api.del(`/api/targets/${t.id}`));
    if (res) props.onSaved(t, false);
  };

  return (
    <Modal
      title={t ? `Edit ${t.name}` : 'Add target'}
      onClose={props.onClose}
      footer={
        <>
          {t && <button className="danger" onClick={remove} disabled={busy} style={{ marginRight: 'auto' }}>Delete</button>}
          <button onClick={props.onClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={busy || !name || !address || !credentialId}>
            {t ? 'Save' : 'Add and test'}
          </button>
        </>
      }
    >
      <ErrorNote error={error} />
      <div className="form-grid">
        <div className="field">
          <label>Type</label>
          <select value={kind} disabled={!!t} onChange={(e) => { setKind(e.target.value as TargetKind); setCredentialId(''); }}>
            {(Object.keys(KIND_LABEL) as TargetKind[]).map((k) => (
              <option key={k} value={k}>{KIND_LABEL[k]}</option>
            ))}
          </select>
        </div>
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
        {kind === 'proxmox' && (
          <div className="field">
            <label>API port</label>
            <input value={apiPort} onChange={(e) => setApiPort(e.target.value)} inputMode="numeric" />
          </div>
        )}
        <div className="field">
          <label>{kind === 'proxmox' ? 'API token' : 'SSH key'}</label>
          <select value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
            <option value="">Choose…</option>
            {mainCreds.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.username})</option>
            ))}
          </select>
        </div>
        {kind === 'proxmox' && (
          <div className="field">
            <label>SSH key for the node</label>
            <select value={sshCredentialId} onChange={(e) => setSshCredentialId(e.target.value)}>
              <option value="">None (inventory only, no host patching)</option>
              {keyCreds.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.username})</option>
              ))}
            </select>
          </div>
        )}
        {kind === 'docker' && (
          <div className="field">
            <label>Docker socket</label>
            <input value={dockerSocket} onChange={(e) => setDockerSocket(e.target.value)} placeholder="/var/run/docker.sock" />
          </div>
        )}
      </div>
      {t && kind !== 'proxmox' && (
        <div className="field">
          <label>Runs in Proxmox guest</label>
          <select value={guestLink} onChange={(e) => setGuestLink(e.target.value)}>
            <option value="auto">Match automatically (by IP or host name)</option>
            {guests.data?.guests.map((g) => (
              <option key={g.id} value={g.id}>{String(g.data.vmid)} {g.name} ({g.kind === 'vm' ? 'VM' : 'LXC'})</option>
            ))}
          </select>
          <div className="hint">The guest provides the snapshot that makes patching this target safe.</div>
        </div>
      )}
      {kind === 'windows' && <p className="small muted">Windows needs OpenSSH Server and the key in administrators_authorized_keys. See docs/setup-windows.md.</p>}
      {kind === 'docker' && <p className="small muted">The SSH user must be allowed to use the Docker socket (docker group). Portainer is not needed.</p>}
    </Modal>
  );
}

function TestDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const { busy, error, run } = useAction();
  const started = useRef(false);

  const test = async () => {
    const res = await run(() => api.post<{ result: ConnectionTest }>(`/api/targets/${target.id}/test`));
    if (res) setResult(res.result);
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void test();
  }, []);

  const trust = async () => {
    if (!result?.needsTrust) return;
    const ok = await run(() => api.post('/api/trust', result.needsTrust));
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
  const creds = useApi<{ credentials: Credential[] }>('/api/credentials');
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<Credential | null>(null);
  const { error, run } = useAction();

  const remove = async (c: Credential) => {
    if (!confirm(`Delete credential ${c.name}?`)) return;
    if (await run(() => api.del(`/api/credentials/${c.id}`))) creds.reload();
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
                <td className="mono">{c.username}</td>
                <td className="mono small">{c.publicInfo.fingerprint ?? '–'}</td>
                <td>{c.usedBy}</td>
                <td className="right nowrap">
                  {c.publicInfo.publicKey && <button className="small" onClick={() => setShown(c)}>Public key</button>}{' '}
                  <button className="small danger" onClick={() => remove(c)} disabled={c.usedBy > 0}>Delete</button>
                </td>
              </tr>
            ))}
            {creds.data && !creds.data.credentials.length && (
              <tr>
                <td colSpan={6} className="empty">No credentials yet.</td>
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
            if (c.publicInfo.generated) setShown(c);
          }}
        />
      )}
      {shown && (
        <Modal title={`Public key: ${shown.name}`} onClose={() => setShown(null)} wide>
          <p className="small muted">
            Add this line to <code>~/.ssh/authorized_keys</code> of <code>{shown.username}</code> on each Linux machine and the Proxmox node,
            or to <code>C:\ProgramData\ssh\administrators_authorized_keys</code> on Windows.
          </p>
          <pre className="log">{shown.publicInfo.publicKey}</pre>
          <div className="row" style={{ marginTop: 8 }}>
            <CopyButton text={shown.publicInfo.publicKey ?? ''} label="Copy public key" />
            <span className="small faint mono">{shown.publicInfo.fingerprint}</span>
          </div>
        </Modal>
      )}
    </>
  );
}

function CredentialForm({ onClose, onSaved }: { onClose: () => void; onSaved: (c: Credential) => void }) {
  const [kind, setKind] = useState<'ssh_key' | 'proxmox_token'>('ssh_key');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [mode, setMode] = useState<'generate' | 'paste'>('generate');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [tokenSecret, setTokenSecret] = useState('');
  const { busy, error, run } = useAction();

  const save = async () => {
    const body = kind === 'ssh_key'
      ? { name, kind, username, ...(mode === 'generate' ? { generate: true } : { privateKey, passphrase: passphrase || undefined }) }
      : { name, kind, username, tokenSecret };
    const res = await run(() => api.post<{ credential: Credential }>('/api/credentials', body));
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
            <option value="ssh_key">SSH key</option>
            <option value="proxmox_token">Proxmox API token</option>
          </select>
        </div>
        <div className="field">
          <label>Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'ssh_key' ? 'homelab key' : 'pve token'} />
        </div>
      </div>
      {kind === 'ssh_key' ? (
        <>
          <div className="field">
            <label>SSH user</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="liminal, root or Administrator" />
            <div className="hint">One credential is one user and key. Create several if machines use different users.</div>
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
  const trust = useApi<{ identities: TrustedIdentity[] }>('/api/trust');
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
