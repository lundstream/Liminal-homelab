// Item 44 (D-206): the demo's database and its history. The demo uses a database of its own, and
// never one that holds a real installation. At every start it begins the same story again: the
// pretend home is added through the same services the UI uses, and the history (patches that went
// well, a rollback, the versions it held back, an approval) is made by the real job engine against
// the fake providers, on a clock set back in time. Nothing is written into the job tables by hand.
import { eq } from 'drizzle-orm';
import type { AppContext, Clock } from '../context';
import type { Config } from '../config';
import type { Db } from '../db';
import { runMigrations } from '../db';
import { healthChecks, inventoryItems, jobs, rings, users } from '../db/schema';
import type { SecretBox } from '../lib/secretbox';
import type { Logger } from '../lib/log';
import type { MailTransport } from '../lib/smtp';
import { hashPassword } from '../auth/password';
import { createExecutorRegistry } from '../executors/registry';
import { CoreExecutor } from '../executors/core';
import type { ProviderRegistry } from '../providers/registry';
import { DEMO_TARGETS, demoHandInstall, demoNewUpdates, demoSelfUpdates } from '../providers/fake/demo-home';
import { ModuleHost } from '../modules/host';
import { createCredential } from '../services/credentials';
import { createTarget, getTargetRow, testTarget, type TargetRow } from '../services/targets';
import { trustIdentity } from '../services/trust';
import { acknowledgeItem, discoverAll } from '../services/inventory';
import { collectAllStates } from '../services/state';
import { scanImages } from '../services/findings';
import { createRing, seedDefaultRings, setContainerRings, setTargetRing, updateRing } from '../services/rings';
import { getState, setState } from '../services/settings';
import { createJob, JobRunner, TERMINAL } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import { CONTAINER_UPDATE } from '../jobs/container';
import { approveJob, planPolicyJobs } from '../jobs/planner';
import { wallOf } from '../policy/timing';
import { DemoScanner } from './scanner';
import { seedDemoCertificates } from '../services/certificates';
import '../jobs/types';

import { DEMO_PASSWORD, DEMO_USER } from './account';

export { DEMO_PASSWORD, DEMO_USER };
const MARKER = 'demo.database';

/** A clock the seeding moves by hand, so the history's jobs carry the times of the story. */
class StoryClock implements Clock {
  constructor(private t: Date) {}
  now() {
    return new Date(this.t);
  }
  set(d: Date) {
    this.t = new Date(d);
  }
  advance(ms: number) {
    this.t = new Date(this.t.getTime() + ms);
  }
}

/** No mail leaves the demo: what would have been sent is dropped. */
export const demoMailer: MailTransport = {
  async send() {
    throw new Error('The demo sends no mail');
  },
};

/**
 * Before the demo touches its database, and before any migration: a database it made before (its
 * marker) is emptied and used again; an empty one (no table at all) is migrated and used; anything
 * else is refused untouched: a real installation, even one whose setup never finished, or another
 * program's database. Found by the review in item 51: the migrations used to run first, so a newer
 * demo pointed at a real database changed its schema before refusing it, and a real installation
 * without a user yet counted as empty.
 */
export async function prepareDemoDatabase(db: Db): Promise<'fresh' | 'reset'> {
  const q = db.$client;
  const hasSettings = (await q.query<{ ok: boolean }>(`SELECT to_regclass('public.settings') IS NOT NULL AS ok`)).rows[0].ok;
  const marked = hasSettings && ((await q.query('SELECT 1 FROM public.settings WHERE key = $1', [`state:${MARKER}`])).rowCount ?? 0) > 0;
  if (marked) {
    await q.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;');
    await runMigrations(db);
    return 'reset';
  }
  const tables = Number((await q.query<{ n: string }>(
    `SELECT count(*) AS n FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')`,
  )).rows[0].n);
  if (tables > 0) {
    throw new Error('LIMINAL_DEMO=1, but this database is not empty and the demo did not make it: it holds a real installation or another program\'s tables, and was left as it was. The demo never uses a real database: start it with docker-compose.demo.yml, which gives it one of its own.');
  }
  await runMigrations(db);
  return 'fresh';
}

/** A normal start refuses the demo's database, so the pretend home never mixes with a real one. */
export async function refuseDemoDatabase(db: Db): Promise<void> {
  if (await getState<unknown>({ db }, MARKER)) {
    throw new Error('This database was made by the demo (LIMINAL_DEMO=1). Give the app a database of its own, or start it with LIMINAL_DEMO=1 again.');
  }
}

interface SeedBase {
  cfg: Config;
  db: Db;
  box: SecretBox;
  log: Logger;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** "HH:MM" of an instant in the installation's time zone, rounded down to five minutes. */
function hhmm(at: Date, tz: string): string {
  const w = wallOf(at, tz);
  const mi = w.mi - (w.mi % 5);
  return `${String(w.h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

/** Adds the pretend home and plays its history. Returns the demo user's id. */
export async function seedDemo(base: SeedBase, providers: ProviderRegistry, now: Date = new Date()): Promise<string> {
  const world = providers.world;
  if (!world) throw new Error('The demo needs its fake world');
  const clock = new StoryClock(new Date(now.getTime() - 20 * DAY));
  const seedBase = { ...base, clock };
  const ctx = {
    ...seedBase,
    executors: createExecutorRegistry(base.db, [new CoreExecutor(seedBase, providers)]),
    scanner: new DemoScanner(),
    mailer: demoMailer,
    modules: undefined as unknown as ModuleHost,
  } as AppContext;
  ctx.modules = new ModuleHost(ctx, []);
  const runner = new JobRunner(ctx, { pollScale: 0 });
  const tz = base.cfg.timeZone;
  const at = (daysAgo: number, hour: number, minute = 0) => {
    const d = new Date(now.getTime() - daysAgo * DAY);
    const w = wallOf(d, tz);
    // The same wall-clock time of that day, near enough for a story.
    clock.set(new Date(d.getTime() + ((hour - w.h) * 60 + (minute - w.mi)) * 60_000));
  };
  const runToEnd = async (id: string) => {
    for (let i = 0; i < 80; i++) {
      await runner.drain();
      const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
      if (TERMINAL.includes(j.status)) return j;
      clock.advance(61_000);
    }
    throw new Error(`demo seed: job ${id} did not finish`);
  };

  await setState(ctx, MARKER, { seededAt: now.toISOString() });
  await seedDefaultRings(ctx);

  // Day -20: the owner installs the app and adds the home.
  at(20, 19, 30);
  const [user] = await ctx.db.insert(users).values({ username: DEMO_USER, passwordHash: await hashPassword(DEMO_PASSWORD) }).returning();
  const userId = user.id;
  const key = await createCredential(ctx, userId, { name: 'Demo SSH key', kind: 'ssh_key', username: 'liminal', generate: true });
  const token = await createCredential(ctx, userId, { name: 'Demo Proxmox token', kind: 'proxmox_token', username: 'liminal@pve!patch', tokenSecret: '00000000-0000-4000-8000-000000000000' });
  const t: Record<string, TargetRow> = {};
  for (const d of DEMO_TARGETS) {
    const name = d.kind === 'docker' ? `${d.name} containers` : d.name;
    const host = world.host(d.name, d.kind);
    const { target } = await createTarget(ctx, userId, {
      name, kind: d.kind, address: `fake:${d.name}`, port: 22,
      credentialId: d.kind === 'proxmox' ? token.id : key.id,
      sshCredentialId: d.kind === 'proxmox' ? key.id : undefined,
      settings: d.kind === 'proxmox' ? { apiPort: 8006 } : {},
    });
    if (d.kind === 'proxmox') await trustIdentity(ctx, userId, { kind: 'tls', host: `fake:${d.name}`, port: 8006, fingerprint: host.tlsFingerprint });
    else await trustIdentity(ctx, userId, { kind: 'ssh', host: `fake:${d.name}`, port: 22, fingerprint: host.hostKey });
    clock.advance(90_000);
    await testTarget(ctx, userId, target.id);
    t[name] = target;
  }
  await discoverAll(ctx);
  await collectAllStates(ctx);
  for (const item of await ctx.db.select({ id: inventoryItems.id }).from(inventoryItems)) await acknowledgeItem(ctx, userId, item.id);
  for (const name of Object.keys(t)) t[name] = await getTargetRow(ctx, t[name].id);
  // Health checks the owner added for the two web front ends.
  await ctx.db.insert(healthChecks).values([
    { targetId: t['git01'].id, subject: '', kind: 'command', config: { command: 'curl -fsS http://127.0.0.1:3000/api/healthz', expectExit: 0 }, createdBy: userId },
    { targetId: t['web-lab'].id, subject: '', kind: 'command', config: { command: 'curl -fsS http://127.0.0.1/', expectExit: 0 }, createdBy: userId },
  ]);

  // Every machine starts with a dry run.
  at(20, 20, 15);
  for (const name of ['files01', 'docker01', 'git01', 'web-lab', 'dns01', 'dc01', 'app01']) {
    const j = await createJob(ctx, { type: PATCH, target: t[name], dryRun: true, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
    await runToEnd(j.id);
    clock.advance(60_000);
  }

  // Rings: the defaults, with windows hours away from now so a visit is not interrupted; one ring
  // of Windows servers that waits for approval, its window open now.
  const ringRows = await ctx.db.select().from(rings);
  const byKind = (k: string) => ringRows.find((r) => r.kind === k)!;
  await updateRing(ctx, userId, byKind('test').id, { window: { days: [], start: hhmm(new Date(now.getTime() + 6 * HOUR), tz), durationMinutes: 120 } });
  await updateRing(ctx, userId, byKind('standard').id, { window: { days: [], start: hhmm(new Date(now.getTime() + 7 * HOUR), tz), durationMinutes: 180 } });
  // Item 60e: once a week (the day it opened, open now), so the plan has days with nothing planned to show folded.
  const opened = new Date(now.getTime() - 30 * 60_000);
  const ow = wallOf(opened, tz);
  const windows = await createRing(ctx, userId, {
    name: 'Windows servers', description: 'The domain controller: patched with approval, in a weekly window that is open now in the demo.',
    delayDays: 0, deadlineDays: 7, mode: 'approve', sortOrder: 40,
    window: { days: [new Date(Date.UTC(ow.y, ow.mo - 1, ow.d)).getUTCDay()], start: hhmm(opened, tz), durationMinutes: 240 },
  });
  for (const name of ['web-lab', 'dns01']) await setTargetRing(ctx, userId, t[name].id, byKind('test').id);
  for (const name of ['files01', 'docker01', 'git01']) await setTargetRing(ctx, userId, t[name].id, byKind('standard').id);
  await setTargetRing(ctx, userId, t['dc01'].id, windows.id);
  const containerItems = await ctx.db.select({ id: inventoryItems.id }).from(inventoryItems).where(eq(inventoryItems.kind, 'container'));
  await setContainerRings(ctx, userId, containerItems.map((c) => c.id), byKind('standard').id);

  const patch = async (name: string, trigger: 'policy' | 'manual') => {
    const target = await getTargetRow(ctx, t[name].id);
    const j = await createJob(ctx, { type: PATCH, target, dryRun: false, trigger, createdBy: trigger === 'manual' ? userId : null, nodeKey: 'pve:pve' });
    return runToEnd(j.id);
  };

  // Day -16: files01 patched in its window, with a reboot.
  at(16, 3, 10);
  await patch('files01', 'policy');
  // Day -9: docker01 patched; day -8: the proxy container updated to its new image. Before that, someone
  // installed htop on files01 by hand: the Installed page shows it as a change outside the app (item 49).
  at(9, 3, 12);
  demoHandInstall(world);
  await collectAllStates(ctx);
  await patch('docker01', 'policy');
  at(8, 3, 20);
  await collectAllStates(ctx);
  const dockerHost = await getTargetRow(ctx, t['docker01 containers'].id);
  for (const dryRun of [true, false]) {
    const j = await createJob(ctx, {
      type: CONTAINER_UPDATE, target: dockerHost, subject: 'nginx-proxy', dryRun, trigger: dryRun ? 'manual' : 'policy', createdBy: dryRun ? userId : null,
      params: { container: 'nginx-proxy', hostSnapshot: false }, nodeKey: `docker:${dockerHost.id}`,
    });
    await runToEnd(j.id);
    clock.advance(5 * 60_000);
  }
  // Day -6: git01's update stops its forge; the health check fails and the job rolls it back.
  at(6, 3, 5);
  await collectAllStates(ctx);
  await patch('git01', 'policy');
  // Day -3: the DNS container patched.
  at(3, 2, 10);
  await collectAllStates(ctx);
  await patch('dns01', 'policy');
  // Day -2: dc01 waited for approval, the owner approved, it ran in the window.
  at(2, 10, 5);
  const dc = await getTargetRow(ctx, t['dc01'].id);
  const approval = await createJob(ctx, { type: PATCH, target: dc, dryRun: false, trigger: 'policy', createdBy: null, awaitingApproval: true, nodeKey: 'pve:pve' });
  at(2, 10, 40);
  await approveJob(ctx, userId, approval.id, true);
  await runToEnd(approval.id);
  // Day -2, later: app01 joins the standard ring, its updates already 20 days old (past the deadline).
  at(2, 18, 0);
  await setTargetRing(ctx, userId, t['app01'].id, byKind('standard').id);

  // Day -1: new updates appear; the image scan runs.
  at(1, 3, 0);
  demoNewUpdates(world);
  await collectAllStates(ctx);
  await scanImages(ctx);
  // A quarter of an hour ago: the planner found dc01's new update in its open window; Edge had updated
  // itself there (the last collection's change outside the app, item 49).
  clock.set(new Date(now.getTime() - 15 * 60_000));
  demoSelfUpdates(world);
  await collectAllStates(ctx);
  await planPolicyJobs(ctx);
  // Item 60f: two made-up certificates as if read from addresses the owner added (the demo reads none).
  await seedDemoCertificates(ctx, userId);
  return userId;
}
