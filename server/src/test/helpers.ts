// Test support: a clean Postgres schema per test file (liminal_test database on
// the dev container), a controllable clock and a memory logger.
import { RecordingMailer } from './mailer';
import { ModuleHost } from '../modules/host';
import type { ModuleDefinition } from '../modules/api';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDb, runMigrations, closeDb, type Db } from '../db';
import { SecretBox } from '../lib/secretbox';
import { createMemoryLogger } from '../lib/log';
import type { AppContext, Clock } from '../context';
import type { Config } from '../config';
import { FakeWorld } from '../providers/fake/world';
import { createProviderRegistry } from '../providers/registry';
import { CoreExecutor } from '../executors/core';
import { createExecutorRegistry } from '../executors/registry';
import type { Executor } from '../executors/types';
import { FakeScanner } from './fake-scanner';
import { seedDefaultRings } from '../services/rings';

export const TEST_DATABASE_URL =
  process.env.LIMINAL_TEST_DATABASE_URL ?? 'postgres://liminal:liminal@localhost:5435/liminal_test';

export class FakeClock implements Clock {
  constructor(private t: Date = new Date('2026-11-16T10:00:00Z')) {}
  now() {
    return new Date(this.t);
  }
  set(d: Date | string) {
    this.t = new Date(d);
  }
  advance(ms: number) {
    this.t = new Date(this.t.getTime() + ms);
  }
}

export interface TestContext extends AppContext {
  clock: FakeClock;
  world: FakeWorld;
  scanner: FakeScanner;
  mailer: RecordingMailer;
  log: ReturnType<typeof createMemoryLogger>;
  close(): Promise<void>;
}

export async function resetDatabase(db: Db) {
  await db.$client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;');
  await runMigrations(db);
}

/**
 * A context on a clean schema. Modules given here are known to the host; enable
 * them with setModuleEnabled and call `ctx.modules.start()` to load them.
 */
export async function createTestContext(overrides: Partial<Config> = {}, extraExecutors: Executor[] = [], modules: ModuleDefinition[] = []): Promise<TestContext> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-test-'));
  const cfg: Config = {
    env: 'test',
    host: '127.0.0.1',
    port: 0,
    databaseUrl: TEST_DATABASE_URL,
    secretKeyFile: path.join(dataDir, 'secret.key'),
    dataDir,
    webDir: null,
    tls: null,
    devFakes: true,
    demo: false,
    disableBackground: true,
    trivyPath: 'trivy',
    trivyCacheDir: path.join(dataDir, 'trivy-cache'),
    runningStateFile: path.join(dataDir, 'running.json'),
    selfUpdateDir: path.join(dataDir, 'self-update'),
    build: { commit: null, builtAt: null },
    timeZone: 'UTC',
    ...overrides,
  };
  const db = createDb(cfg.databaseUrl, { max: 4 });
  await resetDatabase(db);
  const log = createMemoryLogger();
  const clock = new FakeClock();
  const world = new FakeWorld();
  const base = { cfg, db, box: new SecretBox(crypto.randomBytes(32)), log, clock };
  const core = new CoreExecutor(base, createProviderRegistry({ fakes: 'always', world }));
  const scanner = new FakeScanner();
  await seedDefaultRings(base);
  const tc = {
    ...base,
    world,
    scanner,
    mailer: new RecordingMailer(),
    executors: createExecutorRegistry(db, [core, ...extraExecutors]),
    async close() {
      await closeDb(db);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  } as TestContext;
  tc.modules = new ModuleHost(tc, modules);
  return tc;
}
