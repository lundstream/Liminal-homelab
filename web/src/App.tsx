import { useEffect, useState } from 'react';
import { api, onUnauthorized } from './api';
import { LoginPage } from './pages/Login';
import { SetupPage } from './pages/Setup';
import { Shell } from './components/Shell';
import { BRAND } from './brand';
import { WallView } from './pages/Wall';
import { setDemo, type DemoInfo } from './components/DemoBanner';
import { StepUpDialog } from './components/StepUp';

document.title = BRAND.name;

export interface Me {
  id: string;
  username: string;
}

interface AuthState {
  setupRequired: boolean;
  user: Me | null;
  /** Item 44: set only in the demo, with its one documented account. */
  demo: DemoInfo | null;
}

export function App() {
  const [state, setState] = useState<AuthState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    api.get<AuthState>('/api/v1/auth/state').then((s) => {
      setDemo(s.demo ?? null);
      if (s.demo) document.title = `${s.demo.public ? 'Public demo' : 'Demo'} · ${BRAND.name}`;
      setState(s);
    }).catch((e: Error) => setError(e.message));

  useEffect(() => {
    onUnauthorized(() => setState((s) => (s ? { ...s, user: null } : s)));
    void refresh();
  }, []);

  if (error) {
    return (
      <div className="auth-wrap">
        <div className="alert bad">Cannot reach the {BRAND.shortName} server: {error}</div>
      </div>
    );
  }
  if (!state) return null;
  if (state.setupRequired) return <SetupPage onDone={refresh} />;
  if (!state.user) return <LoginPage onDone={refresh} />;
  // Item 37: the wall view, full screen without the app's frame, behind the same sign-in.
  if (location.pathname === '/wall') return <WallView />;
  return (
    <>
      <Shell me={state.user} onSignedOut={refresh} />
      {/* Item 55: asks for the second factor again when an action needs it. */}
      <StepUpDialog />
    </>
  );
}
