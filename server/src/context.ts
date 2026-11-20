import type { Config } from './config';
import type { Db } from './db';
import type { SecretBox } from './lib/secretbox';
import type { Logger } from './lib/log';
import type { ProviderRegistry } from './providers/registry';

/** Source of time. Injected so scheduling and job tests can control the clock. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** Shared services handed to routes, the job runner and the scheduler. */
export interface AppContext {
  cfg: Config;
  db: Db;
  box: SecretBox;
  log: Logger;
  clock: Clock;
  providers: ProviderRegistry;
}
