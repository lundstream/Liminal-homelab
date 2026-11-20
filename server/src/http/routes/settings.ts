// General settings (item 11): how often the app looks at the homelab, how long a
// safety net is kept, where backups go, how many jobs run at once.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { DEFAULTS, getSetting, setSetting, type SettingKey } from '../../services/settings';
import { audit } from '../../lib/audit';
import { badRequest } from '../errors';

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
  app.get('/api/settings/general', async () => general(ctx));

  app.put<{ Body: Record<string, unknown> }>('/api/settings/general', {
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
}
