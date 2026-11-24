// Daily log collection and AI analysis (item 13), the first module (item 15).
// Off until the owner switches it on, and then only for the targets they choose.
import { ModuleRequestError, type ModuleApi, type ModuleDefinition, type ModuleManifest } from '../api';
import manifestJson from './manifest.json';
import { analyzeQueued, collectDue, collectTarget, inWindow, loadSettings, overviewCard, prune, weekly } from './service';
import { ENDPOINT, testBackend } from './backends';
import { isLocalAddress, restore } from './privacy';
import { DEFAULT_MODELS, type Analysis, type Digest, type Settings } from './types';

const manifest = manifestJson as ModuleManifest;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_RE = /^\d{4}-\d\d-\d\d$/;
const uuid = { type: 'string', pattern: '^[0-9a-f-]{36}$' };

function validate(input: Partial<Settings>, current: Settings): Settings {
  const s: Settings = { ...current, ...input, backend: { ...current.backend, ...(input.backend ?? {}) }, targets: current.targets };
  const bad = (m: string): never => {
    throw new ModuleRequestError(400, m);
  };
  if (!['ollama', 'openai', 'anthropic'].includes(s.backend.kind)) bad('The backend must be Ollama, OpenAI-compatible or Anthropic');
  if (typeof s.backend.model !== 'string' || s.backend.model.length > 200 || /\s/.test(s.backend.model)) bad('The model name has no spaces');
  if (!Number.isInteger(s.backend.contextSize) || s.backend.contextSize < 2048 || s.backend.contextSize > 1_048_576) bad('The context size is between 2048 and 1048576 tokens');
  if (!Number.isInteger(s.backend.maxTokens) || s.backend.maxTokens < 1024 || s.backend.maxTokens > 64000) bad('The answer limit is between 1024 and 64000 tokens');
  if (!HHMM.test(s.collectAt)) bad('The collection time is HH:MM');
  if (s.window && (!HHMM.test(s.window.start) || !HHMM.test(s.window.end) || s.window.start === s.window.end)) bad('The analysis window is two different times, HH:MM');
  if (!Number.isInteger(s.queueDays) || s.queueDays < 1 || s.queueDays > 30) bad('Waiting for the backend is 1 to 30 days');
  if (!Number.isInteger(s.retainRawDays) || s.retainRawDays < 0 || s.retainRawDays > 30) bad('Keeping raw lines is 0 to 30 days');
  if (!Number.isInteger(s.maxLines) || s.maxLines < 100 || s.maxLines > 200_000) bad('Lines per target are 100 to 200000');
  if (!Number.isInteger(s.maxBytes) || s.maxBytes < 64 * 1024 || s.maxBytes > 32 * 1024 * 1024) bad('Bytes per target are 64 KB to 32 MB');
  if (!Array.isArray(s.windowsChannels) || s.windowsChannels.length > 30 || s.windowsChannels.some((c) => typeof c !== 'string' || !c.trim() || c.length > 200)) {
    bad('Windows channels are a list of up to 30 names');
  }
  s.windowsChannels = s.windowsChannels.map((c) => c.trim());
  s.redact = !!s.redact;
  s.mailHighSeverity = !!s.mailHighSeverity;
  return s;
}

/** A finding of a stored analysis with the real names and addresses back in place. */
const shown = (a: Analysis) => ({
  ...a,
  findings: a.findings.map((f) => ({ ...f, title: restore(f.title, a.redactions), explanation: restore(f.explanation, a.redactions), action: restore(f.action, a.redactions) })),
  redacted: Object.keys(a.redactions).length,
  redactions: undefined,
});

export const logAnalysis: ModuleDefinition = {
  manifest,
  register(api: ModuleApi) {
    api.migrations([{
      id: '001-indexes',
      async up(m) {
        await m.index('digests', 'targetId');
        await m.index('analyses', 'state');
        await m.index('analyses', 'targetId');
      },
    }]);

    api.page({ path: '', title: 'Logs', nav: true });

    api.background({ name: 'collect', intervalMs: 10 * 60_000, run: async () => void (await collectDue(api)) });
    api.background({ name: 'analyze', intervalMs: 5 * 60_000, run: async () => void (await analyzeQueued(api)) });
    api.background({ name: 'prune', intervalMs: 6 * 3600_000, run: () => prune(api) });
    api.weeklySection((from, to) => weekly(api, from, to));
    api.overviewCard(() => overviewCard(api));

    api.route({
      method: 'GET', path: '/overview',
      async handler() {
        const s = await loadSettings(api);
        const ep = await api.http.endpoint(ENDPOINT);
        const targets = await api.targets.list();
        const rows = [];
        for (const t of targets) {
          const [d] = await api.store.find<Digest>('digests', { where: { targetId: t.id }, order: 'desc', limit: 1 });
          const [a] = await api.store.find<Analysis>('analyses', { where: { targetId: t.id }, order: 'desc', limit: 1 });
          rows.push({
            id: t.id, name: t.name, kind: t.kind, enabled: !!s.targets[t.id],
            lastDay: d?.data.day ?? null,
            patterns: d ? d.data.patterns.filter((p) => p.count > 0).length : null,
            newPatterns: d ? d.data.patterns.filter((p) => p.trend === 'new').length : null,
            increased: d ? d.data.patterns.filter((p) => p.trend === 'increased').length : null,
            analysis: a ? { day: a.data.day, state: a.data.state, findings: a.data.findings.length, error: a.data.error } : null,
          });
        }
        const queued = (await api.store.find<Analysis>('analyses', { where: { state: 'queued' }, limit: 100 })).length;
        return {
          settings: s,
          defaults: DEFAULT_MODELS,
          endpoint: ep ? { url: ep.url, hasSecret: ep.hasSecret, local: isLocalAddress(ep.url) } : null,
          redactionActive: !!ep && s.redact && !isLocalAddress(ep.url),
          inWindow: inWindow(s.window, api.now()),
          queued,
          targets: rows,
        };
      },
    });

    api.route({
      method: 'PUT', path: '/settings',
      schema: { body: { type: 'object' } },
      async handler(req) {
        const current = await loadSettings(api);
        const next = validate((req.body ?? {}) as Partial<Settings>, current);
        await api.settings.set('config', next);
        await api.audit('settings', { backend: next.backend, redact: next.redact, collectAt: next.collectAt, window: next.window, queueDays: next.queueDays, retainRawDays: next.retainRawDays, mailHighSeverity: next.mailHighSeverity }, req.userId);
        return { settings: next };
      },
    });

    api.route({
      method: 'PUT', path: '/targets/:id',
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } }, body: { type: 'object', required: ['enabled'], properties: { enabled: { type: 'boolean' } } } },
      async handler(req) {
        const s = await loadSettings(api);
        if (!(await api.targets.list()).some((t) => t.id === req.params.id)) throw new ModuleRequestError(404, 'No such target');
        const enabled = (req.body as { enabled: boolean }).enabled;
        s.targets = { ...s.targets, [req.params.id]: enabled };
        if (!enabled) delete s.targets[req.params.id];
        await api.settings.set('config', s);
        await api.audit(enabled ? 'target_on' : 'target_off', { targetId: req.params.id }, req.userId);
        return { ok: true };
      },
    });

    api.route({
      method: 'GET', path: '/days/:id',
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
      async handler(req) {
        const digests = await api.store.find<Digest>('digests', { where: { targetId: req.params.id }, order: 'desc', limit: 90 });
        const analyses = new Map((await api.store.find<Analysis>('analyses', { where: { targetId: req.params.id }, order: 'desc', limit: 90 })).map((r) => [r.data.day, r.data]));
        return {
          days: digests.map((d) => ({
            day: d.data.day, patterns: d.data.patterns.filter((p) => p.count > 0).length,
            state: analyses.get(d.data.day)?.state ?? null, findings: analyses.get(d.data.day)?.findings.length ?? 0,
          })),
        };
      },
    });

    api.route({
      method: 'GET', path: '/digest/:id/:day',
      schema: { params: { type: 'object', required: ['id', 'day'], properties: { id: uuid, day: { type: 'string', pattern: DAY_RE.source } } } },
      async handler(req) {
        const k = `${req.params.id}:${req.params.day}`;
        const d = await api.store.get<Digest>('digests', k);
        if (!d) throw new ModuleRequestError(404, 'No digest for that day');
        const a = await api.store.get<Analysis>('analyses', k);
        return { digest: d.data, analysis: a ? shown(a.data) : null };
      },
    });

    api.route({
      method: 'POST', path: '/run/:id',
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
      async handler(req) {
        const { digest } = await collectTarget(api, req.params.id);
        await api.audit('run_now', { targetId: req.params.id, day: digest.day }, req.userId);
        const result = await analyzeQueued(api);
        const a = await api.store.get<Analysis>('analyses', `${req.params.id}:${digest.day}`);
        return { day: digest.day, patterns: digest.patterns.length, analysis: a ? shown(a.data) : null, queue: result };
      },
    });

    api.route({
      method: 'POST', path: '/test-backend',
      async handler() {
        const s = await loadSettings(api);
        try {
          return await testBackend(api.http, s.backend);
        } catch (err) {
          throw new ModuleRequestError(400, (err as Error).message);
        }
      },
    });
  },
};
