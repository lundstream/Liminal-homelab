import type { AppContext } from './context';
import { createScheduler, type PeriodicTask } from './services/scheduler';
import { discoverAll } from './services/inventory';
import { getSetting } from './services/settings';
import { collectAllStates } from './services/state';
import { scanImages } from './services/findings';
import { JobRunner } from './jobs/engine';
import { cleanupSafetyNets, planPolicyJobs } from './jobs/planner';
import { detectEvents, maybeSendWeekly, sendPendingMail } from './services/notify';
import { maybeSendMorning } from './services/last-night';
import { scheduleTick } from './services/schedules';
import { scanSelf, selfScanDue } from './services/self-state';
import { readBackups } from './services/backups';
import { deliverChannels } from './services/channels';
import { CHECK_INTERVAL_HOURS, checkCertificates } from './services/certificates';
import { pruneSessions } from './auth/sessions';
import { pruneSignIns } from './auth/signin-log';
import './jobs/types';

export interface Background {
  stop(): Promise<void>;
  runner: JobRunner;
}

/** Periodic tasks the demo leaves out: they would reach outside it or start a program. */
export const DEMO_SKIPS = new Set(['backups', 'self-scan', 'certificates']);

/** The periodic tasks. Each work item that adds one registers it here. */
export function periodicTasks(): PeriodicTask[] {
  return [
    {
      name: 'inventory',
      intervalMs: async (ctx) => (await getSetting(ctx, 'inventory.intervalMinutes')) * 60_000,
      run: async (ctx) => {
        const results = await discoverAll(ctx);
        const failed = results.filter((r) => !r.ok);
        if (failed.length) ctx.log.warn('discovery failed for some targets', { failed: failed.map((f) => f.error) });
      },
    },
    {
      name: 'state',
      intervalMs: async (ctx) => (await getSetting(ctx, 'state.intervalMinutes')) * 60_000,
      run: async (ctx) => {
        const results = await collectAllStates(ctx);
        const failed = results.filter((r) => !r.ok);
        if (failed.length) ctx.log.warn('state collection failed for some targets', { failed: failed.map((f) => f.error) });
      },
    },
    {
      name: 'scan',
      intervalMs: async (ctx) => (await getSetting(ctx, 'scan.intervalHours')) * 3600_000,
      run: async (ctx) => {
        const s = await scanImages(ctx, { maxAgeHours: await getSetting(ctx, 'scan.maxAgeHours') });
        if (s.error || s.failed) ctx.log.warn('image scan problems', { failed: s.failed, error: s.error ?? null });
      },
    },
    {
      // Item 39: the backup server's list of backups, read every hour (read only).
      name: 'backups',
      intervalMs: () => 60 * 60_000,
      run: async (ctx) => readBackups(ctx),
    },
    {
      // Item 50: the certificates of the endpoints the app knows and the owner's addresses: a TLS
      // handshake each, nothing else sent; the app's own certificate from its file.
      name: 'certificates',
      intervalMs: () => CHECK_INTERVAL_HOURS * 3600_000,
      run: async (ctx) => checkCertificates(ctx),
    },
    {
      // Item 38: the app scans its own image once a day (offline, with the image scans' database).
      name: 'self-scan',
      intervalMs: () => 3 * 3600_000,
      run: async (ctx) => {
        if (await selfScanDue(ctx)) await scanSelf(ctx, null);
      },
    },
    {
      name: 'policy',
      intervalMs: async (ctx) => (await getSetting(ctx, 'policy.intervalMinutes')) * 60_000,
      run: async (ctx) => {
        const planned = await planPolicyJobs(ctx);
        if (planned.length) ctx.log.info('policy created jobs', { count: planned.length });
      },
    },
    {
      // Item 9: unreachable targets and missed deadlines become events.
      name: 'notify-detect',
      intervalMs: () => 5 * 60_000,
      run: async (ctx) => {
        await detectEvents(ctx);
        // Item 54: last night's summary as a morning message, when the owner turned it on and something happened.
        const morning = await maybeSendMorning(ctx);
        if (morning && !morning.quiet) ctx.log.info('morning summary sent to the channels', { lines: morning.lines.length });
      },
    },
    {
      // Item 9: mail pending events, and the weekly summary when its slot has come.
      name: 'notify-mail',
      intervalMs: () => 60_000,
      run: async (ctx) => {
        const s = await sendPendingMail(ctx);
        if (s.sent) ctx.log.info('notification mail sent', { events: s.sent });
        // Item 42: the same events to ntfy and Discord, whether or not mail is set up.
        const ch = await deliverChannels(ctx);
        if (ch.sent) ctx.log.info('notifications sent to channels', { events: ch.sent });
        const weekly = await maybeSendWeekly(ctx);
        if (weekly) ctx.log.info('weekly mail sent', { fine: weekly.fine });
      },
    },
    {
      // Item 16.1: schedules that are due; missed runs are recorded, never caught up.
      name: 'schedules',
      intervalMs: () => 30_000,
      run: async (ctx) => {
        const n = await scheduleTick(ctx);
        if (n) ctx.log.info('schedules started runs', { count: n });
      },
    },
    {
      // Item 55: the sign-in log keeps 90 days; ended sessions go.
      name: 'sign-in-cleanup',
      intervalMs: () => 60 * 60_000,
      run: async (ctx) => {
        await pruneSessions(ctx.db, ctx.clock.now());
        const n = await pruneSignIns(ctx);
        if (n) ctx.log.info('old sign-in log entries removed', { count: n });
      },
    },
    {
      name: 'safety-net-cleanup',
      intervalMs: () => 15 * 60_000,
      run: async (ctx) => {
        const r = await cleanupSafetyNets(ctx);
        if (r.failed) ctx.log.warn('some safety-net snapshots could not be deleted yet', { failed: r.failed });
      },
    },
  ];
}

/** Starts the long-running loops: the scheduler and the job runner. */
export async function startBackground(ctx: AppContext): Promise<Background> {
  // Item 44: the demo keeps a tenth of every wait and looks for work each second, so a visitor
  // watches a rollback in about a minute instead of several (D-206).
  const runner = new JobRunner(ctx, { maxConcurrent: await getSetting(ctx, 'jobs.maxConcurrent'), waitScale: ctx.cfg.demo ? 0.1 : 1 });
  runner.start(ctx.cfg.demo ? 1000 : 5000);
  // Modules add their background work only when they are loaded (item 15). The demo has no
  // backup server, no scan of its own image (it starts no program) and reads no certificate.
  const tasks = periodicTasks().filter((t) => !ctx.cfg.demo || !DEMO_SKIPS.has(t.name));
  const scheduler = createScheduler(ctx, [...tasks, ...ctx.modules.tasks()]);
  ctx.log.info('background services started');
  return {
    runner,
    async stop() {
      await scheduler.stop();
      await runner.stop();
    },
  };
}
