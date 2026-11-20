// Zones in the UI (item 17). With one zone, nothing about zones is shown;
// creating a second zone reveals zone selection on targets, credentials, rings
// and job history.
import { createContext, useContext, type ReactNode } from 'react';
import { useApi } from './hooks';

export interface Zone {
  id: string;
  name: string;
  description: string;
  tier: string | null;
  executor: string;
  isDefault: boolean;
  targets: number;
  credentials: number;
}

interface ZonesState {
  zones: Zone[];
  /** True once a second zone exists: only then is anything about zones shown. */
  multi: boolean;
  reload: () => void;
  name: (id: string | null | undefined) => string;
  defaultId: string | null;
}

const Ctx = createContext<ZonesState>({ zones: [], multi: false, reload: () => undefined, name: () => '', defaultId: null });

export function ZonesProvider({ children }: { children: ReactNode }) {
  const res = useApi<{ zones: Zone[] }>('/api/v1/zones', { refreshMs: 60_000 });
  const zones = res.data?.zones ?? [];
  const state: ZonesState = {
    zones,
    multi: zones.length > 1,
    reload: res.reload,
    name: (id) => {
      const z = zones.find((x) => x.id === id);
      return z ? (z.tier ? `${z.name} (${z.tier})` : z.name) : '';
    },
    defaultId: zones.find((z) => z.isDefault)?.id ?? zones[0]?.id ?? null,
  };
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export function useZones() {
  return useContext(Ctx);
}

/** A zone select that renders nothing while only one zone exists. */
export function ZoneSelect(props: { value: string; onChange: (id: string) => void; label?: string; disabled?: boolean }) {
  const { zones, multi, name } = useZones();
  if (!multi) return null;
  return (
    <div className="field">
      <label>{props.label ?? 'Zone'}</label>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)} disabled={props.disabled}>
        {zones.map((z) => (
          <option key={z.id} value={z.id}>{name(z.id)}</option>
        ))}
      </select>
    </div>
  );
}
