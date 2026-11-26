// Settings, Modules (item 15): what each module is and what it may do, and
// switching it on or off. A change applies when the app starts again.
import { useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks';
import { Badge, ErrorNote } from './ui';
import { Link } from '../router';
import { PERMISSION_TEXT, useModules, type ModuleInfo } from '../modules/useModules';

export function ModuleSettings() {
  const mods = useModules();
  const act = useAction();
  const [restarting, setRestarting] = useState(false);

  const toggle = async (m: ModuleInfo) => {
    if (await act.run(() => api.put(`/api/v1/modules/${m.manifest.id}/enabled`, { enabled: !m.enabled }))) mods.reload();
  };
  const restart = async () => {
    if (!confirm('Restart the app now? Running jobs continue after the restart.')) return;
    if (await act.run(() => api.post('/api/v1/system/restart'))) {
      setRestarting(true);
      // The app is back when the health check answers again.
      const wait = async () => {
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          try {
            await api.get('/api/v1/health');
            window.location.reload();
            return;
          } catch {
            // still restarting
          }
        }
      };
      void wait();
    }
  };

  if (!mods.data) return <ErrorNote error={mods.error} />;
  const pending = mods.data.modules.some((m) => m.restartNeeded);
  return (
    <div className="stack-cards">
      <div className="card pad">
        <h2 style={{ marginTop: 0 }}>Modules</h2>
        <p className="small muted">
          Optional features. Everything else works with every module switched off. A module reaches your machines only through the same
          connections and zone rules as patching, never sees a password or key, and sends data only to addresses you configure for it.
          Switching one on or off applies when the app starts again.
        </p>
        <ErrorNote error={act.error} />
        {pending && (
          <div className="alert warn row between" style={{ gap: 12 }}>
            <span>{restarting ? 'Restarting…' : 'A change waits for a restart of the app.'}</span>
            {mods.data.canRestart
              ? <button className="small" onClick={restart} disabled={restarting || act.busy}>Restart now</button>
              : <span className="small">Restart the app to apply it.</span>}
          </div>
        )}
        {!mods.data.modules.length && <p className="muted">No modules are installed.</p>}
      </div>
      {mods.data.modules.map((m) => (
        <div key={m.manifest.id} className="card pad">
          <div className="row between" style={{ gap: 12, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0 }}>
              {m.manifest.name} <span className="small faint">{m.manifest.version} · {m.manifest.type}</span>
            </h2>
            <span className="row" style={{ gap: 8 }}>
              {m.problem ? <Badge kind="bad" title={m.problem}>cannot load</Badge>
                : m.active ? <Badge kind="ok">on</Badge> : <Badge>off</Badge>}
              {m.restartNeeded && <Badge kind="warn">{m.enabled ? 'on after restart' : 'off after restart'}</Badge>}
              <button className="small" onClick={() => toggle(m)} disabled={act.busy || (!!m.problem && !m.enabled)}>
                {m.enabled ? 'Switch off' : 'Switch on'}
              </button>
            </span>
          </div>
          <p className="small" style={{ marginBottom: 6 }}>{m.manifest.description}</p>
          {m.problem && <div className="alert bad small">{m.problem}</div>}
          <div className="small muted">It may:</div>
          <ul className="small" style={{ marginTop: 4 }}>
            {m.manifest.permissions.map((p) => <li key={p}>{PERMISSION_TEXT[p] ?? p}</li>)}
            {!m.manifest.permissions.length && <li className="muted">nothing beyond its own pages</li>}
          </ul>
          {!!m.manifest.network?.length && (
            <div className="alert warn small">
              <strong>Needs the internet from the app's VM</strong>, which the rest of the app does not. It would fetch from these addresses, and only
              after you confirm each one on its page:
              <ul style={{ margin: '6px 0 0' }}>
                {m.manifest.network.map((n) => (
                  <li key={n.name}><span className="mono">{n.url}</span>: {n.purpose}{n.key ? ` ${n.key}` : ''}</li>
                ))}
              </ul>
            </div>
          )}
          {m.active && m.pages.length > 0 && (
            <div className="small">Open: {m.pages.map((p) => <Link key={p.path} to={`/m/${m.manifest.id}${p.path ? `/${p.path}` : ''}`}>{p.title}</Link>)}</div>
          )}
        </div>
      ))}
    </div>
  );
}
