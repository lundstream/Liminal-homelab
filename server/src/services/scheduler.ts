// Periodic background tasks (rediscovery, state collection, ...). Run times are
// persisted so a restart does not re-run everything at once, and an overdue task
// runs soon after start.
import { beat } from '../lib/heartbeat';
import type { AppContext } from '../context';
import { errorMessage } from '../lib/log';
import { getState, setState } from './settings';

export interface PeriodicTask {
  name: string;
  /** Interval in milliseconds; read on every tick so settings changes apply. */
  intervalMs(ctx: AppContext): Promise<number> | number;
  run(ctx: AppContext): Promise<void>;
}

export interface TaskStatus {
  lastRunAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  durationMs: number | null;
}

export interface Scheduler {
  stop(): Promise<void>;
  runNow(name: string): Promise<void>;
  /** For tests: evaluate every task once against the current clock. */
  tick(): Promise<void>;
}

export function createScheduler(ctx: AppContext, tasks: PeriodicTask[], opts: { tickMs?: number } = {}): Scheduler {
  const running = new Map<string, Promise<void>>();
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  const execute = async (task: PeriodicTask) => {
    const started = ctx.clock.now();
    const prev = (await getState<TaskStatus>(ctx, `task:${task.name}`)) ?? { lastRunAt: null, lastOkAt: null, lastError: null, durationMs: null };
    const status: TaskStatus = { ...prev, lastRunAt: started.toISOString() };
    try {
      await task.run(ctx);
      status.lastOkAt = ctx.clock.now().toISOString();
      status.lastError = null;
    } catch (err) {
      status.lastError = errorMessage(err);
      ctx.log.error(`task ${task.name} failed`, { err: status.lastError });
    }
    status.durationMs = ctx.clock.now().getTime() - started.getTime();
    await setState(ctx, `task:${task.name}`, status);
  };

  const start = (task: PeriodicTask) => {
    if (running.has(task.name)) return running.get(task.name)!;
    const p = execute(task).finally(() => running.delete(task.name));
    running.set(task.name, p);
    return p;
  };

  const tick = async () => {
    for (const task of tasks) {
      if (stopped || running.has(task.name)) continue;
      const st = await getState<TaskStatus>(ctx, `task:${task.name}`);
      const last = st?.lastRunAt ? new Date(st.lastRunAt).getTime() : 0;
      if (ctx.clock.now().getTime() - last >= (await task.intervalMs(ctx))) void start(task);
    }
    // Item 56: a round of the background work went through (the health route reads it).
    beat(new Date());
  };

  if (opts.tickMs !== 0) {
    timer = setInterval(() => void tick().catch((e) => ctx.log.error('scheduler tick failed', { err: errorMessage(e) })), opts.tickMs ?? 15_000);
    // First evaluation shortly after start, once the app is listening.
    setTimeout(() => void tick().catch(() => undefined), 3_000).unref();
  }

  return {
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      await Promise.allSettled([...running.values()]);
    },
    async runNow(name: string) {
      const task = tasks.find((t) => t.name === name);
      if (!task) throw new Error(`unknown task ${name}`);
      await start(task);
    },
    tick,
  };
}
