import type { AppContext } from './context';
import { createScheduler, type PeriodicTask } from './services/scheduler';
import { discoverAll } from './services/inventory';
import { getSetting } from './services/settings';
import { collectAllStates } from './services/state';

export interface Background {
  stop(): Promise<void>;
}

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
  ];
}

/** Starts the long-running loops: the scheduler (and later the job runner). */
export async function startBackground(ctx: AppContext): Promise<Background> {
  const scheduler = createScheduler(ctx, periodicTasks());
  ctx.log.info('background services started');
  return {
    async stop() {
      await scheduler.stop();
    },
  };
}
