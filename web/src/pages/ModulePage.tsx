// Shows a module's page at /m/<id>/<page>, only while the module is loaded.
import type { PageProps } from '../components/Shell';
import { ErrorNote } from '../components/ui';
import { Link } from '../router';
import { MODULE_PAGES } from '../modules';
import { useModules } from '../modules/useModules';

export function ModulePage({ params }: PageProps) {
  const mods = useModules();
  const id = params.module;
  const sub = params.page ?? '';
  if (!mods.data) return <ErrorNote error={mods.error} />;
  const info = mods.data.modules.find((m) => m.manifest.id === id);
  const Page = MODULE_PAGES[id]?.[sub];
  if (!info || !info.active || !Page || !info.pages.some((p) => p.path === sub)) {
    return (
      <div className="card pad">
        <h1 style={{ marginTop: 0 }}>{info?.manifest.name ?? 'Module'}</h1>
        <p className="muted">
          {info ? 'This module is not enabled, or not loaded since the last start.' : 'There is no such module.'}{' '}
          <Link to="/settings#modules">Settings, Modules</Link>
        </p>
      </div>
    );
  }
  return <Page moduleId={id} rest={params.rest ?? ''} />;
}
