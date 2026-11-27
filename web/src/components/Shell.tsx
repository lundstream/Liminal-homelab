import { useState, type ComponentType } from 'react';
import { api } from '../api';
import { Link, matchPath, useLocation } from '../router';
import { applyTheme, loadTheme, type ThemeChoice } from '../theme';
import type { Me } from '../App';
import { Placeholder } from '../pages/Placeholder';
import { TargetsPage } from '../pages/Targets';
import { OverviewPage } from '../pages/Overview';
import { StatusPage } from '../pages/Status';
import { PortalsPage } from '../pages/Portals';
import { BRAND } from '../brand';
import { BrandMark } from './BrandMark';
import { SettingsPage } from '../pages/Settings';
import { FindingsPage } from '../pages/Findings';
import { InstalledPage } from '../pages/Installed';
import { RingsPage } from '../pages/Rings';
import { JobsPage } from '../pages/Jobs';
import { JobDetailPage } from '../pages/JobDetail';
import { ScheduleDetailPage, SchedulesPage } from '../pages/Schedules';
import { ZonesProvider } from '../zones';
import { ModulePage } from '../pages/ModulePage';
import { useModules } from '../modules/useModules';
import { DemoBanner, demoInfo } from './DemoBanner';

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
  { to: '/status', label: 'Status', match: ['/status'] },
  { to: '/portals', label: 'Portals', match: ['/portals'] },
  { to: '/jobs', label: 'Jobs', match: ['/jobs', '/jobs/:id'] },
  { to: '/schedules', label: 'Schedules', match: ['/schedules', '/schedules/:id'] },
  { to: '/findings', label: 'Findings', match: ['/findings'] },
  { to: '/installed', label: 'Installed', match: ['/installed'] },
  { to: '/rings', label: 'Rings', match: ['/rings'] },
  { to: '/targets', label: 'Targets', match: ['/targets', '/targets/:id', '/credentials'] },
  { to: '/settings', label: 'Settings', match: ['/settings'] },
];

const ROUTES: RouteDef[] = [
  { path: '/', component: OverviewPage },
  { path: '/status', component: StatusPage },
  { path: '/portals', component: PortalsPage },
  { path: '/jobs', component: JobsPage },
  { path: '/jobs/:id', component: JobDetailPage },
  { path: '/schedules', component: SchedulesPage },
  { path: '/schedules/:id', component: ScheduleDetailPage },
  { path: '/findings', component: FindingsPage },
  { path: '/installed', component: InstalledPage },
  { path: '/rings', component: RingsPage },
  { path: '/targets', component: TargetsPage },
  { path: '/settings', component: SettingsPage },
  // Pages of loaded modules (item 15).
  { path: '/m/:module', component: ModulePage },
  { path: '/m/:module/:page', component: ModulePage },
];

export function Shell({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const { path } = useLocation();
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme());
  // Menu entries of loaded modules; a disabled module has none.
  const mods = useModules();
  const moduleNav = (mods.data?.modules ?? []).filter((m) => m.active).flatMap((m) => m.pages.filter((p) => p.nav).map((p) => ({
    to: `/m/${m.manifest.id}${p.path ? `/${p.path}` : ''}`, label: p.title,
  })));
  const nav = [...NAV.slice(0, -1), ...moduleNav.map((m) => ({ ...m, match: [m.to] })), NAV[NAV.length - 1]];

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
    await api.post('/api/v1/auth/logout').catch(() => undefined);
    onSignedOut();
  };

  return (
    <ZonesProvider>
      <div className={demoInfo() ? 'demo-top' : undefined}>
      <DemoBanner />
      <header className="topbar">
        <Link to="/" className="brand">
          <BrandMark />
          {BRAND.shortName}
        </Link>
        <nav className="nav">
          {nav.map((n) => (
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
      </div>
      <main>
        {page ? <page.def.component me={me} params={page.params} /> : <Placeholder title="Page not found" />}
      </main>
    </ZonesProvider>
  );
}
