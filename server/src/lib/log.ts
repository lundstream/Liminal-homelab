// Minimal structured logger for background work (HTTP requests use Fastify's own).
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
  child(component: string): Logger;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(component = 'liminal', level: LogLevel = (process.env.LOG_LEVEL as LogLevel) ?? 'info'): Logger {
  const min = ORDER[level] ?? 20;
  const emit = (lvl: LogLevel, msg: string, data?: Record<string, unknown>) => {
    if (ORDER[lvl] < min) return;
    const line = `${new Date().toISOString()} ${lvl.toUpperCase().padEnd(5)} [${component}] ${msg}` +
      (data && Object.keys(data).length ? ' ' + safeJson(data) : '');
    (lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout).write(line + '\n');
  };
  return {
    debug: (m, d) => emit('debug', m, d),
    info: (m, d) => emit('info', m, d),
    warn: (m, d) => emit('warn', m, d),
    error: (m, d) => emit('error', m, d),
    child: (c) => createLogger(`${component}:${c}`, level),
  };
}

/** A logger that records lines in memory; used by tests. */
export function createMemoryLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const mk = (component: string): Logger => ({
    debug: (m) => lines.push(`debug [${component}] ${m}`),
    info: (m) => lines.push(`info [${component}] ${m}`),
    warn: (m) => lines.push(`warn [${component}] ${m}`),
    error: (m) => lines.push(`error [${component}] ${m}`),
    child: (c) => mk(`${component}:${c}`),
  });
  return Object.assign(mk('test'), { lines });
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, val) => (val instanceof Error ? { message: val.message } : val));
  } catch {
    return '[unserialisable]';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
