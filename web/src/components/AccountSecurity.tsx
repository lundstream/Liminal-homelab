// Item 55: Settings, Account: the second factor (set up with a QR code and the key shown once, recovery codes
// shown once), the signed-in sessions, and the sign-in log. In the demo the second factor and ending sessions
// are switched off, and other visitors' addresses and browsers are hidden by the server.
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { demoInfo } from './DemoBanner';
import { Badge, CopyButton, ErrorNote, formatDate, Modal, TimeAgo } from './ui';

const DEMO_OFF = 'Switched off in the demo: every visitor shares one account here, and this would lock the others out. Install the app on a VM of your own to use it (README.md).';

interface SecondFactor {
  enabled: boolean;
  enabledAt: string | null;
  pending: boolean;
  recoveryCodesLeft: number;
  stepUpMinutes: number;
}

/** The QR code the server encoded (rows of 0 and 1), drawn with a quiet zone of four modules. */
export function QrCode({ rows, label }: { rows: string[]; label: string }) {
  const n = rows.length;
  let d = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < n; x++) {
      if (row[x] !== '1') continue;
      let end = x;
      while (end + 1 < n && row[end + 1] === '1') end++;
      d += `M${x + 4} ${y + 4}h${end - x + 1}v1h-${end - x + 1}z`;
      x = end;
    }
  });
  return (
    <svg className="qr" viewBox={`0 0 ${n + 8} ${n + 8}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect className="qr-light" width={n + 8} height={n + 8} />
      <path className="qr-dark" d={d} />
    </svg>
  );
}

export function SecondFactorSection() {
  const demo = demoInfo();
  const { data, error, reload } = useApi<SecondFactor>('/api/v1/auth/second-factor');
  const [setup, setSetup] = useState<SetupStart | null>(null);
  const [asking, setAsking] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const action = useAction();

  const turnOff = async () => {
    if (!confirm('Turn the second factor off? Sign-in will ask for the password only.')) return;
    if (await action.run(() => api.del('/api/v1/auth/second-factor'))) reload();
  };
  const newCodes = async () => {
    if (!confirm('Make ten new recovery codes? The old ones stop working.')) return;
    const res = await action.run(() => api.post<{ recoveryCodes: string[] }>('/api/v1/auth/second-factor/recovery-codes'));
    if (res) {
      setCodes(res.recoveryCodes);
      reload();
    }
  };

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Second factor</h2>
      <ErrorNote error={error ?? action.error} />
      {demo ? (
        <>
          <p><Badge>Off</Badge> Sign-in asks for the password only.</p>
          <p className="muted small">
            With a second factor, sign-in also asks for a six-digit code from an authenticator app, and changing a connection,
            a secret or code that runs on your machines asks for it again.
          </p>
          <div className="alert info small">{DEMO_OFF}</div>
          <button disabled>Turn on</button>
        </>
      ) : !data ? null : data.enabled ? (
        <>
          <p><Badge kind="ok">On</Badge> since {formatDate(data.enabledAt)}. {data.recoveryCodesLeft} of 10 recovery codes left.</p>
          <p className="muted small">
            Sign-in asks for a code after the password. Changing a connection, a secret or code that runs on your machines,
            updating the app and turning this off ask for a code again; it then counts for {data.stepUpMinutes} minutes in that
            browser.
          </p>
          {data.recoveryCodesLeft <= 3 && <div className="alert warn small">Only {data.recoveryCodesLeft} recovery codes left: make new ones.</div>}
          <div className="row">
            <button onClick={newCodes} disabled={action.busy}>New recovery codes</button>
            <button className="danger" onClick={turnOff} disabled={action.busy}>Turn off</button>
          </div>
          <p className="faint small" style={{ marginBottom: 0 }}>
            Phone and recovery codes both lost? Only the machine's own console can turn it off (docs/troubleshooting.md, Sign-in).
          </p>
        </>
      ) : (
        <>
          <p><Badge>Off</Badge> Sign-in asks for the password only.</p>
          <p className="muted small">
            Turn it on and sign-in also asks for a six-digit code from an authenticator app on your phone (any app for
            time-based codes), and changing a connection, a secret or code that runs on your machines asks for it again.
            {data.pending && ' A setup was started and not finished; turning it on starts again with a new key.'}
          </p>
          <button className="primary" onClick={() => setAsking(true)} disabled={action.busy}>Turn on</button>
        </>
      )}
      {asking && <PasswordDialog onClose={() => setAsking(false)} onStart={(s) => { setAsking(false); setSetup(s); }} />}
      {setup && <SetupDialog start={setup} onClose={() => { setSetup(null); reload(); }} onDone={(c) => { setSetup(null); setCodes(c); reload(); }} />}
      {codes && <RecoveryCodes codes={codes} onClose={() => setCodes(null)} />}
    </div>
  );
}

interface SetupStart {
  secret: string;
  uri: string;
  qr: string[];
}

/**
 * Item 58: whoever sets up the second factor decides who can sign in from then on, so the password is asked
 * first, as for a password change. A new key each time; shown once, in the next dialog.
 */
function PasswordDialog({ onClose, onStart }: { onClose: () => void; onStart: (s: SetupStart) => void }) {
  const [password, setPassword] = useState('');
  const start = useAction();
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const s = await start.run(() => api.post<SetupStart>('/api/v1/auth/second-factor/setup', { password }));
    if (s) onStart(s);
  };
  return (
    <Modal title="Turn on the second factor" onClose={onClose} footer={
      <>
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" onClick={() => void submit()} disabled={start.busy || !password}>Next</button>
      </>
    }>
      <form onSubmit={submit}>
        <p className="small" style={{ marginTop: 0 }}>First your password, as for a password change: from then on, signing in needs the app you set up next.</p>
        <label htmlFor="sf-password">Your password</label>
        <input id="sf-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        <ErrorNote error={start.error} />
      </form>
    </Modal>
  );
}

function SetupDialog({ start, onClose, onDone }: { start: SetupStart; onClose: () => void; onDone: (codes: string[]) => void }) {
  const [code, setCode] = useState('');
  const confirmIt = useAction();

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const res = await confirmIt.run(() => api.post<{ recoveryCodes: string[]; otherSessionsEnded: number }>('/api/v1/auth/second-factor/enable', { code }));
    if (res) onDone(res.recoveryCodes);
  };

  const grouped = start.secret.replace(/(.{4})/g, '$1 ').trim();
  return (
    <Modal title="Turn on the second factor" onClose={onClose} footer={
      <>
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" onClick={() => void submit()} disabled={confirmIt.busy || !code.trim()}>Turn on</button>
      </>
    }>
      <form onSubmit={submit}>
        <p className="small" style={{ marginTop: 0 }}>
          1. In your authenticator app, add an account and scan this code. The key is shown only now: once this closes it
          cannot be shown again.
        </p>
        <div className="qr-box"><QrCode rows={start.qr} label="QR code with the key for your authenticator app" /></div>
        <div className="field">
          <label>Or type this key</label>
          <div className="row">
            <code className="secret-text">{grouped}</code>
            <CopyButton text={start.secret} />
          </div>
        </div>
        <details className="small">
          <summary>The setup address as text</summary>
          <div className="row" style={{ marginTop: 6 }}>
            <code className="secret-text">{start.uri}</code>
            <CopyButton text={start.uri} />
          </div>
        </details>
        <p className="small">2. Type the six-digit code the app shows now. Every other signed-in session then ends.</p>
        <ErrorNote error={confirmIt.error} />
        <div className="field">
          <label htmlFor="setup-code">Code</label>
          <input id="setup-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" inputMode="numeric" spellCheck={false} />
        </div>
      </form>
    </Modal>
  );
}

function RecoveryCodes({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const text = codes.join('\n') + '\n';
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Modal title="Recovery codes" onClose={onClose} footer={<button className="primary" onClick={onClose}>I have saved them</button>}>
      <p className="small" style={{ marginTop: 0 }}>
        Each code signs in once in place of a code from the app, and can confirm a dangerous action. Keep them away from the
        phone: in a password manager or on paper. They are shown only now.
      </p>
      <ol className="recovery-codes">
        {codes.map((c) => <li key={c}><code>{c}</code></li>)}
      </ol>
      <div className="row">
        <CopyButton text={text} label="Copy all" />
        <button className="small" type="button" onClick={download}>Download as text</button>
      </div>
    </Modal>
  );
}

interface SessionRow {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
  hidden: boolean;
  ip: string | null;
  browser: string | null;
}

export function SessionsSection() {
  const demo = demoInfo();
  const { data, error, reload } = useApi<{ sessions: SessionRow[] }>('/api/v1/auth/sessions');
  const action = useAction();
  const sessions = data?.sessions ?? [];

  const end = async (s: SessionRow) => {
    const res = await action.run(() => api.del<{ current: boolean }>(`/api/v1/auth/sessions/${s.id}`));
    if (res?.current) window.location.assign('/');
    else if (res) reload();
  };
  const endOthers = async () => {
    if (!confirm('End every other session? Those browsers are signed out at once.')) return;
    if (await action.run(() => api.post('/api/v1/auth/sessions/end-others'))) reload();
  };

  return (
    <div className="card pad">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Signed-in sessions</h2>
        <button onClick={endOthers} disabled={!!demo || action.busy || sessions.filter((s) => !s.current).length === 0}>End all others</button>
      </div>
      <p className="small muted">
        Every browser signed in to this account. A session ends after 24 hours without use and after 7 days in any case.
        {demo ? '' : ' One you do not recognise: end it, then change the password.'}
      </p>
      {demo && <div className="alert info small">{DEMO_OFF} Other visitors' addresses and browsers are hidden.</div>}
      <ErrorNote error={error ?? action.error} />
      <div className="table-wrap">
        <table className="small">
          <thead><tr><th>Browser</th><th>Address</th><th>Signed in</th><th>Last seen</th><th /></tr></thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id}>
                <td>{s.hidden ? <span className="faint">Another visitor</span> : s.browser ?? <span className="faint">Not known</span>}{s.current && <> <Badge kind="accent">This session</Badge></>}</td>
                <td className="mono">{s.hidden ? <span className="faint">Hidden in the demo</span> : s.ip ?? '–'}</td>
                <td className="nowrap">{formatDate(s.createdAt)}</td>
                <td className="nowrap"><TimeAgo value={s.lastSeenAt} /></td>
                <td className="right"><button className="small" onClick={() => end(s)} disabled={!!demo || action.busy}>{s.current ? 'Sign out' : 'End'}</button></td>
              </tr>
            ))}
            {!sessions.length && !error && <tr><td colSpan={5} className="empty">No session.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface SignInRow {
  id: number;
  ts: string;
  username: string | null;
  result: 'success' | 'recovery_code' | 'code_asked' | 'wrong_password' | 'wrong_code' | 'unknown_user' | 'delayed';
  hidden: boolean;
  mine: boolean;
  ip: string | null;
  browser: string | null;
}

const RESULTS: Record<SignInRow['result'], { label: string; kind: string }> = {
  success: { label: 'Signed in', kind: 'ok' },
  recovery_code: { label: 'Signed in with a recovery code', kind: 'warn' },
  code_asked: { label: 'Password right, no code given', kind: 'warn' },
  wrong_password: { label: 'Wrong password', kind: 'bad' },
  wrong_code: { label: 'Wrong code', kind: 'bad' },
  unknown_user: { label: 'Unknown user name', kind: 'bad' },
  delayed: { label: 'Delayed after failures', kind: 'bad' },
};

export function SignInLog() {
  const demo = demoInfo();
  const [entries, setEntries] = useState<SignInRow[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (before?: number) => {
    setError(null);
    try {
      const res = await api.get<{ entries: SignInRow[]; more: boolean }>(`/api/v1/auth/sign-ins?limit=50${before ? `&before=${before}` : ''}`);
      setEntries((prev) => (before ? [...prev, ...res.entries] : res.entries));
      setMore(res.more);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Sign-in log</h2>
      <p className="small muted">
        Every attempt to sign in, newest first, kept 90 days. "Password right, no code given" at a time you did not sign in
        means someone knows the password: change it above.
        {demo ? ' In the demo, other visitors\' addresses, browsers and typed names are hidden.' : ''}
      </p>
      <ErrorNote error={error} />
      <div className="table-wrap">
        <table className="small">
          <thead><tr><th>When</th><th>User name</th><th>Result</th><th>Address</th><th>Browser</th></tr></thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="nowrap">{formatDate(e.ts)}</td>
                <td>{e.username ?? <span className="faint">Hidden in the demo</span>}</td>
                <td><Badge kind={RESULTS[e.result]?.kind}>{RESULTS[e.result]?.label ?? e.result}</Badge>{e.mine && <span className="faint"> (this session)</span>}</td>
                <td className="mono">{e.hidden ? <span className="faint">Hidden</span> : e.ip ?? '–'}</td>
                <td>{e.hidden ? <span className="faint">Hidden</span> : e.browser ?? '–'}</td>
              </tr>
            ))}
            {!entries.length && !error && <tr><td colSpan={5} className="empty">No sign-in yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {more && <button style={{ marginTop: 10 }} onClick={() => load(entries[entries.length - 1]?.id)}>Older entries</button>}
    </div>
  );
}
