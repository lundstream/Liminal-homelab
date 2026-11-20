import { useState, type ComponentType } from 'react';
import { api } from '../api';
import { Link, matchPath, useLocation } from '../router';
import { applyTheme, loadTheme, type ThemeChoice } from '../theme';
import type { Me } from '../App';
import { Placeholder } from '../pages/Placeholder';
import { TargetsPage } from '../pages/Targets';
import { OverviewPage } from '../pages/Overview';
import { BRAND } from '../brand';
import { SettingsPage } from '../pages/Settings';
import { FindingsPage } from '../pages/Findings';
import { RingsPage } from '../pages/Rings';
import { JobDetailPage, JobsPage } from '../pages/Jobs';
import { ZonesProvider } from '../zones';

export interface PageProps {
  me: Me;
  params: Record<string, string>;
}

interface RouteDef {
  path: string;
  component: ComponentType<PageProps>;
}

const NAV: Array<{ to: string; label: string; match: string[] }> = [
  { to: '/', label: 'Overview', match: ['/'] },
  { to: '/jobs', label: 'Jobs', match: ['/jobs', '/jobs/:id'] },
  { to: '/findings', label: 'Findings', match: ['/findings'] },
  { to: '/rings', label: 'Rings', match: ['/rings'] },
  { to: '/targets', label: 'Targets', match: ['/targets', '/targets/:id', '/credentials'] },
  { to: '/settings', label: 'Settings', match: ['/settings'] },
];

const ROUTES: RouteDef[] = [
  { path: '/', component: OverviewPage },
  { path: '/jobs', component: JobsPage },
  { path: '/jobs/:id', component: JobDetailPage },
  { path: '/findings', component: FindingsPage },
  { path: '/rings', component: RingsPage },
  { path: '/targets', component: TargetsPage },
  { path: '/settings', component: SettingsPage },
];

export function Shell({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const { path } = useLocation();
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme());

  let page: { def: RouteDef; params: Record<string, string> } | null = null;
  for (const def of ROUTES) {
    const params = matchPath(def.path, path);
    if (params) {
      page = { def, params };
      break;
    }
  }

  const cycleTheme = () => {
    const next: ThemeChoice = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
    setTheme(next);
    applyTheme(next);
  };

  const signOut = async () => {
    await api.post('/api/auth/logout').catch(() => undefined);
    onSignedOut();
  };

  return (
    <ZonesProvider>
      <header className="topbar">
        <Link to="/" className="brand">
          {BRAND.shortName}
        </Link>
        <nav className="nav">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} className={n.match.some((m) => matchPath(m, path)) ? 'active' : ''}>
              {n.label}
            </Link>
          ))}
        </nav>
        <span className="spacer" />
        <span className="user">
          <button className="link small" onClick={cycleTheme} title="Theme: system, light or dark">
            Theme: {theme}
          </button>
          <span>{me.username}</span>
          <button className="small" onClick={signOut}>
            Sign out
          </button>
        </span>
      </header>
      <main>
        {page ? <page.def.component me={me} params={page.params} /> : <Placeholder title="Page not found" />}
      </main>
    </ZonesProvider>
  );
}
