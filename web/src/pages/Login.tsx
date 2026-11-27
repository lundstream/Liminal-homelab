import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { BRAND } from '../brand';
import { SourceNotice } from '../components/SourceNotice';
import { BrandMark } from '../components/BrandMark';
import { DemoBanner, demoInfo } from '../components/DemoBanner';

interface LoginAnswer {
  user?: { id: string; username: string };
  /** Item 55: the password was right and the second factor is on. */
  secondFactor?: boolean;
  challenge?: string;
  recoveryCodesLeft?: number;
}

export function LoginPage({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [left, setLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
      // The code step ended (too many wrong codes, or it took too long): back to the password.
      if (err instanceof ApiError && (err.details as { restart?: boolean } | undefined)?.restart) {
        setChallenge(null);
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      const res = await api.post<LoginAnswer>('/api/v1/auth/login', { username, password });
      if (res.secondFactor && res.challenge) {
        setPassword('');
        setChallenge(res.challenge);
      } else {
        onDone();
      }
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      const res = await api.post<LoginAnswer>('/api/v1/auth/login/code', { challenge, code });
      // A recovery code was used: say how many are left before going on.
      if (typeof res.recoveryCodesLeft === 'number') setLeft(res.recoveryCodesLeft);
      else onDone();
    });
  };

  const demo = demoInfo();
  return (
    <div className="auth-wrap">
      <DemoBanner />
      {left !== null ? (
        <div className="card pad auth-card">
          <h1><BrandMark />{BRAND.name}</h1>
          <div className={`alert ${left <= 3 ? 'warn' : 'info'}`}>
            Signed in with a recovery code. That code is used up: {left} of 10 left. Make new ones in Settings, Account and
            segmentation, and set the authenticator app up again if the phone is gone.
          </div>
          <button className="primary" type="button" onClick={onDone} autoFocus>Continue</button>
        </div>
      ) : challenge ? (
        <form className="card pad auth-card" onSubmit={submitCode}>
          <h1><BrandMark />{BRAND.name}</h1>
          <p className="small" style={{ marginTop: 0 }}>
            Type the six-digit code your authenticator app shows for this account now, or one of your recovery codes.
          </p>
          {error && <div className="alert bad">{error}</div>}
          <div className="field">
            <label htmlFor="code">Code</label>
            <input id="code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" autoFocus spellCheck={false} />
          </div>
          <div className="row between">
            <button type="button" className="link" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>Back</button>
            <button className="primary" type="submit" disabled={busy || !code.trim()}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
          </div>
        </form>
      ) : (
        <form className="card pad auth-card" onSubmit={submitPassword}>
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
      )}
      <SourceNotice />
    </div>
  );
}
