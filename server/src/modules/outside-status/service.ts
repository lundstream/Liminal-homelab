// Outside services (item 40): whether services outside the home are up, from each service's own
// Atlassian Statuspage feed (/api/v2/status.json and /api/v2/incidents/unresolved.json). Nothing is
// fetched until the owner has confirmed the service's address as an endpoint; requests go through
// the core (only that address, no redirects followed, a timeout), and every answer is untrusted data:
// only known fields, as plain text, cut short.
import type { ModuleApi, ModuleManifest, StatusSection } from '../api';

export interface Service { endpoint: string; name: string; url: string; builtIn: boolean }
export interface Incident { name: string; impact: string; status: string; updatedAt: string | null }
export interface Result {
  endpoint: string;
  state: 'ok' | 'warning' | 'critical' | 'unknown';
  indicator: string | null;
  description: string | null;
  incidents: Incident[];
  checkedAt: string;
  error: string | null;
  /** The last check that worked. */
  okAt: string | null;
}

const NAMES: Record<string, string> = { github: 'GitHub', cloudflare: 'Cloudflare' };
const TIMEOUT = 15_000;
/** A plain client name: nothing about the installation or its owner. */
const HEADERS = { accept: 'application/json', 'user-agent': 'homelab-outside-status/1.0' };
const cut = (s: unknown, n: number) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** Statuspage's overall indicator: none, minor, major, critical (and maintenance). */
export function stateOf(indicator: string | null): Result['state'] {
  switch (indicator) {
    case 'none': return 'ok';
    case 'minor': case 'maintenance': return 'warning';
    case 'major': case 'critical': return 'critical';
    default: return 'unknown';
  }
}

/** /api/v2/status.json; throws if the answer is not in Statuspage's format. */
export function parseStatus(text: string): { indicator: string; description: string } {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('the answer is not JSON: is this a Statuspage status page?');
  }
  const st = (j as { status?: { indicator?: unknown; description?: unknown } })?.status;
  const indicator = cut(st?.indicator, 20);
  if (!['none', 'minor', 'major', 'critical', 'maintenance'].includes(indicator)) throw new Error('the answer is not in the Statuspage format (no status indicator)');
  return { indicator, description: cut(st?.description, 120) };
}

/** /api/v2/incidents/unresolved.json: at most five, plain text. */
export function parseIncidents(text: string): Incident[] {
  try {
    const list = (JSON.parse(text) as { incidents?: unknown[] })?.incidents;
    if (!Array.isArray(list)) return [];
    return list.slice(0, 5).map((i) => {
      const x = i as Record<string, unknown>;
      const at = cut(x.updated_at, 40);
      return { name: cut(x.name, 160), impact: cut(x.impact, 20), status: cut(x.status, 30), updatedAt: at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null };
    }).filter((i) => i.name);
  } catch {
    return [];
  }
}

/** The address an owner may add: https, no user name or password, no query; its origin and path. */
export function checkAddress(raw: string): string {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new Error('The address must be a URL like https://status.example.com');
  }
  if (u.protocol !== 'https:') throw new Error('Only https addresses: the answer comes from the internet');
  if (u.username || u.password) throw new Error('No user name or password in the address');
  if (u.search || u.hash) throw new Error('The status page\'s own address, without ? or #');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export async function services(api: ModuleApi, manifest: ModuleManifest): Promise<Array<Service & { confirmedUrl: string | null }>> {
  const builtIn: Service[] = (manifest.network ?? []).map((n) => ({ endpoint: n.name, name: NAMES[n.name] ?? n.name, url: n.url, builtIn: true }));
  const added = (await api.store.find<{ endpoint: string; name: string; url: string }>('services')).map((r) => ({ ...r.data, builtIn: false }));
  return Promise.all([...builtIn, ...added].map(async (s) => ({ ...s, confirmedUrl: (await api.http.endpoint(s.endpoint))?.url ?? null })));
}

async function checkOne(api: ModuleApi, endpoint: string, prev: Result | null): Promise<Result> {
  const checkedAt = api.now().toISOString();
  try {
    const r = await api.http.request(endpoint, { path: '/api/v2/status.json', headers: HEADERS, timeoutMs: TIMEOUT });
    if (r.status !== 200) throw new Error(`answered HTTP ${r.status}${r.status >= 300 && r.status < 400 ? ' (a redirect; redirects are not followed)' : ''}`);
    const { indicator, description } = parseStatus(r.text);
    let incidents: Incident[] = [];
    if (indicator !== 'none') {
      const i = await api.http.request(endpoint, { path: '/api/v2/incidents/unresolved.json', headers: HEADERS, timeoutMs: TIMEOUT }).catch(() => null);
      if (i?.status === 200) incidents = parseIncidents(i.text);
    }
    return { endpoint, state: stateOf(indicator), indicator, description, incidents, checkedAt, error: null, okAt: checkedAt };
  } catch (err) {
    return { endpoint, state: 'unknown', indicator: null, description: null, incidents: [], checkedAt, error: cut((err as Error).message, 300), okAt: prev?.okAt ?? null };
  }
}

let running: Promise<void> | null = null;
export const checking = () => !!running;

/** One round: every service whose address the owner confirmed; nothing else is asked. */
export async function checkAll(api: ModuleApi, manifest: ModuleManifest): Promise<void> {
  if (running) return running;
  running = (async () => {
    for (const s of await services(api, manifest)) {
      if (!s.confirmedUrl) continue;
      const prev = (await api.store.get<Result>('results', s.endpoint))?.data ?? null;
      await api.store.put('results', await checkOne(api, s.endpoint, prev), { key: s.endpoint });
    }
  })().finally(() => { running = null; });
  return running;
}

export async function overview(api: ModuleApi, manifest: ModuleManifest) {
  const list = await services(api, manifest);
  const results = new Map((await api.store.find<Result>('results')).map((r) => [r.data.endpoint, r.data]));
  return { services: list.map((s) => ({ ...s, result: s.confirmedUrl ? results.get(s.endpoint) ?? null : null })), checking: checking() };
}

/** The Status page's section and the wall view's (permission ui.status). */
export async function section(api: ModuleApi, manifest: ModuleManifest): Promise<StatusSection | null> {
  const { services: list } = await overview(api, manifest);
  if (!list.length) return null;
  return {
    title: 'Outside services',
    note: 'From each service\'s own status page, every ten minutes, once you have confirmed its address.',
    rows: list.map((s) => {
      const r = s.result;
      if (!s.confirmedUrl) return { name: s.name, state: 'unknown' as const, text: 'Not checked: confirm its address on the Outside services page', at: null, link: null };
      if (!r) return { name: s.name, state: 'unknown' as const, text: 'Not checked yet', at: null, link: s.confirmedUrl };
      if (r.error) return { name: s.name, state: 'unknown' as const, text: `Could not be checked: ${r.error}${r.okAt ? '' : ''}`, at: new Date(r.checkedAt), link: s.confirmedUrl };
      const inc = r.incidents.map((i) => i.name).join('; ');
      return { name: s.name, state: r.state, text: `${r.description ?? r.indicator}${inc ? `: ${inc}` : ''}`, at: new Date(r.checkedAt), link: s.confirmedUrl };
    }),
  };
}
