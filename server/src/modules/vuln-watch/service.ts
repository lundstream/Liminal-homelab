// The vulnerability watch's work (item 32): fetching from the two sources the owner confirmed,
// slowly and from a cache, and turning what is cached plus the core's findings into the two
// views ("the world" and "here") and the overview card. Nothing is fetched from an address the
// owner has not confirmed as an endpoint; the core keeps requests on it (api.http).
import type { KnownFinding, ModuleApi, OverviewCard, VulnRatingInput } from '../api';
import {
  CVE_ID, SEVERITIES, SEVERITY_RANK, countPath, cvePath, lastWeeks, parseCount, parseCve, parseKev, KEV_PATH,
  type CveInfo, type KevEntry, type Severity, type Week,
} from './sources';
import { refreshFixes, type FixesResult } from './fixes';

export const WEEKS = 12;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The NVD allows 5 requests in 30 s without a key and 50 with one; keep a margin. */
export const SPACING_MS = { withoutKey: 6_500, withKey: 700 };
/** Requests to the NVD per run: about 4 minutes without a key. */
export const RUN_BUDGET = { withoutKey: 36, withKey: 300 };
/** A CVE's severity and text are fetched again after this long. */
const CVE_MAX_AGE = 7 * DAY;

export type SourceName = 'nvd' | 'kev' | 'debian' | 'ubuntu' | 'msrc';
export interface SourceState { lastOkAt: string | null; lastErrorAt: string | null; lastError: string | null; nextAllowedAt: number }
export interface WeekCounts { start: string; end: string; total: number; counts: Record<Severity, number>; fetchedAt: string }
export interface CachedCve extends CveInfo { fetchedAt: string; unknown?: boolean }
export interface KevCatalog { version: string | null; fetchedAt: string; entries: Record<string, KevEntry> }

/** A source answered with a refusal or an outage: stop asking it in this run. */
class SourceDown extends Error {}

export interface Deps {
  api: ModuleApi;
  /** Waits; tests pass one that moves the core's fake clock. */
  sleep: (ms: number) => Promise<void>;
}

const iso = (d: Date) => d.toISOString();

export async function sourceState(api: ModuleApi, name: SourceName): Promise<SourceState> {
  return (await api.store.get<SourceState>('sources', name))?.data ?? { lastOkAt: null, lastErrorAt: null, lastError: null, nextAllowedAt: 0 };
}
async function saveSource(api: ModuleApi, name: SourceName, patch: Partial<SourceState>) {
  await api.store.put('sources', { ...(await sourceState(api, name)), ...patch }, { key: name });
}

/** One request to a confirmed source, spaced for its rate limit; returns the body, or null for "not found". */
async function fetchFrom(d: Deps, name: SourceName, path: string): Promise<string | null> {
  const ep = await d.api.http.endpoint(name);
  if (!ep) throw new Error(`${name} is not confirmed`);
  const spacing = name === 'nvd' ? (ep.hasSecret ? SPACING_MS.withKey : SPACING_MS.withoutKey) : 1_000;
  const st = await sourceState(d.api, name);
  const wait = st.nextAllowedAt - d.api.now().getTime();
  if (wait > 0) await d.sleep(wait);
  let res;
  try {
    res = await d.api.http.request(name, {
      // The NVD answers a count over a whole week slowly at times (on the lab, once over 30 s).
      path, timeoutMs: name === 'kev' ? 60_000 : 90_000, headers: { accept: 'application/json' },
      // The core puts the sealed key into the header; the module never sees it.
      secretHeader: name === 'nvd' && ep.hasSecret ? { header: 'apiKey' } : undefined,
    });
  } catch (err) {
    await saveSource(d.api, name, { nextAllowedAt: d.api.now().getTime() + spacing });
    throw new SourceDown((err as Error).message);
  }
  await saveSource(d.api, name, { nextAllowedAt: d.api.now().getTime() + spacing });
  if (res.status === 404) return null;
  if (res.status === 429 || res.status === 403 || res.status >= 500) {
    throw new SourceDown(`${name === 'nvd' ? 'The NVD' : 'CISA'} answered ${res.status}${res.headers.message ? `: ${res.headers.message}` : ''}`);
  }
  if (res.status !== 200) throw new SourceDown(`${name} answered ${res.status}${res.headers.message ? `: ${res.headers.message}` : ''}`);
  return res.text;
}

export interface RefreshResult { kev: 'fetched' | 'fresh' | 'not confirmed' | 'down'; weeks: number; cves: number; requests: number; errors: string[]; fixes?: FixesResult }

let running: Promise<RefreshResult> | null = null;

/** One bounded round of fetching. Runs one at a time; a second call while one runs gets its result. */
export function refresh(d: Deps): Promise<RefreshResult> {
  running ??= doRefresh(d).finally(() => { running = null; });
  return running;
}
export const refreshing = () => running !== null;

async function doRefresh(d: Deps): Promise<RefreshResult> {
  const { api } = d;
  const now = api.now();
  const r: RefreshResult = { kev: 'not confirmed', weeks: 0, cves: 0, requests: 0, errors: [] };

  // CISA's catalogue: one file, once a day.
  if (await api.http.endpoint('kev')) {
    const cached = await api.store.get<KevCatalog>('kev', 'catalog');
    if (cached && now.getTime() - Date.parse(cached.data.fetchedAt) < 20 * HOUR) r.kev = 'fresh';
    else {
      try {
        const text = await fetchFrom(d, 'kev', KEV_PATH);
        if (!text) throw new SourceDown('CISA answered 404 for the catalogue');
        const kev = parseKev(text);
        await api.store.put<KevCatalog>('kev', { ...kev, fetchedAt: iso(now) }, { key: 'catalog' });
        await saveSource(api, 'kev', { lastOkAt: iso(api.now()), lastError: null });
        r.kev = 'fetched';
      } catch (err) {
        r.kev = 'down';
        r.errors.push((err as Error).message);
        await saveSource(api, 'kev', { lastErrorAt: iso(api.now()), lastError: (err as Error).message });
      }
    }
  }

  // Item 47: what the pending updates fix, from the confirmed fix sources (each on its own schedule).
  try {
    r.fixes = await refreshFixes({
      api,
      spaced: async (name) => {
        const st = await sourceState(api, name);
        const wait = st.nextAllowedAt - api.now().getTime();
        if (wait > 0) await d.sleep(wait);
        await saveSource(api, name, { nextAllowedAt: api.now().getTime() + 1_500 });
      },
      kev: async () => {
        const c = (await api.store.get<KevCatalog>('kev', 'catalog'))?.data;
        return c ? new Set(Object.keys(c.entries)) : null;
      },
    });
    r.errors.push(...r.fixes.errors);
  } catch (err) {
    r.errors.push(`fixes: ${(err as Error).message}`);
    api.log.warn('vulnerability watch: the fixes of pending updates failed', { error: (err as Error).message });
  }

  const nvd = await api.http.endpoint('nvd');
  if (!nvd) return r;
  let budget = nvd.hasSecret ? RUN_BUDGET.withKey : RUN_BUDGET.withoutKey;
  try {
    // Weekly counts, newest first. A week is asked again while the NVD still scores it (its
    // first 30 days, at most twice a day); after that its counts are kept as they are. Without a
    // key a run asks for the three newest weeks, then the CVEs here (what the owner acts on),
    // then the older weeks, so neither view waits an hour for the other.
    const due: Week[] = [];
    for (const w of lastWeeks(now, WEEKS).reverse()) {
      const have = (await api.store.get<WeekCounts>('weeks', w.start))?.data;
      const settled = Date.parse(`${w.end}T23:59:59Z`) < now.getTime() - 30 * DAY;
      if (!have || (!settled && now.getTime() - Date.parse(have.fetchedAt) >= 12 * HOUR)) due.push(w);
    }
    const weeks = async (max: number) => {
      while (due.length && max-- > 0 && budget >= SEVERITIES.length + 1) {
        await fetchWeek(d, due.shift()!);
        budget -= SEVERITIES.length + 1;
        r.requests += SEVERITIES.length + 1;
        r.weeks++;
      }
    };
    await weeks(3);
    // The CVEs the core already knows on these machines: severity, date and one line.
    const ids = [...new Set((await api.findings.known()).map((f) => f.vulnId).filter((id) => CVE_ID.test(id)))].sort();
    for (const id of ids) {
      if (budget < 1) break;
      const have = (await api.store.get<CachedCve>('cves', id))?.data;
      if (have && now.getTime() - Date.parse(have.fetchedAt) < CVE_MAX_AGE) continue;
      const text = await fetchFrom(d, 'nvd', cvePath(id));
      budget--;
      r.requests++;
      const info = text ? parseCve(text) : null;
      const cached: CachedCve = info
        ? { ...info, fetchedAt: iso(api.now()) }
        : { id, severity: null, score: null, cvssVersion: null, published: null, summary: '', rejected: false, fetchedAt: iso(api.now()), unknown: true };
      await api.store.put('cves', cached, { key: id });
      r.cves++;
    }
    await weeks(WEEKS);
    await saveSource(api, 'nvd', { lastOkAt: iso(api.now()), lastError: null });
  } catch (err) {
    r.errors.push((err as Error).message);
    await saveSource(api, 'nvd', { lastErrorAt: iso(api.now()), lastError: (err as Error).message });
    if (!(err instanceof SourceDown)) api.log.warn('vulnerability watch: fetching failed', { error: (err as Error).message });
  }
  await rateKnown(api);
  api.log.info('vulnerability watch: fetched', { kev: r.kev, weeks: r.weeks, cves: r.cves, requests: r.requests, errors: r.errors.length });
  return r;
}

/**
 * Gives the NVD's rating of each CVE found here (from the cache) to the core, so a module that
 * writes about these CVEs (the reports) says what this module's page says (D-191).
 */
export async function rateKnown(api: ModuleApi): Promise<number> {
  const ids = [...new Set((await api.findings.known()).map((f) => f.vulnId).filter((id) => CVE_ID.test(id)))];
  const ratings: VulnRatingInput[] = [];
  for (const id of ids) {
    const c = (await api.store.get<CachedCve>('cves', id))?.data;
    if (c && !c.unknown && c.severity) ratings.push({ vulnId: id, severity: c.severity, score: c.score, source: 'NVD', summary: c.summary });
  }
  for (let i = 0; i < ratings.length; i += 500) await api.findings.rate(ratings.slice(i, i + 500));
  return ratings.length;
}

async function fetchWeek(d: Deps, w: Week) {
  const total = parseCount(await required(d, countPath(w)));
  const counts = {} as Record<Severity, number>;
  for (const s of SEVERITIES) counts[s] = parseCount(await required(d, countPath(w, s)));
  await d.api.store.put<WeekCounts>('weeks', { start: w.start, end: w.end, total, counts, fetchedAt: iso(d.api.now()) }, { key: w.start });
}
async function required(d: Deps, path: string): Promise<string> {
  const t = await fetchFrom(d, 'nvd', path);
  if (t === null) throw new SourceDown('The NVD answered 404 to a count query');
  return t;
}

// ---------------------------------------------------------------------------
// The views
// ---------------------------------------------------------------------------

export interface WorldWeek { start: string; end: string; total: number | null; counts: Record<Severity, number> | null; unscored: number | null; kev: number; fetchedAt: string | null }

/** New CVEs per week by severity, and CVEs added to the KEV catalogue per week, from the cache. */
export async function world(api: ModuleApi) {
  const kev = (await api.store.get<KevCatalog>('kev', 'catalog'))?.data ?? null;
  const weeks: WorldWeek[] = [];
  for (const w of lastWeeks(api.now(), WEEKS)) {
    const c = (await api.store.get<WeekCounts>('weeks', w.start))?.data ?? null;
    const added = kev ? Object.values(kev.entries).filter((e) => e.dateAdded >= w.start && e.dateAdded <= w.end).length : 0;
    weeks.push({
      start: w.start, end: w.end, total: c?.total ?? null, counts: c?.counts ?? null,
      unscored: c ? Math.max(0, c.total - SEVERITIES.reduce((s, k) => s + c.counts[k], 0)) : null,
      kev: added, fetchedAt: c?.fetchedAt ?? null,
    });
  }
  // How many of the fetched weeks' CVEs the NVD's severity filter finds at all: the page states it
  // from the data, because the NVD rates only a small part, in old weeks as in new ones (found on
  // the lab with all twelve weeks, D-192).
  const counted = weeks.filter((w) => w.counts && w.total !== null);
  const rated = counted.length
    ? { rated: counted.reduce((s, w) => s + SEVERITIES.reduce((a, k) => a + w.counts![k], 0), 0), total: counted.reduce((s, w) => s + (w.total ?? 0), 0), weeks: counted.length }
    : null;
  return { weeks, rated, kev: kev ? { version: kev.version, fetchedAt: kev.fetchedAt, total: Object.keys(kev.entries).length } : null };
}

export interface HereMachine { targetName: string; subject: string; pkg: string; installedVersion: string | null; fixedVersion: string | null; fix: string; firstSeenAt: string }
export interface HereRow {
  cve: string;
  severity: Severity | 'UNKNOWN';
  /** Where the severity comes from: the NVD (cached), or the scanner's own rating until then. */
  severitySource: 'nvd' | 'scanner';
  score: number | null;
  published: string | null;
  summary: string;
  exploited: KevEntry | null;
  machines: HereMachine[];
  openSince: string;
  openDays: number;
  acknowledged: boolean;
}
export interface HereOther { targetName: string; subject: string; items: Array<{ id: string; pkg: string; fix: string }>; openSince: string }

/** What fixes it on one machine, in a few words. */
export function fixText(f: KnownFinding): string {
  if (f.subject) {
    if (f.pendingUpdate) return `a newer image is waiting${f.pendingUpdate.held ? ' (held back after a rollback)' : ''}; whether it fixes this shows after it is scanned`;
    return f.fixAvailable && f.fixedVersion ? `fixed in ${f.pkg} ${f.fixedVersion}, not yet in a newer image of this tag` : 'no fix published yet';
  }
  if (f.pendingUpdate) return `the pending update ${f.pendingUpdate.name}${f.pendingUpdate.version ? ` ${f.pendingUpdate.version}` : ''} fixes it${f.pendingUpdate.held ? ' (held back after a rollback)' : ''}`;
  return f.fixAvailable ? `fixed in ${f.fixedVersion ?? 'a newer version'}` : 'no fix published yet';
}

export async function here(api: ModuleApi) {
  const now = api.now().getTime();
  const known = await api.findings.known();
  const kev = (await api.store.get<KevCatalog>('kev', 'catalog'))?.data ?? null;
  const byCve = new Map<string, KnownFinding[]>();
  const others = new Map<string, HereOther>();
  for (const f of known) {
    if (CVE_ID.test(f.vulnId)) byCve.set(f.vulnId, [...(byCve.get(f.vulnId) ?? []), f]);
    else {
      const key = `${f.targetName}\u0000${f.subject}`;
      const o = others.get(key) ?? { targetName: f.targetName, subject: f.subject, items: [], openSince: f.firstSeenAt.toISOString() };
      o.items.push({ id: f.vulnId, pkg: f.pkg, fix: fixText(f) });
      if (f.firstSeenAt.toISOString() < o.openSince) o.openSince = f.firstSeenAt.toISOString();
      others.set(key, o);
    }
  }
  const rows: HereRow[] = [];
  let rejected = 0;
  let enriched = 0;
  for (const [cve, list] of byCve) {
    const info = (await api.store.get<CachedCve>('cves', cve))?.data ?? null;
    if (info?.rejected) { rejected++; continue; }
    if (info && !info.unknown) enriched++;
    const scanner = list.map((f) => f.severity).sort((a, b) => SEVERITY_RANK[b] - SEVERITY_RANK[a])[0];
    const openSince = list.map((f) => f.firstSeenAt.toISOString()).sort()[0];
    rows.push({
      cve,
      severity: info?.severity ?? scanner,
      severitySource: info?.severity ? 'nvd' : 'scanner',
      score: info?.score ?? null,
      published: info?.published ?? null,
      summary: info?.summary || list.find((f) => f.title)?.title || '',
      exploited: kev?.entries[cve] ?? null,
      machines: list.map((f) => ({ targetName: f.targetName, subject: f.subject, pkg: f.pkg, installedVersion: f.installedVersion, fixedVersion: f.fixedVersion, fix: fixText(f), firstSeenAt: f.firstSeenAt.toISOString() })),
      openSince,
      openDays: Math.floor((now - Date.parse(openSince)) / DAY),
      acknowledged: list.every((f) => f.acknowledged),
    });
  }
  // What matters most first: known to be exploited, then severity, then how long it has been open, then how many machines.
  rows.sort((a, b) => Number(!!b.exploited) - Number(!!a.exploited) || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
    || a.openSince.localeCompare(b.openSince) || b.machines.length - a.machines.length || a.cve.localeCompare(b.cve));
  return {
    rows,
    others: [...others.values()].sort((a, b) => a.targetName.localeCompare(b.targetName)),
    counts: { cves: rows.length, exploited: rows.filter((r) => r.exploited).length, enriched, rejected, machines: new Set(known.map((f) => `${f.targetName}/${f.subject}`)).size },
  };
}

export async function sources(api: ModuleApi, needs: Array<{ name: string; url: string; purpose: string; key?: string }>) {
  return Promise.all(needs.map(async (n) => {
    const ep = await api.http.endpoint(n.name);
    return { ...n, confirmed: ep ? { url: ep.url, hasKey: ep.hasSecret } : null, state: await sourceState(api, n.name as SourceName) };
  }));
}

export async function overviewCard(api: ModuleApi): Promise<OverviewCard | null> {
  const h = await here(api);
  const src = await Promise.all((['nvd', 'kev'] as SourceName[]).map(async (n) => ({ n, ok: !!(await api.http.endpoint(n)) })));
  if (!src.some((s) => s.ok)) {
    return { title: 'Vulnerability watch', tone: 'info', headline: 'No source confirmed yet', detail: 'Nothing is fetched until you confirm its addresses on the module page.', link: { label: 'Confirm the sources', page: '' } };
  }
  const top = h.rows[0];
  const exploited = h.counts.exploited;
  const serious = h.rows.filter((r) => r.severity === 'CRITICAL' || r.severity === 'HIGH').length;
  if (!h.rows.length) {
    return { title: 'Vulnerability watch', tone: 'ok', headline: 'No known CVE on your machines', detail: 'Covers image scans and security updates that carry CVE numbers.', link: { label: 'Open', page: '' } };
  }
  return {
    title: 'Vulnerability watch',
    tone: exploited ? 'critical' : serious ? 'warning' : 'info',
    headline: `${h.rows.length} CVE${h.rows.length === 1 ? '' : 's'} on your machines${exploited ? `, ${exploited} known to be exploited` : ''}`,
    detail: `${top.cve} (${top.severity.toLowerCase()}${top.exploited ? ', exploited' : ''}) on ${top.machines.map((m) => (m.subject ? `${m.subject} on ${m.targetName}` : m.targetName)).slice(0, 2).join(', ')}: ${top.machines[0].fix}`,
    action: exploited ? 'Patch or update what is known to be exploited first.' : undefined,
    link: { label: 'Open', page: '' },
  };
}
