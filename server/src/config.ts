import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { systemTimeZone } from './policy/timing';

declare const __LIMINAL_VERSION__: string | undefined;
export const VERSION: string = typeof __LIMINAL_VERSION__ !== 'undefined' ? __LIMINAL_VERSION__ : 'dev';

export interface Config {
  env: 'production' | 'development' | 'test';
  host: string;
  port: number;
  databaseUrl: string;
  secretKeyFile: string;
  dataDir: string;
  webDir: string | null;
  tls: { cert: string; key: string } | null;
  /** Allow `fake:` target addresses to route to fake providers. Never in production. */
  devFakes: boolean;
  /**
   * Item 44: the demo, a pretend home on the fake providers with no outside connection. Only the
   * environment variable LIMINAL_DEMO=1 turns it on, when the process starts: no setting in the
   * database or the UI can, and it refuses a database that holds a real installation (D-206).
   */
  demo: boolean;
  /**
   * Item 57: the public variant of the demo (docs/public-demo.md), for a server the owner may put on
   * the internet. Visitors share one account, so only actions that replay the pretend home are
   * allowed, sign-ins and job starts are limited per address, and the app exits after `resetMinutes`
   * so Docker starts it again from the beginning. Only LIMINAL_PUBLIC_DEMO=1 together with
   * LIMINAL_DEMO=1 in the process environment turns it on; anything else is refused at start.
   * Optional, so every Config made by hand (the tests) is a normal installation or a plain demo.
   */
  publicDemo?: PublicDemoConfig | null;
  /** Disable background loops (scheduler, job runner). Used by tests and CLI tools. */
  disableBackground: boolean;
  trivyPath: string;
  trivyCacheDir: string;
  /** Item 38: what deploy/update.sh recorded about the running containers (read only). */
  runningStateFile: string;
  /** Item 56: the folder the app shares with deploy/self-update.sh on its VM (inbox: requests; outbox: answers). */
  selfUpdateDir: string;
  /** Item 38: the commit and build time the image was built from (build arguments). */
  build: { commit: string | null; builtAt: string | null };
  /** The installation's time zone (IANA name): schedules are stored and shown in it (item 16.1). */
  timeZone: string;
}

/** Item 57: the public demo's settings, from the process environment only (D-206's rule). */
export interface PublicDemoConfig {
  /** Minutes until the app exits and starts the story again (LIMINAL_PUBLIC_DEMO_RESET_MINUTES, default 120). */
  resetMinutes: number;
  /**
   * The edge's address on the internal network (LIMINAL_PUBLIC_DEMO_EDGE): X-Forwarded-For is trusted
   * from this address alone, so the limits count the visitor's address, not the edge's. Unset: nobody's.
   */
  edgeAddress: string | null;
}

const PUBLIC_DEMO_VARS = ['LIMINAL_PUBLIC_DEMO_RESET_MINUTES', 'LIMINAL_PUBLIC_DEMO_EDGE'];

/**
 * Item 57: LIMINAL_PUBLIC_DEMO=1 narrows the demo for strangers on the internet. It is refused unless
 * LIMINAL_DEMO=1 is set too (it never changes a normal installation), any other value is refused rather
 * than read as off (a typo must not give the wider demo), and its two settings are refused without it.
 */
export function publicDemoConfig(env: NodeJS.ProcessEnv): PublicDemoConfig | null {
  const flag = env.LIMINAL_PUBLIC_DEMO;
  if (flag === undefined || flag === '') {
    const stray = PUBLIC_DEMO_VARS.filter((k) => env[k] !== undefined && env[k] !== '');
    if (stray.length) throw new Error(`${stray.join(' and ')} only apply with LIMINAL_PUBLIC_DEMO=1 (docs/public-demo.md)`);
    return null;
  }
  if (flag !== '1') throw new Error('LIMINAL_PUBLIC_DEMO must be 1 or not set');
  if (env.LIMINAL_DEMO !== '1') {
    throw new Error('LIMINAL_PUBLIC_DEMO=1 is only valid together with LIMINAL_DEMO=1: it narrows the demo and never applies to a normal installation (docs/public-demo.md)');
  }
  const rawMinutes = env.LIMINAL_PUBLIC_DEMO_RESET_MINUTES?.trim() || '120';
  const resetMinutes = Number(rawMinutes);
  if (!/^\d+(\.\d+)?$/.test(rawMinutes) || !(resetMinutes >= 0.1 && resetMinutes <= 1440)) {
    throw new Error('LIMINAL_PUBLIC_DEMO_RESET_MINUTES must be a number of minutes from 0.1 to 1440');
  }
  const edge = env.LIMINAL_PUBLIC_DEMO_EDGE?.trim() || null;
  if (edge !== null && net.isIP(edge) === 0) throw new Error('LIMINAL_PUBLIC_DEMO_EDGE must be one IP address (the edge\'s address on the internal network)');
  return { resetMinutes, edgeAddress: edge };
}

function readEnvFile(dir: string): Record<string, string> {
  const file = path.join(dir, '.env');
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const nodeEnv = (env.NODE_ENV ?? 'development') as Config['env'];
  const isProd = nodeEnv === 'production';
  // In development, a repo-root .dev/ folder holds the key and data. Never used in production.
  const repoRoot = path.resolve(import.meta.dirname ?? process.cwd(), '..', '..');
  const devDir = path.join(repoRoot, '.dev');
  const fileEnv = isProd ? {} : readEnvFile(repoRoot);
  const get = (k: string) => env[k] ?? fileEnv[k];

  const tlsCert = get('LIMINAL_TLS_CERT');
  const tlsKey = get('LIMINAL_TLS_KEY');

  const cfg: Config = {
    env: nodeEnv,
    host: get('HOST') ?? (isProd ? '0.0.0.0' : '127.0.0.1'),
    port: Number(get('PORT') ?? (isProd ? 8443 : 3400)),
    databaseUrl: get('DATABASE_URL') ?? 'postgres://liminal:liminal@localhost:5435/liminal',
    secretKeyFile: get('LIMINAL_SECRET_KEY_FILE') ?? (isProd ? '/run/secrets/liminal.key' : path.join(devDir, 'secret.key')),
    dataDir: get('LIMINAL_DATA_DIR') ?? (isProd ? '/data' : path.join(devDir, 'data')),
    webDir: get('LIMINAL_WEB_DIR') ?? (isProd ? '/app/web' : null),
    tls: tlsCert && tlsKey && fs.existsSync(tlsCert) && fs.existsSync(tlsKey) ? { cert: tlsCert, key: tlsKey } : null,
    // The demo has fakes of its own (always, with no real provider); dev fakes stay off beside it.
    devFakes: !isProd && get('LIMINAL_DEV_FAKES') === '1' && env.LIMINAL_DEMO !== '1',
    // Only the process environment: never the dev .env file, a setting or the database.
    demo: env.LIMINAL_DEMO === '1',
    publicDemo: publicDemoConfig(env),
    disableBackground: get('LIMINAL_DISABLE_BACKGROUND') === '1',
    trivyPath: get('LIMINAL_TRIVY_PATH') ?? 'trivy',
    trivyCacheDir: get('LIMINAL_TRIVY_CACHE') ?? (isProd ? '/data/trivy-cache' : path.join(devDir, 'trivy-cache')),
    runningStateFile: get('LIMINAL_RUNNING_STATE') ?? (isProd ? '/run/liminal/state/running.json' : path.join(devDir, 'running.json')),
    selfUpdateDir: get('LIMINAL_SELF_UPDATE_DIR') ?? (isProd ? '/run/liminal/self-update' : path.join(devDir, 'self-update')),
    build: { commit: /^[0-9a-f]{7,40}$/.test(get('LIMINAL_COMMIT') ?? '') ? get('LIMINAL_COMMIT')! : null, builtAt: get('LIMINAL_BUILT_AT') || null },
    // The same zone as the maintenance windows (the process's local time, TZ in the compose file).
    timeZone: systemTimeZone({ TZ: get('TZ') }),
  };
  if (isProd && env.LIMINAL_DEV_FAKES === '1') {
    throw new Error('LIMINAL_DEV_FAKES must not be set in production');
  }
  return cfg;
}

/**
 * Reads the secret key that encrypts credentials at rest. The key lives outside
 * the database (a file on the VM, mounted read-only). In development a key is
 * generated on first use; in production a missing key is fatal.
 */
export function loadSecretKey(cfg: Config): Buffer {
  // Item 44: the demo makes its pretend credentials again at every start, so a key that lives as
  // long as the process is enough; it never reads or writes a key file (D-206).
  if (cfg.demo) return crypto.randomBytes(32);
  if (!fs.existsSync(cfg.secretKeyFile)) {
    if (cfg.env === 'production') {
      throw new Error(`Secret key file not found at ${cfg.secretKeyFile}. Run deploy/install.sh or see README.`);
    }
    fs.mkdirSync(path.dirname(cfg.secretKeyFile), { recursive: true });
    fs.writeFileSync(cfg.secretKeyFile, crypto.randomBytes(32).toString('base64') + '\n', { mode: 0o600 });
  }
  const raw = fs.readFileSync(cfg.secretKeyFile, 'utf8').trim();
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error(`Secret key in ${cfg.secretKeyFile} must be 32 bytes, base64 encoded`);
  return key;
}
