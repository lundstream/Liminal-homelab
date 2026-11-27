// Typed application settings stored in the `settings` table, with defaults.
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { settings } from '../db/schema';

/** Every setting and its default. Later items add keys here. */
export const DEFAULTS = {
  'inventory.intervalMinutes': 60,
  'state.intervalMinutes': 60,
  /** Package lists (apt-get update, dnf --refresh) are refreshed at most this often. */
  'state.refreshHours': 6,
  /** Registries are asked for new digests at most this often (Docker Hub rate limits). */
  'state.registryCheckHours': 6,
  /** How often the image scan task runs, and how old a scan of one digest may be. */
  'scan.intervalHours': 6,
  'scan.maxAgeHours': 24,
  /** Safety-net snapshots are deleted this long after a successful job. */
  'patch.snapshotRetentionHours': 24,
  /** Backup storage for guests whose storage cannot snapshot ('' = first backup storage, PBS first). */
  'patch.backupStorage': '',
  'jobs.maxConcurrent': 2,
  /** How often due policy is turned into jobs. */
  'policy.intervalMinutes': 5,
  /** Item 9: a target whose state could not be collected for this long is mailed as unreachable. */
  'notify.unreachableHours': 4,
  /** Weekly summary: day of the week (0 = Sunday) and hour, server time. */
  'notify.weeklyDay': 1,
  'notify.weeklyHour': 8,
  /** Also mail at once when a job fails or stops for a reason other than its safety net. */
  'notify.immediateJobFailures': false,
  /** Item 54: last night's summary as a morning message (mail, ntfy, Discord), only when something happened. */
  'notify.morningSummary': false,
  /** Its hour, in the installation's time zone (0 to 23). */
  'notify.morningHour': 7,
  /** Item 56: the address the owner confirmed for fetching the app's own versions (its clone's origin); '' = none. */
  'selfUpdate.confirmedRemote': '',
  /** Item 16.4: the largest file (zip package) the app accepts, in MB; refused before anything is stored. */
  'files.maxUploadMb': 200,
  /** Item 50: a certificate with fewer days left than this is a warning (1 to 365). */
  'certificates.warnDays': 21,
} as const satisfies Record<string, unknown>;

export type SettingKey = keyof typeof DEFAULTS;
export type SettingValue<K extends SettingKey> = (typeof DEFAULTS)[K] extends number ? number
  : (typeof DEFAULTS)[K] extends boolean ? boolean
  : (typeof DEFAULTS)[K] extends string ? string
  : (typeof DEFAULTS)[K];

export async function getSetting<K extends SettingKey>(ctx: Pick<AppContext, 'db'>, key: K): Promise<SettingValue<K>> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, key));
  return (row ? row.value : DEFAULTS[key]) as SettingValue<K>;
}

export async function setSetting<K extends SettingKey>(ctx: Pick<AppContext, 'db' | 'clock'>, userId: string | null, key: K, value: SettingValue<K>) {
  await ctx.db.insert(settings).values({ key, value, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: userId, updatedAt: ctx.clock.now() } });
}

/** Internal state that is not a user setting (task run times, etc.). */
export async function getState<T>(ctx: Pick<AppContext, 'db'>, key: string): Promise<T | null> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, `state:${key}`));
  return (row?.value as T) ?? null;
}

export async function setState(ctx: Pick<AppContext, 'db' | 'clock'>, key: string, value: unknown) {
  const k = `state:${key}`;
  // Nothing to keep: the row goes (getState answers null for both). Found in item 58: the look for the app's own VM
  // stores null when no VM matches, and the column cannot hold SQL NULL, so the look failed instead of saying so.
  if (value === null || value === undefined) {
    await ctx.db.delete(settings).where(eq(settings.key, k));
    return;
  }
  await ctx.db.insert(settings).values({ key: k, value: value as object, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: value as object, updatedAt: ctx.clock.now() } });
}
