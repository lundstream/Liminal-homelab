// First of all: in the demo this installs the network guard before any library below is evaluated.
import { earlyGuard, reportDemoRefusals } from './demo/early';
import { loadConfig, loadSecretKey, VERSION } from './config';
import { createDb, runMigrations, closeDb } from './db';
import { SecretBox } from './lib/secretbox';
import { createLogger, errorMessage } from './lib/log';
import { systemClock, type AppContext } from './context';
import { buildApp } from './http/app';
import { ensureSetupToken, setupTokenPath, userCount, pruneSessions } from './auth/sessions';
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
import { setCertificateReader } from './services/certificates';
import { readPeerCertificate } from './transport/tls-cert';
import { databaseEndpoint, installNetworkGuard } from './demo/guard';
import { DEMO_PASSWORD, DEMO_USER, demoMailer, prepareDemoDatabase, refuseDemoDatabase, seedDemo } from './demo/seed';
import { DemoScanner } from './demo/scanner';
import { startPublicDemoReset } from './demo/public';
import { demoPacing, seedDemoHome } from './providers/fake/demo-home';

async function main() {
  const cfg = loadConfig();
  const log = createLogger('liminal');
  log.info(`${BRAND.name} ${VERSION} starting`, { env: cfg.env });

  // Item 44 (D-206): in the demo, before anything connects, every outside connection is refused;
  // only the demo's own database stays reachable.
  if (cfg.demo) {
    // Installed by demo/early.ts before the other modules loaded; only the reporting is set here.
    if (!earlyGuard) installNetworkGuard([databaseEndpoint(cfg.databaseUrl)]);
    reportDemoRefusals((what) => log.warn('demo: refused an outside connection', { what }));
    log.warn('DEMO MODE: a pretend home on fake providers; no real machine can be added or reached');
    if (cfg.publicDemo) log.warn('PUBLIC DEMO: only actions that replay the pretend home; sign-ins and job starts limited per address', { resetMinutes: cfg.publicDemo.resetMinutes, edge: cfg.publicDemo.edgeAddress });
  }

  const key = loadSecretKey(cfg);
  const db = createDb(cfg.databaseUrl);
  await waitForDb(db, log);
  // The demo uses only an empty database or one it made (emptied at each start), and decides that before
  // any migration, so a database it refuses is left exactly as it was; a normal start refuses the demo's.
  if (cfg.demo) {
    log.info(`demo database ${await prepareDemoDatabase(db)}`);
  } else {
    await runMigrations(db);
    await refuseDemoDatabase(db);
  }
  log.info('database migrations applied');

  const providers = createProviderRegistry({ fakes: cfg.demo ? 'demo' : cfg.devFakes ? 'by-address' : 'off' });
  if (cfg.demo && providers.world) {
    seedDemoHome(providers.world);
  } else if (providers.world) {
    seedDemoWorld(providers.world);
    seedDemoTrouble(providers.world);
    log.warn('development fakes enabled: fake:<name> addresses use the demo homelab (pve, pbs, docker01, dc01, app01)');
  }
  const base = { cfg, db, box: new SecretBox(key), log, clock: systemClock };
  if (cfg.demo && providers.world) {
    await seedDemo(base, providers);
    // What a visitor starts is paced, one package line every 1.5 s, so a job can be watched.
    demoPacing(providers.world, 1500);
    log.info(`demo ready: sign in as ${DEMO_USER} / ${DEMO_PASSWORD}`);
  }
  // The core is the only executor today; the provider registry lives inside it.
  const executors = createExecutorRegistry(db, [new CoreExecutor(base, providers)]);
  // Item 39: the backup server's client (read only), built here like the core executor. The demo has none.
  setBackupClientFactory(cfg.demo ? () => { throw new Error('The demo has no backup server'); } : (o) => pbsClient(o));
  // Item 50: the certificate reader (a TLS handshake that reads the certificate and sends nothing else). The demo has none.
  setCertificateReader(cfg.demo ? () => Promise.reject(new Error('The demo reads no certificates')) : (o) => readPeerCertificate(o));
  // The module host needs the finished context, so it is set right after.
  const ctx: AppContext = {
    ...base, executors,
    scanner: cfg.demo ? new DemoScanner() : new TrivyScanner(cfg.trivyPath, cfg.trivyCacheDir),
    mailer: cfg.demo ? demoMailer : smtpTransport,
    modules: undefined as unknown as ModuleHost,
  };
  // Modules enabled in settings are loaded now; changing that takes a restart (decisions D-109).
  // Item 33: a log module's own model endpoint becomes the app's language model, once.
  if (await migrateLlmFromLogModule(ctx)) ctx.log.info('the log module\'s model endpoint is now the app\'s language model (Settings, Language model)');
  ctx.modules = new ModuleHost(ctx, BUILTIN_MODULES);
  await ctx.modules.start();

  await seedDefaultRings(ctx);
  if ((await userCount(db)) === 0) {
    ensureSetupToken(cfg.dataDir);
    // Item 65a (the second outside review): the token itself never goes into a log, which more than the owner may read
    // (docker logs, a log collector). Only where to fetch it on this machine.
    log.warn(`No admin user yet. Open the web UI and enter the setup token; on this machine, print it with: docker compose exec app node server/dist/cli.js setup-token (it is also in ${setupTokenPath(cfg.dataDir)})`);
  }
  await pruneSessions(db);

  const app = await buildApp(ctx);
  await app.listen({ host: cfg.host, port: cfg.port });
  log.info(`listening on ${cfg.tls ? 'https' : 'http'}://${cfg.host}:${cfg.port}`);

  const background = cfg.disableBackground ? null : await startBackground(ctx);

  let stopping = false;
  const shutdown = async (signal: string, code = 0) => {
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
      process.exit(code);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  // Item 57: the public demo exits on its timer (and when its database was emptied under it); Docker
  // starts it again (restart: always), and the new start plays the story from the beginning (D-206).
  if (cfg.publicDemo) await startPublicDemoReset(ctx, (why, code) => void shutdown(why, code));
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
