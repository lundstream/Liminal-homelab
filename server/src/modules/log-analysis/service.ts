// What the log analysis module does (item 13): collect and reduce once a day per
// selected target, queue the analysis, run it when the backend answers (within a
// set number of days and an optional time window), report findings beside the
// vulnerability findings, and summarise new and increased ones for the weekly mail.
import { ModuleRequestError, type ModuleApi, type OverviewCard, type WeeklySection } from '../api';
import { reduce } from './reduce';
import { Redactor, restore } from './privacy';
import { buildUserMessage, InvalidAnswer, parseAnswer, RETRY_PROMPT, SYSTEM_PROMPT } from './prompt';
import { BackendUnavailable, chat } from './backends';
import { DEFAULT_SETTINGS, type AiFinding, type Analysis, type Digest, type Pattern, type Settings, type Trend } from './types';

const DAY = 86400_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** The local day (server time) as YYYY-MM-DD. */
export const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localHHMM = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function inWindow(window: Settings['window'], now: Date): boolean {
  if (!window) return true;
  const t = localHHMM(now);
  return window.start <= window.end ? t >= window.start && t < window.end : t >= window.start || t < window.end;
}

export async function loadSettings(api: ModuleApi): Promise<Settings> {
  const s = await api.settings.get<Partial<Settings>>('config', {});
  // A stored "backend" from before item 33 is ignored: the model is the app's (Settings, Language model).
  const { backend: _old, ...rest } = s as Partial<Settings> & { backend?: unknown };
  return { ...DEFAULT_SETTINGS, ...rest, targets: s.targets ?? {} };
}

const key = (targetId: string, day: string) => `${targetId}:${day}`;

/** Collects the last 24 hours of one target, reduces it, stores the digest and queues the analysis. */
export async function collectTarget(api: ModuleApi, targetId: string, now = api.now()): Promise<{ digest: Digest; analysis: Analysis }> {
  const s = await loadSettings(api);
  const target = (await api.targets.list()).find((t) => t.id === targetId);
  if (!target) throw new ModuleRequestError(404, 'No such target');
  const since = new Date(now.getTime() - DAY);
  const day = localDay(now);
  const logs = await api.targets.collectLogs(targetId, {
    since, until: now, maxLines: s.maxLines, maxBytes: s.maxBytes, timeoutMs: 120_000, windowsChannels: s.windowsChannels,
  });
  const previous = (await api.store.find<Digest>('digests', { where: { targetId }, order: 'desc', limit: 8 }))
    .map((r) => r.data).filter((d) => d.day !== day).slice(0, 7);
  const history = previous.map((d) => new Map(d.patterns.map((p) => [p.id, p.count])));
  const patterns = reduce(logs.lines, history, previous[0]?.patterns);
  const digest: Digest = {
    targetId, targetName: target.name, targetKind: target.kind, day, collectedAt: now.toISOString(),
    since: since.toISOString(), until: now.toISOString(), lines: logs.lines.length, truncated: logs.truncated, facts: logs.facts, patterns,
  };
  await api.store.put('digests', digest, { key: key(targetId, day) });
  // Raw lines are discarded after reduction unless the owner keeps them.
  if (s.retainRawDays > 0) await api.store.put('raw', { targetId, day, lines: logs.lines }, { key: key(targetId, day) });
  const active = patterns.some((p) => p.count > 0);
  const analysis: Analysis = {
    targetId, day, state: active ? 'queued' : 'skipped', queuedAt: now.toISOString(), finishedAt: active ? null : now.toISOString(),
    attempts: 0, lastAttemptAt: null, error: active ? null : 'Nothing at warning level or above in the last 24 hours', backend: null,
    redactions: {}, findings: [], dropped: 0, omittedPatterns: 0,
  };
  await api.store.put('analyses', analysis, { key: key(targetId, day) });
  await api.store.remove('runs', { key: key(targetId, day) });
  return { digest, analysis };
}

const TREND_RANK: Record<Trend, number> = { new: 3, increased: 2, unchanged: 1, stopped: 0 };
const SEVERITY = { high: 'HIGH', medium: 'MEDIUM', low: 'LOW' } as const;

/** Runs one queued analysis. Throws BackendUnavailable to leave it queued. */
export async function analyze(api: ModuleApi, s: Settings, a: Analysis, now = api.now()): Promise<Analysis> {
  const digest = (await api.store.get<Digest>('digests', key(a.targetId, a.day)))?.data;
  if (!digest) throw new Error('The digest of that day is gone');
  // The app's one language model (Settings, Language model; item 33).
  const llm = await api.llm.config();
  if (!llm) throw new BackendUnavailable('No language model is set up yet (Settings, Language model)');
  const facts = await api.targets.facts(a.targetId);
  const names = (await api.targets.list()).map((t) => t.name);
  const redactor = s.redact && !llm.local ? new Redactor(names) : null;
  // Ollama gets as much as its context holds (about 3 characters per token, room for the answer).
  const maxChars = llm.kind === 'ollama' ? Math.max(6000, (llm.contextSize - 3000) * 3) : 400_000;
  const req = buildUserMessage(digest, facts, maxChars, redactor);
  const known = new Set(req.included);

  a.attempts++;
  a.lastAttemptAt = now.toISOString();
  const first = await chat(api, SYSTEM_PROMPT, [{ role: 'user', content: req.user }]);
  let parsed;
  try {
    parsed = parseAnswer(first, known);
  } catch (err) {
    if (!(err instanceof InvalidAnswer)) throw err;
    // Once more, saying what was wrong; a second invalid answer fails the analysis.
    const second = await chat(api, SYSTEM_PROMPT, [
      { role: 'user', content: req.user },
      { role: 'assistant', content: first.slice(0, 8000) || '(empty)' },
      { role: 'user', content: RETRY_PROMPT },
    ]);
    parsed = parseAnswer(second, known);
  }
  const byId = new Map(digest.patterns.map((p) => [p.id, p]));
  const findings: AiFinding[] = parsed.findings.map((f) => ({
    ...f,
    trend: f.patterns.map((id) => byId.get(id)?.trend ?? 'unchanged').sort((x, y) => TREND_RANK[y] - TREND_RANK[x])[0],
  }));
  Object.assign(a, {
    state: 'done', finishedAt: now.toISOString(), error: null, findings, dropped: parsed.dropped, omittedPatterns: req.omitted,
    redactions: redactor?.map() ?? {}, backend: { kind: llm.kind, model: llm.model, url: llm.url },
  } satisfies Partial<Analysis>);
  await reportFindings(api, s, digest, a, byId);
  return a;
}

/**
 * Findings land on the Findings page. One finding per main pattern; an acknowledged
 * one stays quiet unless one of its patterns grew (a material change), and findings
 * whose patterns did not come back today are resolved.
 */
async function reportFindings(api: ModuleApi, s: Settings, digest: Digest, a: Analysis, byId: Map<string, Pattern>) {
  const existing = new Map((await api.findings.list({ targetId: a.targetId })).map((f) => [f.key, f]));
  const keys: string[] = [];
  for (const f of a.findings) {
    const fkey = `log:${f.patterns[0]}`;
    if (keys.includes(fkey)) continue;
    keys.push(fkey);
    const cited = f.patterns.map((id) => byId.get(id)).filter((p): p is Pattern => !!p);
    const grew = cited.some((p) => p.trend === 'increased');
    const prev = existing.get(fkey);
    const text = (t: string) => restore(t, a.redactions);
    const reported = await api.findings.report({
      targetId: a.targetId, key: fkey, title: text(f.title), severity: SEVERITY[f.severity],
      details: {
        explanation: text(f.explanation), action: text(f.action), confidence: f.confidence, day: a.day, model: a.backend?.model ?? null,
        patterns: cited.map((p) => ({ id: p.id, source: p.source, pattern: p.pattern, count: p.count, trend: p.trend, interval: p.interval })),
      },
    }, { reopen: !!prev?.acknowledged && grew });
    if (s.mailHighSeverity && f.severity === 'high' && !reported.acknowledged && (!prev || !!prev.resolvedAt || grew)) {
      await api.emit({
        type: 'high_finding', severity: 'critical', targetId: a.targetId, mailNow: true, dedupeKey: `log-analysis:${a.targetId}:${fkey}:${a.day}`,
        title: `${digest.targetName}: ${text(f.title)}`,
        body: `${text(f.explanation)}\n\nSuggested action: ${text(f.action)}\n\nRated high (confidence ${f.confidence}) by ${a.backend?.model ?? 'the model'} from the logs of ${a.day}.`,
      });
    }
  }
  await api.findings.resolveOthers(a.targetId, keys);
}

/** Works through the queue, oldest first. Stops at the first sign the backend is away. */
export async function analyzeQueued(api: ModuleApi, now = api.now()): Promise<{ done: number; failed: number; waiting: number; expired: number }> {
  const s = await loadSettings(api);
  const out = { done: 0, failed: 0, waiting: 0, expired: 0 };
  if (!inWindow(s.window, now)) return out;
  const queued = await api.store.find<Analysis>('analyses', { where: { state: 'queued' }, order: 'asc', limit: 20 });
  for (const rec of queued) {
    const a = rec.data;
    if (now.getTime() - Date.parse(a.queuedAt) > s.queueDays * DAY) {
      Object.assign(a, { state: 'expired', finishedAt: now.toISOString(), error: `The model backend did not answer within ${s.queueDays} day(s)` });
      await api.store.put('analyses', a, { key: key(a.targetId, a.day), ts: rec.ts });
      out.expired++;
      continue;
    }
    try {
      await analyze(api, s, a, now);
      out.done++;
    } catch (err) {
      if (err instanceof BackendUnavailable) {
        a.error = `Waiting for the model backend: ${err.message}`;
        await api.store.put('analyses', a, { key: key(a.targetId, a.day), ts: rec.ts });
        out.waiting = queued.length - out.done - out.failed - out.expired;
        api.log.info('model backend not reachable; analyses stay queued', { error: err.message });
        break;
      }
      Object.assign(a, { state: 'failed', finishedAt: now.toISOString(), error: (err as Error).message });
      out.failed++;
    }
    await api.store.put('analyses', a, { key: key(a.targetId, a.day), ts: rec.ts });
  }
  return out;
}

/** The daily collection: at or after the set time, every enabled target not yet collected today. */
export async function collectDue(api: ModuleApi, now = api.now()): Promise<number> {
  const s = await loadSettings(api);
  if (localHHMM(now) < s.collectAt) return 0;
  const day = localDay(now);
  const existing = new Set((await api.targets.list()).map((t) => t.id));
  let collected = 0;
  for (const [targetId, on] of Object.entries(s.targets)) {
    if (!on || !existing.has(targetId)) continue;
    if (await api.store.get('digests', key(targetId, day))) continue;
    const run = (await api.store.get<{ attempts: number; error: string }>('runs', key(targetId, day)))?.data;
    if (run && run.attempts >= 3) continue;
    try {
      await collectTarget(api, targetId, now);
      collected++;
    } catch (err) {
      await api.store.put('runs', { targetId, day, attempts: (run?.attempts ?? 0) + 1, error: (err as Error).message }, { key: key(targetId, day) });
      api.log.warn('log collection failed', { targetId, error: (err as Error).message });
    }
  }
  return collected;
}

/** Raw lines past their retention, and digests and analyses older than 90 days. */
export async function prune(api: ModuleApi, now = api.now()): Promise<void> {
  const s = await loadSettings(api);
  await api.store.remove('raw', { until: new Date(now.getTime() - Math.max(0, s.retainRawDays) * DAY) });
  await api.store.remove('digests', { until: new Date(now.getTime() - 90 * DAY) });
  await api.store.remove('analyses', { until: new Date(now.getTime() - 90 * DAY) });
}

/** The weekly mail: new and increased findings only, and not the acknowledged ones. */
const RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };

/**
 * The module's card on the overview (item 22): the most severe open finding that is
 * not acknowledged, with its suggested action; otherwise when the logs were last
 * read and that nothing needs the owner. Plain data; the core draws it.
 */
export async function overviewCard(api: ModuleApi): Promise<OverviewCard | null> {
  const s = await loadSettings(api);
  const names = new Map((await api.targets.list()).map((t) => [t.id, t.name]));
  const enabled = Object.entries(s.targets).filter(([id, on]) => on && names.has(id)).length;
  const link = { label: 'Open the log analysis', page: '' };
  if (!enabled) {
    return { title: 'Log analysis', tone: 'info', headline: 'No machine is switched on for log analysis yet', action: 'Choose the machines whose logs are read every day.', link: { label: 'Choose machines', page: '' } };
  }
  const open = (await api.findings.list({ open: true })).filter((f) => !f.acknowledged)
    .sort((a, b) => (RANK[b.severity] ?? 0) - (RANK[a.severity] ?? 0) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
  const top = open[0];
  if (top) {
    const d = top.details as { explanation?: string; action?: string; day?: string; model?: string | null };
    const more = open.length - 1;
    return {
      title: 'Log analysis',
      tone: top.severity === 'CRITICAL' ? 'critical' : top.severity === 'HIGH' ? 'warning' : 'info',
      headline: `${names.get(top.targetId) ?? 'A removed target'}: ${top.title}`,
      detail: `${d.explanation ?? ''}${more ? ` ${more} more open finding${more === 1 ? '' : 's'} in the logs.` : ''}`.trim(),
      action: d.action,
      link,
      at: top.lastSeenAt,
    };
  }
  const [last] = await api.store.find<Analysis>('analyses', { where: { state: 'done' }, order: 'desc', limit: 1 });
  return last
    ? { title: 'Log analysis', tone: 'ok', headline: 'Nothing in the logs needs you', detail: `Last read: the logs of ${last.data.day}, ${enabled} machine${enabled === 1 ? '' : 's'} switched on.`, link, at: new Date(last.data.finishedAt ?? last.ts) }
    : { title: 'Log analysis', tone: 'info', headline: 'No analysis yet', detail: `${enabled} machine${enabled === 1 ? '' : 's'} switched on; the first daily collection runs at ${s.collectAt}.`, link };
}

export async function weekly(api: ModuleApi, from: Date, to: Date): Promise<WeeklySection | null> {
  const analyses = (await api.store.find<Analysis>('analyses', { where: { state: 'done' }, since: from, until: to, limit: 2000 })).map((r) => r.data);
  if (!analyses.length) return null;
  const open = new Map((await api.findings.list({ open: true })).map((f) => [`${f.targetId}:${f.key}`, f]));
  const names = new Map((await api.targets.list()).map((t) => [t.id, t.name]));
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const a of analyses) {
    for (const f of a.findings) {
      if (f.trend !== 'new' && f.trend !== 'increased') continue;
      const id = `${a.targetId}:log:${f.patterns[0]}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const current = open.get(id);
      if (!current || current.acknowledged) continue;
      lines.push(`- ${names.get(a.targetId) ?? 'a removed target'}: ${current.title} (${f.severity}, ${f.trend}, ${a.day})`);
    }
  }
  if (!lines.length) return null;
  return { title: 'New and increased log findings', lines: lines.slice(0, 20).concat(lines.length > 20 ? [`- and ${lines.length - 20} more`] : []), attention: true };
}
