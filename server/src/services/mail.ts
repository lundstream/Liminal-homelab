// Mail settings and sending (item 9). The SMTP password is sealed with the app's
// secret key (bound to this settings row) and never leaves the server: the API
// only says whether one is set.
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { settings } from '../db/schema';
import { audit } from '../lib/audit';
import { headerSafe, type SentMail, type SmtpSecurity, type SmtpSettings } from '../lib/smtp';
import { redactSecrets } from '../lib/redact';
import { badRequest } from '../http/errors';
import { BRAND } from '../brand';

const KEY = 'mail.smtp';
const SEAL_CONTEXT = `setting:${KEY}`;

interface StoredMailConfig {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  /** Sealed; null = no password. */
  password: string | null;
  verifyTls: boolean;
  from: string;
  to: string[];
  /** How the owner reaches the app, for links in mails ("" = no links). */
  baseUrl: string;
}

/** What the API returns: everything except the password. */
export interface MailConfig extends Omit<StoredMailConfig, 'password'> {
  passwordSet: boolean;
  configured: boolean;
}

export interface MailConfigInput {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  /** undefined = keep the stored one; '' or null = remove it. */
  password?: string | null;
  verifyTls: boolean;
  from: string;
  to: string[];
  baseUrl: string;
}

const EMPTY: StoredMailConfig = {
  enabled: false, host: '', port: 587, security: 'starttls', username: '', password: null, verifyTls: true,
  from: '', to: [], baseUrl: '',
};

// Deliberately simple: one @, no spaces or angle brackets, a dot in the domain or a single LAN host name.
const ADDRESS = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+$/;

async function readStored(ctx: Pick<AppContext, 'db'>): Promise<StoredMailConfig> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, KEY));
  return { ...EMPTY, ...((row?.value as Partial<StoredMailConfig> | undefined) ?? {}) };
}

const isConfigured = (c: StoredMailConfig) => !!(c.host && c.port && c.from && c.to.length);

export async function getMailConfig(ctx: Pick<AppContext, 'db'>): Promise<MailConfig> {
  const { password, ...rest } = await readStored(ctx);
  return { ...rest, passwordSet: !!password, configured: isConfigured({ ...rest, password }) };
}

export async function saveMailConfig(ctx: AppContext, userId: string, input: MailConfigInput): Promise<MailConfig> {
  const host = input.host.trim();
  const from = headerSafe(input.from);
  const to = [...new Set(input.to.map((a) => a.trim()).filter(Boolean))];
  if (input.enabled || host) {
    if (!host || /\s/.test(host)) throw badRequest('Enter the SMTP server host name or address');
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw badRequest('The port must be between 1 and 65535');
    if (!ADDRESS.test(from.replace(/^.*<([^>]+)>\s*$/, '$1'))) throw badRequest('The sender must be an address like homelab@example.com');
    if (!to.length) throw badRequest('Add at least one recipient');
    const bad = to.find((a) => !ADDRESS.test(a));
    if (bad) throw badRequest(`Not an address: ${bad}`);
  }
  let baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
  if (baseUrl) {
    try {
      const u = new URL(baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
      baseUrl = `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
      throw badRequest('The app address must be a URL like http://homelab.lan:3400');
    }
  }
  const prev = await readStored(ctx);
  const password = input.password === undefined ? prev.password
    : input.password ? ctx.box.seal(input.password, SEAL_CONTEXT) : null;
  const stored: StoredMailConfig = {
    enabled: input.enabled, host, port: input.port, security: input.security, username: input.username.trim(),
    password, verifyTls: input.verifyTls, from, to, baseUrl,
  };
  await ctx.db.insert(settings).values({ key: KEY, value: stored, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: stored, updatedBy: userId, updatedAt: ctx.clock.now() } });
  await audit(ctx, {
    userId, action: 'settings.mail', subjectType: 'settings', subjectId: null,
    details: { enabled: stored.enabled, host, port: stored.port, security: stored.security, username: stored.username, from, to, verifyTls: stored.verifyTls, passwordChanged: input.password !== undefined },
  });
  return getMailConfig(ctx);
}

/** The full settings for sending, password opened. Null when mail is not set up or turned off. */
async function sendingConfig(ctx: AppContext, opts: { ignoreEnabled?: boolean } = {}) {
  const c = await readStored(ctx);
  if (!isConfigured(c) || (!c.enabled && !opts.ignoreEnabled)) return null;
  const smtp: SmtpSettings = {
    host: c.host, port: c.port, security: c.security, username: c.username,
    password: c.password ? ctx.box.open(c.password, SEAL_CONTEXT) : null, verifyTls: c.verifyTls,
  };
  return { smtp, from: c.from, to: c.to, baseUrl: c.baseUrl };
}

export async function mailReady(ctx: AppContext): Promise<boolean> {
  return (await sendingConfig(ctx)) !== null;
}

export async function mailBaseUrl(ctx: Pick<AppContext, 'db'>): Promise<string> {
  return (await readStored(ctx)).baseUrl;
}

/** Subjects start with the product's short name, so filters can sort them. */
export const subjectLine = (s: string) => headerSafe(`[${BRAND.shortName}] ${s}`).slice(0, 200);

/** Sends one mail to the configured recipients. Throws SmtpError on failure, or when mail is off. */
export async function sendMail(ctx: AppContext, mail: { subject: string; text: string }, opts: { ignoreEnabled?: boolean } = {}): Promise<SentMail> {
  const c = await sendingConfig(ctx, opts);
  if (!c) throw new Error('Mail is not set up or turned off (Settings, Mail)');
  // Bodies quote job errors and target output: secrets never go out by mail.
  return ctx.mailer.send(c.smtp, { from: c.from, to: c.to, subject: subjectLine(mail.subject), text: redactSecrets(mail.text) });
}

/** The test mail from the settings page; works while sending is still turned off. */
export async function sendTestMail(ctx: AppContext, userId: string): Promise<SentMail> {
  const base = await mailBaseUrl(ctx);
  const sent = await sendMail(ctx, {
    subject: 'Test mail',
    text: [
      `This is a test mail from ${BRAND.name}.`,
      '',
      'If you can read it, mail works. Rollbacks, jobs stopped without a safety net, approvals,',
      'unreachable targets and missed deadlines are mailed right away; a summary comes once a week.',
      base ? `\nOpen the app: ${base}/` : '',
    ].join('\n'),
  }, { ignoreEnabled: true });
  await audit(ctx, { userId, action: 'settings.mail_test', subjectType: 'settings', subjectId: null, details: { response: sent.response } });
  return sent;
}
