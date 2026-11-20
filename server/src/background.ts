import type { AppContext } from './context';

export interface Background {
  stop(): Promise<void>;
}

/**
 * Starts the long-running loops: the job runner and the scheduler. Each work
 * item that adds a loop registers it here.
 */
export async function startBackground(ctx: AppContext): Promise<Background> {
  const stops: Array<() => Promise<void>> = [];
  ctx.log.info('background services started', { services: stops.length });
  return {
    async stop() {
      for (const s of stops.reverse()) await s();
    },
  };
}
