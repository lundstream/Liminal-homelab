import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAction } from '../hooks';
import { BRAND } from '../brand';
import { SourceNotice } from '../components/SourceNotice';
import { BrandMark } from '../components/BrandMark';
import { DemoBanner, demoInfo } from '../components/DemoBanner';

export function LoginPage({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => api.post('/api/v1/auth/login', { username, password }));
    if (ok) onDone();
  };

  const demo = demoInfo();
  return (
    <div className="auth-wrap">
      <DemoBanner />
      <form className="card pad auth-card" onSubmit={submit}>
        <h1><BrandMark />{BRAND.name}</h1>
        {demo && (
          <div className="alert info">
            Sign in with the demo account: user <code>{demo.username}</code>, password <code>{demo.password}</code>.{demo.public ? ' Every visitor uses this account.' : ''}{' '}
            <button type="button" className="link" onClick={() => { setUsername(demo.username); setPassword(demo.password); }}>Fill it in</button>
          </div>
        )}
        {error && <div className="alert bad">{error}</div>}
        <div className="field">
          <label htmlFor="u">Username</label>
          <input id="u" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
        </div>
        <div className="field">
          <label htmlFor="p">Password</label>
          <input id="p" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button className="primary" type="submit" disabled={busy || !username || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <SourceNotice />
    </div>
  );
}
