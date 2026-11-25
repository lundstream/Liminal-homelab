// Patching and schedule settings (item 11): safety-net retention, backup storage,
// concurrency, and how often the app looks at the homelab.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { ErrorNote } from './ui';

interface General {
  values: Record<string, number | string>;
  defaults: Record<string, number | string>;
  ranges: Record<string, [number, number]>;
}

const FIELDS: Array<{ key: string; label: string; hint?: string; group: 'patch' | 'schedule' }> = [
  { key: 'patch.snapshotRetentionHours', label: 'Keep safety-net snapshots for (hours)', hint: 'After a successful job; a rolled-back job keeps its safety net 7 days.', group: 'patch' },
  { key: 'patch.backupStorage', label: 'Backup storage for guests that cannot snapshot', hint: 'Proxmox storage id. Empty: the first backup storage, PBS first.', group: 'patch' },
  { key: 'jobs.maxConcurrent', label: 'Jobs at the same time', hint: 'Never more than one per Proxmox node or Docker host. Takes effect after a restart.', group: 'patch' },
  { key: 'files.maxUploadMb', label: 'Largest uploaded file (MB)', hint: 'Zip packages for software installation. A larger upload is refused before anything is stored.', group: 'patch' },
  { key: 'policy.intervalMinutes', label: 'Turn due updates into jobs every (minutes)', group: 'schedule' },
  { key: 'inventory.intervalMinutes', label: 'Look for new guests and containers every (minutes)', group: 'schedule' },
  { key: 'state.intervalMinutes', label: 'Collect state every (minutes)', group: 'schedule' },
  { key: 'state.refreshHours', label: 'Refresh package lists at most every (hours)', group: 'schedule' },
  { key: 'state.registryCheckHours', label: 'Ask registries for new images at most every (hours)', hint: 'Docker Hub limits anonymous pulls; checking more often can hit that limit.', group: 'schedule' },
  { key: 'scan.intervalHours', label: 'Scan images every (hours)', group: 'schedule' },
  { key: 'scan.maxAgeHours', label: 'Scan an image again after (hours)', group: 'schedule' },
];

export function GeneralSettings() {
  const data = useApi<General>('/api/v1/settings/general');
  const [form, setForm] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (data.data) setForm(Object.fromEntries(Object.entries(data.data.values).map(([k, v]) => [k, String(v)])));
  }, [data.data]);
  if (!data.data) return <ErrorNote error={data.error} />;

  const save = async () => {
    setSaved(false);
    const body: Record<string, number | string> = {};
    for (const f of FIELDS) body[f.key] = f.key === 'patch.backupStorage' ? form[f.key].trim() : Number(form[f.key]);
    if (await run(() => api.put('/api/v1/settings/general', body))) {
      setSaved(true);
      data.reload();
    }
  };
  const field = (f: (typeof FIELDS)[number]) => {
    const range = data.data!.ranges[f.key];
    return (
      <div className="field" key={f.key}>
        <label>{f.label}</label>
        <input
          value={form[f.key] ?? ''} inputMode={range ? 'numeric' : undefined}
          onChange={(e) => { setSaved(false); setForm({ ...form, [f.key]: e.target.value }); }}
          placeholder={String(data.data!.defaults[f.key] ?? '')}
        />
        <div className="hint">{f.hint ? `${f.hint} ` : ''}{range ? `${range[0]} to ${range[1]}, default ${data.data!.defaults[f.key]}.` : ''}</div>
      </div>
    );
  };
  return (
    <div className="stack-cards">
      <ErrorNote error={error} />
      {saved && <div className="alert ok">Saved.</div>}
      <div className="card pad">
        <h2 style={{ marginTop: 0 }}>Patching</h2>
        <div className="form-grid">{FIELDS.filter((f) => f.group === 'patch').map(field)}</div>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Delays, deadlines, maintenance windows and approval are set per ring, under Rings. Proxmox host patching is not in this version:
          updates of the nodes themselves are shown but not applied.
        </p>
      </div>
      <div className="card pad">
        <h2 style={{ marginTop: 0 }}>Schedules</h2>
        <div className="form-grid">{FIELDS.filter((f) => f.group === 'schedule').map(field)}</div>
        <p className="small muted" style={{ marginBottom: 0 }}>
          How often the app looks at things. Scheduled scripts and software installs have their own times, set per schedule under Schedules, in the
          installation's time zone.
        </p>
      </div>
      <div><button className="primary" onClick={save} disabled={busy}>Save</button></div>
    </div>
  );
}
