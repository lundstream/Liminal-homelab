import { useEffect, useState, type ComponentType } from 'react';
import { api } from '../api';
import { Link, matchPath, navigate, useLocation } from '../router';
import { applyTheme, loadTheme, type ThemeChoice } from '../theme';
import type { Me } from '../App';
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
import { MachinePage } from '../pages/Machine';
import { PlanPage } from '../pages/Plan';
import { ZonesProvider } from '../zones';
import { ModulePage } from '../pages/ModulePage';
import { useModules } from '../modules/useModules';
import { DemoBanner, demoInfo } from './DemoBanner';
import { SearchDialog } from './Search';

export interface PageProps {
  me: Me;
  params: Record<string, string>;
}

interface RouteDef {
  path: string;
  component: ComponentType<PageProps>;
}

export type NavGroupId = 'overview' | 'machines' | 'patching' | 'settings';
export interface NavItem { to: string; label: string; match: string[] }
interface NavGroup { id: NavGroupId; label: string; items: NavItem[] }

// Item 53 (D-215): the top level says what a person wants to do, not how the code is organised:
// see how things are (Overview), look at what they have (Machines), see what will happen and what did
// (Patching), and set it up (Settings). Each group's pages are a row under the top bar. Every old address
// still works: /targets is the machines list, and nothing that was linked before moved.
export const NAV_GROUPS: NavGroup[] = [
  { id: 'overview', label: 'Overview', items: [
    { to: '/', label: 'Overview', match: ['/'] },
    { to: '/status', label: 'Status', match: ['/status'] },
  ] },
  { id: 'machines', label: 'Machines', items: [
    { to: '/machines', label: 'Machines', match: ['/machines', '/machines/:id', '/targets', '/targets/:id', '/credentials'] },
    { to: '/installed', label: 'Installed software', match: ['/installed'] },
    { to: '/findings', label: 'Findings', match: ['/findings'] },
    { to: '/portals', label: 'Portals', match: ['/portals'] },
  ] },
  { id: 'patching', label: 'Patching', items: [
    // Item 54: what will happen in the next 14 days comes first; Jobs is what did.
    { to: '/plan', label: 'Plan', match: ['/plan'] },
    { to: '/jobs', label: 'Jobs', match: ['/jobs', '/jobs/:id'] },
    { to: '/schedules', label: 'Schedules and scripts', match: ['/schedules', '/schedules/:id'] },
    { to: '/rings', label: 'Rings and windows', match: ['/rings'] },
  ] },
  { id: 'settings', label: 'Settings', items: [
    { to: '/settings', label: 'Settings', match: ['/settings'] },
  ] },
];

const ROUTES: RouteDef[] = [
  { path: '/', component: OverviewPage },
  { path: '/status', component: StatusPage },
  { path: '/portals', component: PortalsPage },
  { path: '/plan', component: PlanPage },
  { path: '/jobs', component: JobsPage },
  { path: '/jobs/:id', component: JobDetailPage },
  { path: '/schedules', component: SchedulesPage },
  { path: '/schedules/:id', component: ScheduleDetailPage },
  { path: '/findings', component: FindingsPage },
  { path: '/installed', component: InstalledPage },
  { path: '/rings', component: RingsPage },
  { path: '/machines', component: TargetsPage },
  { path: '/machines/:id', component: MachinePage },
  // The addresses before item 53.
  { path: '/targets', component: TargetsPage },
  { path: '/credentials', component: TargetsPage },
  { path: '/settings', component: SettingsPage },
  // Pages of loaded modules (item 15).
  { path: '/m/:module', component: ModulePage },
  { path: '/m/:module/:page', component: ModulePage },
];

/** The menu with the pages of the modules that are on, each in the group its module asks for. */
export function useNav(): NavGroup[] {
  const mods = useModules();
  const extra = (mods.data?.modules ?? []).filter((m) => m.active).flatMap((m) => m.pages.filter((p) => p.nav).map((p) => ({
    group: (p.group ?? 'machines') as NavGroupId,
    item: { to: `/m/${m.manifest.id}${p.path ? `/${p.path}` : ''}`, label: p.title, match: [`/m/${m.manifest.id}${p.path ? `/${p.path}` : ''}`] },
  })));
  return NAV_GROUPS.map((g) => ({ ...g, items: [...g.items, ...extra.filter((e) => e.group === g.id).map((e) => e.item)] }));
}

export function Shell({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const { path } = useLocation();
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme());
  const [searching, setSearching] = useState(false);
  const groups = useNav();
  const isActive = (i: NavItem) => i.match.some((m) => matchPath(m, path));
  const active = groups.find((g) => g.items.some(isActive)) ?? null;

  // The search opens from any page with "/" or Ctrl+K (Cmd+K), unless the key is typed into a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setSearching(true);
      } else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
      <div className={demoInfo() ? 'demo-top' : 'top'}>
      <DemoBanner />
      <header className="topbar">
        <Link to="/" className="brand">
          <BrandMark />
          {BRAND.shortName}
        </Link>
        <nav className="nav" aria-label="Main">
          {groups.map((g) => (
            <Link key={g.id} to={g.items[0].to} className={active?.id === g.id ? 'active' : ''}>
              {g.label}
            </Link>
          ))}
        </nav>
        <span className="spacer" />
        <span className="user">
          <button className="search-open" onClick={() => setSearching(true)} title="Search machines, packages, CVEs, jobs, scripts and pages (press / or Ctrl+K)" aria-keyshortcuts="/ Control+K">
            Search <kbd>/</kbd>
          </button>
          <button className="link small" onClick={cycleTheme} title="Theme: system, light or dark">
            Theme: {theme}
          </button>
          <span>{me.username}</span>
          <button className="small" onClick={signOut}>
            Sign out
          </button>
        </span>
      </header>
      {active && active.items.length > 1 && (
        <nav className="subnav" aria-label={active.label}>
          {active.items.map((i) => (
            <Link key={i.to} to={i.to} className={isActive(i) ? 'active' : ''}>{i.label}</Link>
          ))}
        </nav>
      )}
      </div>
      <main>
        {page ? <page.def.component me={me} params={page.params} /> : <NotFound />}
      </main>
      {searching && <SearchDialog groups={groups} onClose={() => setSearching(false)} onGo={(to) => { setSearching(false); navigate(to); window.scrollTo(0, 0); }} />}
    </ZonesProvider>
  );
}

function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p className="muted">This address is not a page of the app. The menu above has every page, the search (press /) finds them by name, and <Link to="/">the overview</Link> is the start.</p>
    </>
  );
}
