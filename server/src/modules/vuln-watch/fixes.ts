// Item 47 (D-209): which CVEs each pending update fixes, from official sources that need no account
// and no key, each fetched only from its address once the owner has confirmed it, slowly and from a
// cache: Debian's security tracker (one JSON document, read as it arrives, keeping only the source
// packages pending here), Ubuntu's security notices (newest first, only what is new since the last
// run), and Microsoft's Security Update Guide (the monthly documents, by KB number). CISA's catalogue,
// which this module already keeps, marks the known exploited ones. What a source does not say is not
// said: an update with no CVE from any source is simply one without a known CVE, never "safe".
import type { ModuleApi, ModuleMachineUpdates, ModuleUpdateFix } from '../api';
import { compareDebian } from './dpkg-version';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CVE = /^CVE-\d{4}-\d{4,}$/;

/**
 * A key's own value, never an inherited one. Package names and codenames come from the machines and
 * the sources: "constructor" or "toString" must not find Object's methods, and "__proto__" must not
 * reach a prototype (found by the review in item 51: one such name stopped every machine's fixes).
 */
const own = <T>(o: Record<string, T> | null | undefined, k: string | null | undefined): T | undefined =>
  (o && k != null && Object.hasOwn(o, k) ? o[k] : undefined);
/** A map for names from outside: no prototype, so no key is special. */
const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

export const DEBIAN_PATH = '/tracker/data/json';
export const MSRC_UPDATES_PATH = '/cvrf/v3.0/updates';
export const msrcDocPath = (id: string) => `/cvrf/v3.0/cvrf/${encodeURIComponent(id)}`;
export const ubuntuPath = (release: string, offset: number) => `/security/notices.json?release=${encodeURIComponent(release)}&limit=20&offset=${offset}&order=newest`;

export const FIX_SOURCES = {
  debian: 'Debian security tracker',
  ubuntu: 'Ubuntu security notices',
  msrc: 'Microsoft Security Update Guide',
  windows: 'Windows Update on the machine',
} as const;

/** Fixed versions per source package and release: [cve, fixed version]. */
export interface DebianCache { fetchedAt: string; lastModified: string | null; releases: Record<string, Record<string, Array<[string, string]>>> }
export interface UbuntuNotice { id: string; published: string; packages: Record<string, string>; cves: string[] }
export interface UbuntuCache { fetchedAt: string; notices: UbuntuNotice[] }
export interface MsrcDoc { id: string; currentReleaseDate: string; fetchedAt: string; kbs: Record<string, string[]> }

export interface FixesDeps {
  api: ModuleApi;
  /** One request to a confirmed source, spaced for its limits (the module's own fetch helper). */
  spaced: (name: 'debian' | 'ubuntu' | 'msrc') => Promise<void>;
  kev: () => Promise<Set<string> | null>;
}

export interface FixesResult { machines: number; annotated: number; withCves: number; knownExploited: number; fetched: string[]; errors: string[] }

/** One round: refresh what is due from each confirmed source, then tell the core what each update fixes. */
export async function refreshFixes(d: FixesDeps): Promise<FixesResult> {
  const { api } = d;
  const r: FixesResult = { machines: 0, annotated: 0, withCves: 0, knownExploited: 0, fetched: [], errors: [] };
  const machines = await api.updates.pending();
  const withUpdates = machines.filter((m) => m.updates.length);
  r.machines = withUpdates.length;
  if (!withUpdates.length) return r;

  const debianMachines = withUpdates.filter((m) => m.os?.id === 'debian' && m.os.codename);
  const ubuntuMachines = withUpdates.filter((m) => m.os?.id === 'ubuntu' && m.os.codename);
  const windowsMachines = withUpdates.filter((m) => m.kind === 'windows');

  // The module page shows each source's state from its record in `sources` (the NVD's and CISA's too).
  const mark = async (name: string, patch: Record<string, unknown>) => {
    const have = (await api.store.get<Record<string, unknown>>('sources', name))?.data ?? { lastOkAt: null, lastErrorAt: null, lastError: null, nextAllowedAt: 0 };
    await api.store.put('sources', { ...have, ...patch }, { key: name });
  };
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      r.errors.push(`${name}: ${(err as Error).message}`);
      await mark(name, { lastErrorAt: api.now().toISOString(), lastError: (err as Error).message });
      return;
    }
    await mark(name, { lastOkAt: api.now().toISOString(), lastError: null });
  };
  if (debianMachines.length && await api.http.endpoint('debian')) await step('debian', () => refreshDebian(d, debianMachines, r));
  if (ubuntuMachines.length && await api.http.endpoint('ubuntu')) await step('ubuntu', () => refreshUbuntu(d, ubuntuMachines, r));
  if (windowsMachines.length && await api.http.endpoint('msrc')) await step('msrc', () => refreshMsrc(d, windowsMachines, r));

  const kev = (await d.kev()) ?? new Set<string>();
  const fixes: ModuleUpdateFix[] = [];
  const debian = (await api.store.get<DebianCache>('fixes', 'debian'))?.data ?? null;
  const ubuntu = dict<UbuntuCache>();
  for (const m of ubuntuMachines) {
    const c = (await api.store.get<UbuntuCache>('fixes', `ubuntu-${m.os!.codename}`))?.data;
    if (c) ubuntu[m.os!.codename!] = c;
  }
  const msrc = (await api.store.find<MsrcDoc>('msrc')).map((x) => x.data);
  for (const m of withUpdates) {
    for (const u of m.updates) {
      // One update the data cannot answer for is left out, never the whole round.
      let found: ReturnType<typeof fixesFor> = null;
      try {
        found = fixesFor(m, u, { debian, ubuntu, msrc });
      } catch (err) {
        r.errors.push(`${m.targetName}: ${u.name}: ${(err as Error).message}`);
      }
      if (!found) continue;
      const k = found.cves.filter((c) => kev.has(c));
      fixes.push({ pendingUpdateId: u.id, cves: found.cves, kev: k, source: found.source, fetchedAt: found.fetchedAt });
      if (found.cves.length) r.withCves++;
      if (k.length) r.knownExploited++;
    }
  }
  r.annotated = await api.updates.annotate(fixes);
  return r;
}

type Update = ModuleMachineUpdates['updates'][number];

/**
 * What one update fixes, by the source for its machine, or null when no source covers it (nothing is
 * then said). An update is said to fix a CVE when the version it installs reaches the fixed version
 * and the version installed now does not.
 */
export function fixesFor(m: ModuleMachineUpdates, u: Update, data: { debian: DebianCache | null; ubuntu: Record<string, UbuntuCache>; msrc: MsrcDoc[] }): { cves: string[]; source: string; fetchedAt: string } | null {
  const between = (fixed: string, from: string | null, to: string | null) => !!from && !!to && compareDebian(fixed, from) > 0 && compareDebian(fixed, to) <= 0;
  if (m.os?.id === 'debian' && m.os.codename && data.debian) {
    const entries = own(own(data.debian.releases, m.os.codename), u.source?.name);
    if (!u.source || !Array.isArray(entries)) return null;
    const cves = entries.filter(([, fixed]) => between(fixed, u.source!.currentVersion, u.source!.version)).map(([c]) => c);
    return { cves: [...new Set(cves)].sort(), source: FIX_SOURCES.debian, fetchedAt: data.debian.fetchedAt };
  }
  const c = m.os?.id === 'ubuntu' ? own(data.ubuntu, m.os.codename) : undefined;
  if (c) {
    const cves = c.notices.filter((n) => {
      const fixed = own(n.packages, u.name);
      return typeof fixed === 'string' && between(fixed, u.currentVersion, u.newVersion);
    }).flatMap((n) => n.cves);
    return { cves: [...new Set(cves)].sort(), source: FIX_SOURCES.ubuntu, fetchedAt: c.fetchedAt };
  }
  if (m.kind === 'windows') {
    const kb = /^KB(\d{6,8})$/.exec(u.name)?.[1];
    const fromMsrc = kb ? data.msrc.filter((doc) => Array.isArray(own(doc.kbs, kb))) : [];
    const listed = u.cves.filter((x) => CVE.test(x));
    if (!fromMsrc.length && !listed.length) return data.msrc.length && kb ? { cves: [], source: FIX_SOURCES.msrc, fetchedAt: newestFetch(data.msrc) } : null;
    const cves = [...new Set([...fromMsrc.flatMap((doc) => own(doc.kbs, kb) ?? []), ...listed])].sort();
    return { cves, source: fromMsrc.length ? FIX_SOURCES.msrc : FIX_SOURCES.windows, fetchedAt: fromMsrc.length ? newestFetch(fromMsrc) : (m.collectedAt ?? new Date(0).toISOString()) };
  }
  return null;
}
const newestFetch = (docs: MsrcDoc[]) => docs.map((x) => x.fetchedAt).sort().at(-1)!;

// ---------------------------------------------------------------------------
// Debian: one document of about 90 MB; only the source packages pending here are kept.
// ---------------------------------------------------------------------------
async function refreshDebian(d: FixesDeps, machines: ModuleMachineUpdates[], r: FixesResult) {
  const { api } = d;
  const wanted = new Set(machines.flatMap((m) => m.updates.map((u) => u.source?.name).filter((x): x is string => !!x)));
  const releases = new Set(machines.map((m) => m.os!.codename!));
  const cached = (await api.store.get<DebianCache>('fixes', 'debian'))?.data ?? null;
  const covered = cached && [...releases].every((rel) => own(cached.releases, rel)) && [...wanted].every((p) => [...releases].some((rel) => own(own(cached.releases, rel), p) !== undefined));
  if (cached && covered && api.now().getTime() - Date.parse(cached.fetchedAt) < 20 * HOUR) return;
  await d.spaced('debian');
  const res = await api.http.jsonValues('debian', {
    path: DEBIAN_PATH,
    headers: { accept: 'application/json', ...(cached?.lastModified && covered ? { 'if-modified-since': cached.lastModified } : {}) },
    select: (p) => p.length === 1 && wanted.has(String(p[0])),
    maxDepth: 1,
    maxBytes: 256 * 1024 * 1024,
    timeoutMs: 10 * 60_000,
  });
  if (res.status === 304 && cached) {
    await api.store.put<DebianCache>('fixes', { ...cached, fetchedAt: api.now().toISOString() }, { key: 'debian' });
    r.fetched.push('debian: not modified');
    return;
  }
  if (res.status !== 200) throw new Error(`the tracker answered ${res.status}`);
  const out: DebianCache = { fetchedAt: api.now().toISOString(), lastModified: res.headers['last-modified'] ?? null, releases: dict() };
  for (const rel of releases) out.releases[rel] = dict();
  for (const { path, value } of res.values) {
    const pkg = String(path[0]);
    for (const rel of releases) out.releases[rel][pkg] = debianFixed(value, rel);
  }
  // A wanted source the tracker does not list has no CVE there: record it as such.
  for (const rel of releases) for (const p of wanted) out.releases[rel][p] ??= [];
  await api.store.put<DebianCache>('fixes', out, { key: 'debian' });
  r.fetched.push(`debian: ${res.values.length} source packages from ${Math.round(res.bytes / 1024 / 1024)} MB`);
}

/** The tracker's entries for one source package: the CVEs resolved in a release, with the version that fixed them. */
export function debianFixed(entries: unknown, release: string): Array<[string, string]> {
  if (!entries || typeof entries !== 'object') return [];
  const out: Array<[string, string]> = [];
  for (const [id, e] of Object.entries(entries as Record<string, unknown>)) {
    if (!CVE.test(id) || !e || typeof e !== 'object') continue;
    const rel = own((e as { releases?: Record<string, { status?: unknown; fixed_version?: unknown }> }).releases, release);
    const fixed = typeof rel?.fixed_version === 'string' ? rel.fixed_version : '';
    // "0" means the release was never affected: nothing to fix by an update.
    if (rel?.status === 'resolved' && fixed && fixed !== '0' && fixed.length < 120) out.push([id, fixed]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Ubuntu: notices per release, newest first, until one already known (or a year back).
// ---------------------------------------------------------------------------
async function refreshUbuntu(d: FixesDeps, machines: ModuleMachineUpdates[], r: FixesResult) {
  const { api } = d;
  for (const rel of new Set(machines.map((m) => m.os!.codename!))) {
    const key = `ubuntu-${rel}`;
    const cached = (await api.store.get<UbuntuCache>('fixes', key))?.data ?? null;
    if (cached && api.now().getTime() - Date.parse(cached.fetchedAt) < 20 * HOUR) continue;
    const known = new Set(cached?.notices.map((n) => n.id) ?? []);
    const fresh: UbuntuNotice[] = [];
    const yearAgo = api.now().getTime() - 365 * DAY;
    let done = false;
    for (let page = 0; page < 60 && !done; page++) {
      await d.spaced('ubuntu');
      const res = await api.http.request('ubuntu', { path: ubuntuPath(rel, page * 20), headers: { accept: 'application/json' }, timeoutMs: 60_000 });
      if (res.status !== 200) throw new Error(`the notices answered ${res.status}`);
      const list = parseUbuntuNotices(res.text, rel);
      if (!list.length) break;
      for (const n of list) {
        if (known.has(n.id) || Date.parse(n.published) < yearAgo) {
          done = true;
          break;
        }
        fresh.push(n);
      }
    }
    const notices = [...fresh, ...(cached?.notices ?? [])].filter((n) => Date.parse(n.published) >= yearAgo);
    await api.store.put<UbuntuCache>('fixes', { fetchedAt: api.now().toISOString(), notices }, { key });
    r.fetched.push(`ubuntu ${rel}: ${fresh.length} new notices`);
  }
}

/** Ubuntu's notices.json: per notice, the binary packages of one release with their fixed versions, and its CVEs. */
export function parseUbuntuNotices(text: string, release: string): UbuntuNotice[] {
  const j = JSON.parse(text) as { notices?: unknown };
  if (!Array.isArray(j.notices)) throw new Error('not a list of notices');
  const out: UbuntuNotice[] = [];
  for (const n of j.notices as Array<Record<string, unknown>>) {
    const id = typeof n.id === 'string' ? n.id : '';
    const published = typeof n.published === 'string' ? n.published : '';
    if (!/^USN-\d+-\d+$/.test(id) || Number.isNaN(Date.parse(published))) continue;
    const pkgs = (n.release_packages as Record<string, unknown> | undefined)?.[release];
    const packages = dict<string>();
    if (Array.isArray(pkgs)) {
      for (const p of pkgs as Array<Record<string, unknown>>) {
        if (p.is_source === true || typeof p.name !== 'string' || typeof p.version !== 'string') continue;
        packages[p.name] = p.version;
      }
    }
    const cves = (Array.isArray(n.cves_ids) ? n.cves_ids : []).filter((c): c is string => typeof c === 'string' && CVE.test(c));
    if (Object.keys(packages).length && cves.length) out.push({ id, published: published.endsWith('Z') ? published : `${published}Z`, packages, cves });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Microsoft: the monthly documents (about 20 MB each); the newest four, again when one changes.
// ---------------------------------------------------------------------------
async function refreshMsrc(d: FixesDeps, machines: ModuleMachineUpdates[], r: FixesResult) {
  const { api } = d;
  if (!machines.some((m) => m.updates.some((u) => /^KB\d{6,8}$/.test(u.name)))) return;
  const last = (await api.store.get<{ checkedAt: string }>('fixes', 'msrc-checked'))?.data;
  if (last && api.now().getTime() - Date.parse(last.checkedAt) < 20 * HOUR) return;
  await d.spaced('msrc');
  const list = await api.http.request('msrc', { path: MSRC_UPDATES_PATH, headers: { accept: 'application/json' }, timeoutMs: 60_000 });
  if (list.status !== 200) throw new Error(`the update guide answered ${list.status}`);
  const docs = parseMsrcUpdates(list.text).slice(0, 4);
  for (const doc of docs) {
    const have = (await api.store.get<MsrcDoc>('msrc', doc.id))?.data;
    if (have && have.currentReleaseDate === doc.currentReleaseDate) continue;
    await d.spaced('msrc');
    const res = await api.http.jsonValues('msrc', {
      path: msrcDocPath(doc.id), headers: { accept: 'application/json' },
      select: (p) => p.length === 2 && p[0] === 'Vulnerability', maxDepth: 2, maxBytes: 128 * 1024 * 1024, timeoutMs: 5 * 60_000,
    });
    if (res.status !== 200) throw new Error(`the update guide answered ${res.status} for ${doc.id}`);
    const kbs = dict<string[]>();
    for (const { value } of res.values) {
      const v = value as { CVE?: unknown; Remediations?: Array<{ Description?: { Value?: unknown } }> };
      if (typeof v.CVE !== 'string' || !CVE.test(v.CVE)) continue;
      for (const rem of v.Remediations ?? []) {
        const kb = String(rem.Description?.Value ?? '').trim();
        if (!/^\d{6,8}$/.test(kb)) continue;
        (kbs[kb] ??= []).push(v.CVE);
      }
    }
    for (const k of Object.keys(kbs)) kbs[k] = [...new Set(kbs[k])].sort();
    await api.store.put<MsrcDoc>('msrc', { id: doc.id, currentReleaseDate: doc.currentReleaseDate, fetchedAt: api.now().toISOString(), kbs }, { key: doc.id });
    r.fetched.push(`msrc ${doc.id}: ${Object.keys(kbs).length} KBs from ${Math.round(res.bytes / 1024 / 1024)} MB`);
  }
  // Documents older than the newest four are no longer read.
  const keep = new Set(docs.map((x) => x.id));
  for (const old of await api.store.find<MsrcDoc>('msrc')) if (!keep.has(old.data.id)) await api.store.remove('msrc', { key: old.data.id });
  await api.store.put('fixes', { checkedAt: api.now().toISOString() }, { key: 'msrc-checked' });
}

/** The update guide's list of monthly documents, newest first. */
export function parseMsrcUpdates(text: string): Array<{ id: string; currentReleaseDate: string; initialReleaseDate: string }> {
  const j = JSON.parse(text) as { value?: unknown };
  if (!Array.isArray(j.value)) throw new Error('not a list of documents');
  return (j.value as Array<Record<string, unknown>>)
    .filter((x) => typeof x.ID === 'string' && /^\d{4}-[A-Z][a-z]{2}$/.test(x.ID) && typeof x.InitialReleaseDate === 'string')
    .map((x) => ({ id: x.ID as string, currentReleaseDate: String(x.CurrentReleaseDate ?? x.InitialReleaseDate), initialReleaseDate: x.InitialReleaseDate as string }))
    .sort((a, b) => b.initialReleaseDate.localeCompare(a.initialReleaseDate));
}
