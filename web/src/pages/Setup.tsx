import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAction } from '../hooks';
import { BRAND } from '../brand';
import { SourceNotice } from '../components/SourceNotice';
import { BrandMark } from '../components/BrandMark';

export function SetupPage({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      setError('The two passwords differ');
      return;
    }
    const ok = await run(() => api.post('/api/v1/auth/setup', { token, username, password }));
    if (ok) onDone();
  };

  return (
    <div className="auth-wrap">
      <form className="card pad auth-card" onSubmit={submit}>
        <h1><BrandMark />{BRAND.name}: first-time setup</h1>
        <p className="muted small">
          Create the admin account. The setup token was printed by the install script and is in the app log
          (<code>docker compose logs app</code>).
        </p>
        {error && <div className="alert bad">{error}</div>}
        <div className="field">
          <label htmlFor="t">Setup token</label>
          <input id="t" value={token} onChange={(e) => setToken(e.target.value)} autoFocus autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="u">Username</label>
          <input id="u" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </div>
        <div className="field">
          <label htmlFor="p">Password</label>
          <input id="p" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <div className="hint">At least 12 characters. A passphrase works well.</div>
        </div>
        <div className="field">
          <label htmlFor="c">Repeat password</label>
          <input id="c" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        </div>
        <button className="primary" type="submit" disabled={busy || !token || !username || !password}>
          {busy ? 'Creating…' : 'Create admin'}
        </button>
      </form>
      <SourceNotice />
    </div>
  );
}
