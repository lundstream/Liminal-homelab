// General settings (item 11): how often the app looks at the homelab, how long a
// safety net is kept, where backups go, how many jobs run at once.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { DEFAULTS, getSetting, setSetting, type SettingKey } from '../../services/settings';
import { audit } from '../../lib/audit';
import { badRequest } from '../errors';
import { and, desc, eq, like, lt } from 'drizzle-orm';
import { auditLog, users } from '../../db/schema';
import { clearLlmConfig, DEFAULT_MODELS, getLlmConfig, LlmError, llmUsage, saveLlmConfig, testLlm, type LlmKind } from '../../services/llm';
import { scanSelf, selfState } from '../../services/self-state';

/** Editable numeric settings and their allowed range. */
const RANGES = {
  'inventory.intervalMinutes': [5, 1440],
  'state.intervalMinutes': [5, 1440],
  'state.refreshHours': [1, 168],
  'state.registryCheckHours': [1, 168],
  'scan.intervalHours': [1, 168],
  'scan.maxAgeHours': [1, 720],
  'patch.snapshotRetentionHours': [1, 720],
  'jobs.maxConcurrent': [1, 8],
  'policy.intervalMinutes': [1, 60],
  'files.maxUploadMb': [1, 2048],
} as const satisfies Partial<Record<SettingKey, readonly [number, number]>>;

type NumericKey = keyof typeof RANGES;
const NUMERIC = Object.keys(RANGES) as NumericKey[];

/** How each setting is named in error messages (the same words as the settings page). */
const LABELS: Record<NumericKey, string> = {
  'inventory.intervalMinutes': 'Looking for new guests and containers (minutes)',
  'state.intervalMinutes': 'Collecting state (minutes)',
  'state.refreshHours': 'Refreshing package lists (hours)',
  'state.registryCheckHours': 'Asking registries for new images (hours)',
  'scan.intervalHours': 'Scanning images (hours)',
  'scan.maxAgeHours': 'Scanning an image again (hours)',
  'patch.snapshotRetentionHours': 'Keeping safety-net snapshots (hours)',
  'jobs.maxConcurrent': 'Jobs at the same time',
  'policy.intervalMinutes': 'Turning due updates into jobs (minutes)',
  'files.maxUploadMb': 'Largest uploaded file (MB)',
};

async function general(ctx: AppContext) {
  const values: Record<string, number | string> = {};
  for (const k of NUMERIC) values[k] = await getSetting(ctx, k);
  values['patch.backupStorage'] = await getSetting(ctx, 'patch.backupStorage');
  const defaults: Record<string, number | string> = {};
  for (const k of [...NUMERIC, 'patch.backupStorage'] as const) defaults[k] = DEFAULTS[k];
  return { values, defaults, ranges: RANGES };
}

export async function settingsRoutes(app: FastifyInstance, ctx: AppContext) {
  /** The audit log, newest first, 100 at a time (item 12). `action` filters by prefix ("auth.", "job."). */
  app.get<{ Querystring: { before?: number; action?: string; limit?: number } }>('/api/v1/audit', {
    schema: {
      querystring: {
        type: 'object', additionalProperties: false,
        properties: { before: { type: 'integer', minimum: 1 }, action: { type: 'string', maxLength: 60, pattern: '^[a-z_.]*$' }, limit: { type: 'integer', minimum: 1, maximum: 500 } },
      },
    },
  }, async (req) => {
    const limit = req.query.limit ?? 100;
    const conds = [];
    if (req.query.before) conds.push(lt(auditLog.id, req.query.before));
    // "_" is a LIKE wildcard; escape it (and "%" and "\") so the prefix matches literally.
    if (req.query.action) conds.push(like(auditLog.action, `${req.query.action.replace(/[\\%_]/g, (c) => '\\' + c)}%`));
    const rows = await ctx.db.select({
      id: auditLog.id, ts: auditLog.ts, userId: auditLog.userId, username: users.username, action: auditLog.action,
      subjectType: auditLog.subjectType, subjectId: auditLog.subjectId, details: auditLog.details, ip: auditLog.ip,
      zoneId: auditLog.zoneId, executor: auditLog.executor,
    }).from(auditLog).leftJoin(users, eq(users.id, auditLog.userId))
      .where(conds.length ? and(...conds) : undefined).orderBy(desc(auditLog.id)).limit(limit + 1);
    // Item 55: the demo has one account for every visitor; no visitor sees another's address or the user
    // name someone typed at a failed sign-in.
    const shown = ctx.cfg.demo
      ? rows.map((r) => ({ ...r, ip: null, details: r.details && 'username' in r.details ? { ...r.details, username: 'hidden in the demo' } : r.details }))
      : rows;
    return { entries: shown.slice(0, limit), more: rows.length > limit };
  });

  app.get('/api/v1/settings/general', async () => general(ctx));

  app.put<{ Body: Record<string, unknown> }>('/api/v1/settings/general', {
    schema: { body: { type: 'object', additionalProperties: false, properties: Object.fromEntries([...NUMERIC.map((k) => [k, { type: 'integer' }]), ['patch.backupStorage', { type: 'string', maxLength: 100 }]]) } },
  }, async (req) => {
    const changed: Record<string, unknown> = {};
    for (const k of NUMERIC) {
      const v = req.body[k];
      if (v === undefined) continue;
      const [min, max] = RANGES[k];
      if (typeof v !== 'number' || v < min || v > max) throw badRequest(`${LABELS[k]}: enter a number from ${min} to ${max}`);
      await setSetting(ctx, req.user!.id, k, v);
      changed[k] = v;
    }
    const storage = req.body['patch.backupStorage'];
    if (typeof storage === 'string') {
      if (storage && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(storage)) throw badRequest('A Proxmox storage id has letters, digits, dots, dashes and underscores only');
      await setSetting(ctx, req.user!.id, 'patch.backupStorage', storage);
      changed['patch.backupStorage'] = storage;
    }
    await audit(ctx, { userId: req.user!.id, action: 'settings.general', subjectType: 'settings', details: changed });
    return general(ctx);
  });

  // Item 33: the one language model of the app (D-189). The key is sealed and never returned.
  app.get('/api/v1/settings/llm', async () => ({ llm: await getLlmConfig(ctx), defaults: DEFAULT_MODELS }));
  // Item 38: the app's own patch state; a scan of its own image runs in the background.
  app.get('/api/v1/self', async () => selfState(ctx));
  app.post('/api/v1/self/scan', async (req) => {
    // Caught: an error here must never become an unhandled rejection that ends the process (found in review).
    void scanSelf(ctx, req.user!.id).catch((err: Error) => ctx.log.warn('own image scan could not run', { err: err.message }));
    return { started: true };
  });

  // Item 35b: the tokens every call used, as the provider reported them.
  app.get('/api/v1/settings/llm/usage', async () => llmUsage(ctx));
  app.put<{ Body: { kind: LlmKind; url: string; model: string; contextSize: number; maxTokens: number; key?: string | null } }>('/api/v1/settings/llm', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['kind', 'url', 'model', 'contextSize', 'maxTokens'],
        properties: {
          kind: { type: 'string', enum: ['ollama', 'openai', 'anthropic'] }, url: { type: 'string', maxLength: 500 }, model: { type: 'string', maxLength: 200 },
          contextSize: { type: 'integer' }, maxTokens: { type: 'integer' }, key: { type: ['string', 'null'], maxLength: 500 },
        },
      },
    },
  }, async (req) => {
    try {
      return { llm: await saveLlmConfig(ctx, req.user!.id, req.body) };
    } catch (err) {
      if (err instanceof LlmError) throw badRequest(err.message);
      throw err;
    }
  });
  app.delete('/api/v1/settings/llm', async (req) => {
    await clearLlmConfig(ctx, req.user!.id);
    return { llm: null };
  });
  app.post('/api/v1/settings/llm/test', async () => {
    try {
      return await testLlm(ctx);
    } catch (err) {
      throw badRequest(err instanceof Error ? err.message : String(err));
    }
  });
}
