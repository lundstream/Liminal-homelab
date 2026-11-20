import type { Config } from './config';
import type { Db } from './db';
import type { SecretBox } from './lib/secretbox';
import type { Logger } from './lib/log';
import type { ExecutorRegistry } from './executors/types';
import type { VulnScanner } from './scanner/types';
import type { MailTransport } from './lib/smtp';
import type { ModuleHost } from './modules/host';

/** Source of time. Injected so scheduling and job tests can control the clock. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/**
 * Shared services handed to routes, the job runner and the scheduler. There is
 * deliberately no handle to providers or transports here: everything that
 * touches a target goes through the zone's executor (decisions D-040).
 */
export interface AppContext {
  cfg: Config;
  db: Db;
  box: SecretBox;
  log: Logger;
  clock: Clock;
  executors: ExecutorRegistry;
  /** The vulnerability scanner for container images (Trivy by default). */
  scanner: VulnScanner;
  /** Outbound mail (SMTP in the app, a recorder in tests). */
  mailer: MailTransport;
  /** Optional features (item 15): the modules loaded at startup. */
  modules: ModuleHost;
}
