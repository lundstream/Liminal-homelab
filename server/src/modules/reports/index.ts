// Reports written with a language model (item 33): an optional module, off by default. A report
// on demand in the UI, and on a schedule by mail through the app's mail path. The facts come from
// the app (api.summary, and api.findings with the vulnerability watch on); the model is the app's
// one language model (api.llm); every report is checked before it is kept (check.ts).
import { ModuleRequestError, type ModuleApi, type ModuleDefinition, type ModuleManifest } from '../api';
import manifestJson from './manifest.json';
import { DEFAULT_SETTINGS, mailText, scheduledRun, writeReport, type ReportRecord, type ReportSettings } from './service';

const manifest = manifestJson as ModuleManifest;
let writing: Promise<ReportRecord> | null = null;

export const reports: ModuleDefinition = {
  manifest,
  register(api: ModuleApi) {
    api.page({ path: '', title: 'Reports', nav: true, group: 'overview' });

    api.route({
      method: 'GET', path: '/overview',
      async handler() {
        const list = await api.store.find<ReportRecord>('reports', { order: 'desc', limit: 30 });
        const llm = await api.llm.config();
        return {
          settings: await api.settings.get<ReportSettings>('settings', DEFAULT_SETTINGS),
          model: llm ? { kind: llm.kind, model: llm.model, local: llm.local } : null,
          vulnWatch: api.moduleActive('vuln-watch'),
          writing: writing !== null,
          reports: list.map((r) => ({ id: r.data.id, createdAt: r.data.createdAt, from: r.data.from, to: r.data.to, trigger: r.data.trigger, state: r.data.state, model: r.data.model, mailed: r.data.mailed, problems: r.data.problems.length })),
        };
      },
    });
    api.route({
      method: 'GET', path: '/reports/:id',
      schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[0-9a-z-]{8,40}$' } } } },
      async handler(req) {
        const r = await api.store.get<ReportRecord>('reports', req.params.id);
        if (!r) throw new ModuleRequestError(404, 'No such report');
        return { report: r.data, mail: r.data.state === 'done' ? mailText(r.data) : null };
      },
    });
    // On demand: the last 7 days (or 1), written in the background; the page follows the list.
    api.route({
      method: 'POST', path: '/write',
      schema: { body: { type: 'object', properties: { days: { type: 'integer', enum: [1, 7] } } } },
      async handler(req) {
        if (!(await api.llm.config())) throw new ModuleRequestError(400, 'Set up a language model first (Settings, Language model)');
        if (writing) throw new ModuleRequestError(409, 'A report is being written already');
        const days = (req.body as { days?: number } | undefined)?.days ?? 7;
        const to = api.now();
        writing = writeReport(api, new Date(to.getTime() - days * 86_400_000), to, 'owner').finally(() => { writing = null; });
        void writing.catch((err: Error) => api.log.warn('report failed', { error: err.message }));
        await api.audit('write', { days }, req.userId);
        return { started: true };
      },
    });
    api.route({
      method: 'PUT', path: '/settings',
      schema: {
        body: {
          type: 'object', additionalProperties: false, required: ['schedule', 'day', 'hour'],
          properties: { schedule: { type: 'string', enum: ['off', 'daily', 'weekly'] }, day: { type: 'integer', minimum: 0, maximum: 6 }, hour: { type: 'integer', minimum: 0, maximum: 23 } },
        },
      },
      async handler(req) {
        const s = req.body as ReportSettings;
        await api.settings.set('settings', s);
        // The next slot from now on: a schedule switched on never sends for a slot that has passed.
        await api.settings.set('last_slot', '');
        await api.audit('settings', { ...s }, req.userId);
        return { settings: s };
      },
    });

    api.background({ name: 'schedule', intervalMs: 10 * 60_000, run: async () => { await scheduledRun(api); } });
  },
};
