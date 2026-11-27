import { loadConfig, loadSecretKey, VERSION } from './config';
import { createDb, runMigrations, closeDb } from './db';
import { SecretBox } from './lib/secretbox';
import { createLogger, errorMessage } from './lib/log';
import { systemClock, type AppContext } from './context';
import { buildApp } from './http/app';
import { ensureSetupToken, userCount, pruneSessions } from './auth/sessions';
import { startBackground } from './background';
import { createProviderRegistry } from './providers/registry';
import { seedDemoTrouble, seedDemoWorld } from './providers/fake/world';
import { BRAND } from './brand';
import { CoreExecutor } from './executors/core';
import { createExecutorRegistry } from './executors/registry';
import { TrivyScanner } from './scanner/trivy';
import { smtpTransport } from './lib/smtp';
import { seedDefaultRings } from './services/rings';
import { ModuleHost } from './modules/host';
import { migrateLlmFromLogModule } from './services/llm';
import { BUILTIN_MODULES } from './modules/builtin';
import { setBackupClientFactory } from './services/backups';
import { pbsClient } from './transport/pbs-api';

async function main() {
  const cfg = loadConfig();
  const log = createLogger('liminal');
  log.info(`${BRAND.name} ${VERSION} starting`, { env: cfg.env });

  const key = loadSecretKey(cfg);
  const db = createDb(cfg.databaseUrl);
  await waitForDb(db, log);
  await runMigrations(db);
  log.info('database migrations applied');

  const providers = createProviderRegistry({ fakes: cfg.devFakes ? 'by-address' : 'off' });
  if (providers.world) {
    seedDemoWorld(providers.world);
    seedDemoTrouble(providers.world);
    log.warn('development fakes enabled: fake:<name> addresses use the demo homelab (pve, pbs, docker01, dc01, app01)');
  }
  const base = { cfg, db, box: new SecretBox(key), log, clock: systemClock };
  // The core is the only executor today; the provider registry lives inside it.
  const executors = createExecutorRegistry(db, [new CoreExecutor(base, providers)]);
  // Item 39: the backup server's client (read only), built here like the core executor.
  setBackupClientFactory((o) => pbsClient(o));
  // The module host needs the finished context, so it is set right after.
  const ctx: AppContext = { ...base, executors, scanner: new TrivyScanner(cfg.trivyPath, cfg.trivyCacheDir), mailer: smtpTransport, modules: undefined as unknown as ModuleHost };
  // Modules enabled in settings are loaded now; changing that takes a restart (decisions D-109).
  // Item 33: a log module's own model endpoint becomes the app's language model, once.
  if (await migrateLlmFromLogModule(ctx)) ctx.log.info('the log module\'s model endpoint is now the app\'s language model (Settings, Language model)');
  ctx.modules = new ModuleHost(ctx, BUILTIN_MODULES);
  await ctx.modules.start();

  await seedDefaultRings(ctx);
  if ((await userCount(db)) === 0) {
    const token = ensureSetupToken(cfg.dataDir);
    log.warn(`No admin user yet. Open the web UI and use this setup token: ${token}`);
  }
  await pruneSessions(db);

  const app = await buildApp(ctx);
  await app.listen({ host: cfg.host, port: cfg.port });
  log.info(`listening on ${cfg.tls ? 'https' : 'http'}://${cfg.host}:${cfg.port}`);

  const background = cfg.disableBackground ? null : await startBackground(ctx);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info(`received ${signal}, shutting down`);
    const force = setTimeout(() => process.exit(1), 20_000);
    force.unref();
    try {
      await background?.stop();
      await app.close();
      await closeDb(db);
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

async function waitForDb(db: ReturnType<typeof createDb>, log: ReturnType<typeof createLogger>) {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.$client.query('select 1');
      return;
    } catch (err) {
      if (attempt >= 30) throw err;
      log.warn(`database not ready (${(err as Error).message}), retrying`, { attempt });
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

main().catch((err) => {
  // errorMessage() keeps database query parameters (possibly secrets) out of the log.
  console.error('fatal:', errorMessage(err));
  process.exit(1);
});
