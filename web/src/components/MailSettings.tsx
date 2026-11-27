// Mail and notification settings (item 9): SMTP with a test mail, what is mailed
// at once, the weekly summary (preview and send now), and recent events with what
// happened to their mail.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, Modal, TimeAgo, formatDate } from './ui';

type Security = 'tls' | 'starttls' | 'none';

interface MailConfig {
  enabled: boolean;
  host: string;
  port: number;
  security: Security;
  username: string;
  passwordSet: boolean;
  verifyTls: boolean;
  from: string;
  to: string[];
  baseUrl: string;
  configured: boolean;
}

interface NotifySettings {
  unreachableHours: number;
  weeklyDay: number;
  weeklyHour: number;
  immediateJobFailures: boolean;
  morningSummary?: boolean;
  morningHour?: number;
  nextWeekly: string;
  lastWeeklySentAt: string | null;
}

interface EventRow {
  id: string;
  type: string;
  severity: string;
  title: string;
  createdAt: string;
  mailStatus: 'sent' | 'failed' | 'not_mailed' | 'mail_off' | null;
  mailError: string | null;
  mailAttempts: number;
}

const DEFAULT_PORT: Record<Security, number> = { tls: 465, starttls: 587, none: 25 };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function MailSection() {
  const cfg = useApi<{ mail: MailConfig }>('/api/v1/settings/mail');
  const [form, setForm] = useState<MailConfig | null>(null);
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [saved, setSaved] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const save = useAction();
  const test = useAction();

  useEffect(() => {
    if (cfg.data && !form) setForm({ ...cfg.data.mail, baseUrl: cfg.data.mail.baseUrl || window.location.origin });
  }, [cfg.data, form]);
  if (!form) return <div className="card pad"><h2 style={{ marginTop: 0 }}>Mail</h2><ErrorNote error={cfg.error} /></div>;

  const set = <K extends keyof MailConfig>(k: K, v: MailConfig[K]) => {
    setSaved(false);
    setForm({ ...form, [k]: v });
  };
  const submit = async () => {
    setTestResult(null);
    const body = {
      enabled: form.enabled, host: form.host, port: Number(form.port), security: form.security, username: form.username,
      verifyTls: form.verifyTls, from: form.from, to: form.to, baseUrl: form.baseUrl,
      ...(password ? { password } : clearPassword ? { password: null } : {}),
    };
    const res = await save.run(() => api.put<{ mail: MailConfig }>('/api/v1/settings/mail', body));
    if (res) {
      setForm(res.mail);
      setPassword('');
      setClearPassword(false);
      setSaved(true);
      cfg.reload();
    }
  };
  const sendTest = async () => {
    setTestResult(null);
    const res = await test.run(() => api.post<{ response: string }>('/api/v1/settings/mail/test'));
    if (res) setTestResult(res.response);
  };
  const plainWithPassword = form.security === 'none' && !!form.username;

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Mail</h2>
      <p className="muted small">
        Rollbacks, jobs stopped without a safety net, approvals, unreachable machines and missed deadlines are mailed right away; a summary
        comes once a week. Mail is the only channel; nothing else leaves the app.
      </p>
      <ErrorNote error={save.error} />
      {saved && <div className="alert ok">Saved.{form.enabled ? '' : ' Sending is turned off.'}</div>}
      <label className="check field">
        <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} />
        Send mail
      </label>
      <div className="form-grid">
        <div className="field">
          <label>SMTP server</label>
          <input value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="smtp.example.com" />
        </div>
        <div className="field">
          <label>Security</label>
          <select value={form.security} onChange={(e) => {
            const s = e.target.value as Security;
            setForm({ ...form, security: s, port: Object.values(DEFAULT_PORT).includes(Number(form.port)) ? DEFAULT_PORT[s] : form.port });
          }}>
            <option value="starttls">STARTTLS (usually port 587)</option>
            <option value="tls">TLS (usually port 465)</option>
            <option value="none">None (a relay on your LAN, port 25)</option>
          </select>
        </div>
        <div className="field">
          <label>Port</label>
          <input value={form.port} inputMode="numeric" onChange={(e) => set('port', Number(e.target.value) || 0)} />
        </div>
        <div className="field">
          <label>User name (empty = no login)</label>
          <input value={form.username} onChange={(e) => set('username', e.target.value)} autoComplete="off" />
        </div>
        <div className="field">
          <label>Password</label>
          <input
            type="password" value={password} autoComplete="new-password"
            onChange={(e) => { setPassword(e.target.value); setClearPassword(false); setSaved(false); }}
            placeholder={form.passwordSet && !clearPassword ? 'Saved; type to replace' : ''}
          />
          {form.passwordSet && !password && (
            <label className="check small" style={{ marginTop: 4 }}>
              <input type="checkbox" checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} /> Remove the saved password
            </label>
          )}
        </div>
        <div className="field">
          <label>Sender</label>
          <input value={form.from} onChange={(e) => set('from', e.target.value)} placeholder="Homelab <homelab@example.com>" />
        </div>
        <div className="field">
          <label>Recipients (comma separated)</label>
          <input value={form.to.join(', ')} onChange={(e) => set('to', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))} placeholder="you@example.com" />
        </div>
        <div className="field">
          <label>App address for links in mails</label>
          <input value={form.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder="http://homelab.lan:3400" />
        </div>
      </div>
      {form.security !== 'none' && (
        <label className="check field">
          <input type="checkbox" checked={form.verifyTls} onChange={(e) => set('verifyTls', e.target.checked)} />
          Verify the server's TLS certificate (turn off only for a relay on your LAN with its own certificate)
        </label>
      )}
      {plainWithPassword && <div className="alert warn">Without TLS the password crosses the network readable. Use this only on a network you trust.</div>}
      <p className="small muted">The password is encrypted with the app's key and is never shown again.</p>
      <div className="row" style={{ gap: 8 }}>
        <button className="primary" onClick={submit} disabled={save.busy}>Save</button>
        <button onClick={sendTest} disabled={test.busy || !cfg.data?.mail.configured} title={cfg.data?.mail.configured ? 'Uses the saved settings' : 'Save the settings first'}>
          {test.busy ? 'Sending…' : 'Send a test mail'}
        </button>
      </div>
      {test.error && <div className="alert bad" style={{ marginTop: 10, whiteSpace: 'pre-wrap' }}>{test.error}</div>}
      {testResult && <div className="alert ok" style={{ marginTop: 10 }}>Sent. The server answered: {testResult}</div>}
    </div>
  );
}

export function NotificationsSection() {
  const s = useApi<{ notify: NotifySettings }>('/api/v1/settings/notify');
  const ev = useApi<{ events: EventRow[] }>('/api/v1/events', { refreshMs: 30_000 });
  const [form, setForm] = useState<NotifySettings | null>(null);
  const [preview, setPreview] = useState<{ subject: string; text: string } | null>(null);
  const [sentWeekly, setSentWeekly] = useState<string | null>(null);
  const save = useAction();
  const act = useAction();

  useEffect(() => {
    if (s.data && !form) setForm(s.data.notify);
  }, [s.data, form]);
  if (!form) return <div className="card pad"><h2 style={{ marginTop: 0 }}>Notifications</h2><ErrorNote error={s.error} /></div>;

  const submit = async () => {
    const res = await save.run(() => api.put<{ notify: NotifySettings }>('/api/v1/settings/notify', {
      unreachableHours: Number(form.unreachableHours), weeklyDay: Number(form.weeklyDay), weeklyHour: Number(form.weeklyHour),
      immediateJobFailures: form.immediateJobFailures, morningSummary: !!form.morningSummary, morningHour: Number(form.morningHour ?? 7),
    }));
    if (res) setForm(res.notify);
  };
  const showPreview = async () => {
    const res = await act.run(() => api.get<{ report: { subject: string; text: string } }>('/api/v1/notify/weekly-preview'));
    if (res) setPreview(res.report);
  };
  const sendWeekly = async () => {
    setSentWeekly(null);
    const res = await act.run(() => api.post<{ response: string }>('/api/v1/notify/weekly-send'));
    if (res) setSentWeekly(res.response);
  };

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Notifications</h2>
      <ErrorNote error={save.error || act.error} />
      <div className="form-grid">
        <div className="field">
          <label>Mail when a machine is unreachable for (hours)</label>
          <input value={form.unreachableHours} inputMode="numeric" onChange={(e) => setForm({ ...form, unreachableHours: Number(e.target.value) || 0 })} />
        </div>
        <div className="field">
          <label>Weekly summary on</label>
          <select value={form.weeklyDay} onChange={(e) => setForm({ ...form, weeklyDay: Number(e.target.value) })}>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </div>
        <div className="field">
          <label>at (hour, server time)</label>
          <select value={form.weeklyHour} onChange={(e) => setForm({ ...form, weeklyHour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
        </div>
      </div>
      <label className="check field">
        <input type="checkbox" checked={form.immediateJobFailures} onChange={(e) => setForm({ ...form, immediateJobFailures: e.target.checked })} />
        Also mail at once when a job fails or stops for another reason (otherwise it is in the weekly summary)
      </label>
      <div className="row field" style={{ gap: 8, alignItems: 'center' }}>
        <label className="check" style={{ margin: 0 }}>
          <input type="checkbox" checked={!!form.morningSummary} onChange={(e) => setForm({ ...form, morningSummary: e.target.checked })} />
          Every morning, what happened since the evening before (as on the overview), only when something did, at
        </label>
        <select aria-label="Morning summary hour" value={form.morningHour ?? 7} onChange={(e) => setForm({ ...form, morningHour: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
        </select>
      </div>
      <p className="small muted" style={{ marginTop: -4 }}>Off by default. Sent like the other notifications that go out at once: by mail and to the ntfy and Discord channels set up below.</p>
      <p className="small muted">
        Next weekly summary: {formatDate(form.nextWeekly)}.{form.lastWeeklySentAt ? <> Last sent <TimeAgo value={form.lastWeeklySentAt} />.</> : ''}
      </p>
      <div className="row" style={{ gap: 8 }}>
        <button className="primary" onClick={submit} disabled={save.busy}>Save</button>
        <button onClick={showPreview} disabled={act.busy}>Preview the weekly summary</button>
        <button onClick={sendWeekly} disabled={act.busy}>Send it now</button>
      </div>
      {sentWeekly && <div className="alert ok" style={{ marginTop: 10 }}>Sent. The server answered: {sentWeekly}</div>}

      <h3>Recent events</h3>
      <ErrorNote error={ev.error} />
      <div className="table-wrap">
        <table className="small">
          <thead><tr><th>Event</th><th>When</th><th>Mail</th></tr></thead>
          <tbody>
            {ev.data?.events.slice(0, 15).map((e) => (
              <tr key={e.id}>
                <td>{e.title}</td>
                <td className="nowrap"><TimeAgo value={e.createdAt} /></td>
                <td title={e.mailError ?? ''}><MailStatus e={e} /></td>
              </tr>
            ))}
            {ev.data && !ev.data.events.length && <tr><td colSpan={3} className="empty">No events yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {preview && (
        <Modal title={preview.subject} onClose={() => setPreview(null)} wide footer={<button className="primary" onClick={() => setPreview(null)}>Close</button>}>
          <pre className="log" style={{ maxHeight: 520, whiteSpace: 'pre-wrap' }}>{preview.text}</pre>
        </Modal>
      )}
    </div>
  );
}

function MailStatus({ e }: { e: EventRow }) {
  switch (e.mailStatus) {
    case 'sent':
      return <Badge kind="ok">mailed</Badge>;
    case 'failed':
      return <Badge kind="bad" title={e.mailError ?? ''}>failed</Badge>;
    case 'mail_off':
      return <Badge title="Mail was not set up or turned off">mail off</Badge>;
    case 'not_mailed':
      return <span className="faint">weekly only</span>;
    default:
      return e.mailAttempts ? <Badge kind="warn" title={e.mailError ?? ''}>retrying</Badge> : <span className="faint">pending</span>;
  }
}
