import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAction } from '../hooks';
import { ErrorNote, Modal } from '../components/ui';
import { SourceNotice } from '../components/SourceNotice';
import { useZones, type Zone } from '../zones';
import type { PageProps } from '../components/Shell';
import { useLocation } from '../router';
import { MailSection, NotificationsSection } from '../components/MailSettings';
import { GeneralSettings } from '../components/GeneralSettings';
import { LlmSettings } from '../components/LlmSettings';
import { AuditLog } from '../components/AuditLog';
import { ModuleSettings } from '../components/ModuleSettings';
import { SelfStateSettings } from '../components/SelfState';
import { SelfUpdateCard } from '../components/SelfUpdate';
import { ChannelSettings } from '../components/ChannelSettings';
import { BackupSettings } from '../components/BackupSettings';
import { CertificateSettings } from '../components/CertificateSettings';
import { SecondFactorSection, SessionsSection, SignInLog } from '../components/AccountSecurity';

type SettingsTab = 'notifications' | 'patching' | 'llm' | 'backups' | 'certificates' | 'modules' | 'self' | 'account' | 'audit';
const TABS: Array<[SettingsTab, string]> = [['notifications', 'Mail and notifications'], ['patching', 'Patching and schedules'], ['llm', 'Language model'], ['backups', 'Backups'], ['certificates', 'Certificates'], ['modules', 'Modules'], ['self', 'This app'], ['account', 'Account and segmentation'], ['audit', 'Audit log']];
/** Item 53: the search finds each tab by name. */
export const SETTINGS_TABS: ReadonlyArray<[string, string]> = TABS;

export function SettingsPage({ me }: PageProps) {
  const [tab, setTab] = useState<SettingsTab>(() => {
    const h = window.location.hash.slice(1) as SettingsTab;
    return TABS.some(([t]) => t === h) ? h : 'notifications';
  });
  // A link to another tab while this page is open (the search, a line on the overview) changes only the hash.
  const loc = useLocation();
  useEffect(() => {
    const h = window.location.hash.slice(1) as SettingsTab;
    if (TABS.some(([t]) => t === h)) setTab(h);
  }, [loc.path, loc.query.toString(), window.location.hash]);
  const choose = (t: SettingsTab) => {
    setTab(t);
    window.history.replaceState(null, '', `#${t}`);
  };
  return (
    <>
      <h1>Settings</h1>
      <div className="tabs">
        {TABS.map(([t, label]) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => choose(t)}>{label}</button>
        ))}
      </div>
      {tab === 'notifications' && (
        <div className="grid2">
          <MailSection />
          <NotificationsSection />
          <ChannelSettings />
        </div>
      )}
      {tab === 'patching' && <GeneralSettings />}
      {tab === 'llm' && <LlmSettings />}
      {tab === 'audit' && <AuditLog />}
      {tab === 'modules' && <ModuleSettings />}
      {tab === 'self' && <div className="stack"><SelfStateSettings /><SelfUpdateCard /></div>}
      {tab === 'backups' && <BackupSettings />}
      {tab === 'certificates' && <CertificateSettings />}
      {tab === 'account' && (
        <div className="stack-cards">
          <div className="grid2">
            <AccountSection username={me.username} />
            {/* Item 55: the second factor, the sessions and the sign-in log. */}
            <SecondFactorSection />
          </div>
          <SessionsSection />
          <SignInLog />
          <ZonesSection />
        </div>
      )}
      <SourceNotice />
    </>
  );
}

function AccountSection({ username }: { username: string }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, setError, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setDone(false);
    if (next !== repeat) {
      setError('The two new passwords differ');
      return;
    }
    const ok = await run(() => api.post('/api/v1/auth/password', { currentPassword: current, newPassword: next }));
    if (ok) {
      setDone(true);
      setCurrent('');
      setNext('');
      setRepeat('');
    }
  };

  return (
    <form className="card pad" onSubmit={submit}>
      <h2 style={{ marginTop: 0 }}>Account</h2>
      <p className="muted small">Signed in as {username}. Changing the password signs out every other session.</p>
      <ErrorNote error={error} />
      {done && <div className="alert ok">Password changed.</div>}
      <div className="field">
        <label>Current password</label>
        <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
      </div>
      <div className="field">
        <label>New password</label>
        <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
      </div>
      <div className="field">
        <label>Repeat new password</label>
        <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
      </div>
      <button className="primary" type="submit" disabled={busy || !current || !next}>Change password</button>
    </form>
  );
}

/**
 * Zones stay out of sight while there is one. This section is the only place
 * that mentions them until a second zone exists.
 */
function ZonesSection() {
  const { zones, multi, reload } = useZones();
  const [editing, setEditing] = useState<Zone | 'new' | null>(null);
  const { error, run } = useAction();

  const remove = async (z: Zone) => {
    if (!confirm(`Delete zone ${z.name}?`)) return;
    if (await run(() => api.del(`/api/v1/zones/${z.id}`))) reload();
  };

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Segmentation</h2>
      {!multi ? (
        <>
          <p className="muted small">
            Everything is in one zone. Zones separate machines and their credentials, for example by tier (T0, T1, T2): a credential is
            never used outside its zone. Most homelabs do not need more than one. See docs/trust-model.md.
          </p>
          <button onClick={() => setEditing('new')}>Create a second zone</button>
        </>
      ) : (
        <>
          <p className="muted small">A credential is only ever used against machines in its own zone.</p>
          <ErrorNote error={error} />
          <table className="small">
            <thead>
              <tr><th>Zone</th><th>Tier</th><th>Machines</th><th>Credentials</th><th>Executor</th><th /></tr>
            </thead>
            <tbody>
              {zones.map((z) => (
                <tr key={z.id}>
                  <td>
                    <strong>{z.name}</strong>
                    {z.description && <div className="faint">{z.description}</div>}
                  </td>
                  <td>{z.tier ?? '–'}</td>
                  <td>{z.targets}</td>
                  <td>{z.credentials}</td>
                  <td>{z.executor}</td>
                  <td className="right nowrap">
                    <button className="small" onClick={() => setEditing(z)}>Edit</button>{' '}
                    {!z.isDefault && <button className="small danger" onClick={() => remove(z)} disabled={z.targets + z.credentials > 0}>Delete</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 10 }}>
            <button onClick={() => setEditing('new')}>Add zone</button>
          </div>
        </>
      )}
      {editing && <ZoneForm zone={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </div>
  );
}

function ZoneForm({ zone, onClose, onSaved }: { zone: Zone | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(zone?.name ?? '');
  const [description, setDescription] = useState(zone?.description ?? '');
  const [tier, setTier] = useState(zone?.tier ?? '');
  const { busy, error, run } = useAction();
  const save = async () => {
    const body = { name, description, tier: tier || null };
    if (await run(() => (zone ? api.patch(`/api/v1/zones/${zone.id}`, body) : api.post('/api/v1/zones', body)))) onSaved();
  };
  return (
    <Modal title={zone ? `Edit zone ${zone.name}` : 'New zone'} onClose={onClose} footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !name}>Save</button>
      </>
    }>
      <ErrorNote error={error} />
      <div className="form-grid">
        <div className="field">
          <label>Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Servers" />
        </div>
        <div className="field">
          <label>Tier label (optional)</label>
          <input value={tier} onChange={(e) => setTier(e.target.value)} placeholder="T1" />
        </div>
      </div>
      <div className="field">
        <label>Description</label>
        <input value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      {!zone && <p className="small muted">New zones are served by the core. Move machines and credentials into it from the Machines page.</p>}
    </Modal>
  );
}
