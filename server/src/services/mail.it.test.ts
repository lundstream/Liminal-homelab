// Integration test of real SMTP (item 9) against the dev mailpit container:
// STARTTLS with a self-signed certificate, AUTH, and the owner-facing error text
// for the usual mistakes. Also the whole path from an event to a delivered mail.
// Skipped unless LIMINAL_IT_SMTP=1 (docker compose -f docker-compose.dev.yml --profile mail up -d).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { smtpTransport, SmtpError, type SmtpSettings } from '../lib/smtp';
import { createTestContext } from '../test/helpers';
import { seedUser } from '../test/fixtures';
import type { AppContext } from '../context';
import { emitEvent } from '../jobs/engine';
import { saveMailConfig } from './mail';
import { sendPendingMail } from './notify';

const enabled = process.env.LIMINAL_IT_SMTP === '1';
const skip = !enabled && 'set LIMINAL_IT_SMTP=1 and start mailpit (compose profile "mail")';
const API = 'http://127.0.0.1:8025/api/v1';
const GOOD: SmtpSettings = { host: '127.0.0.1', port: 1025, security: 'starttls', username: 'homelab', password: 'dev-smtp-password', verifyTls: false };

interface MailpitSummary { ID: string; Subject: string }
interface MailpitMessage { Subject: string; Text: string; From: { Address: string }; To: Array<{ Address: string }>; Headers?: unknown }

async function findBySubject(subject: string): Promise<MailpitMessage> {
  for (let i = 0; i < 20; i++) {
    const list = (await (await fetch(`${API}/messages?limit=50`)).json()) as { messages: MailpitSummary[] };
    const hit = list.messages.find((m) => m.Subject === subject);
    if (hit) return (await (await fetch(`${API}/message/${hit.ID}`)).json()) as MailpitMessage;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no message with subject ${subject}`);
}

const send = (smtp: SmtpSettings, subject: string) =>
  smtpTransport.send(smtp, { from: 'homelab@lab.test', to: ['owner@lab.test'], subject, text: `Body of ${subject}` });

const rejectsWith = async (smtp: SmtpSettings, pattern: RegExp) => {
  await assert.rejects(send(smtp, `fail ${crypto.randomUUID()}`), (err: Error) => {
    assert.ok(err instanceof SmtpError, `not an SmtpError: ${err.message}`);
    assert.match(err.message, pattern);
    assert.equal(err.message.includes('dev-smtp-password'), false);
    return true;
  });
};

test('real SMTP: STARTTLS and AUTH deliver the mail', { skip }, async () => {
  const subject = `starttls ${crypto.randomUUID()}`;
  const sent = await send(GOOD, subject);
  assert.match(sent.response, /^250/);
  const m = await findBySubject(subject);
  assert.equal(m.From.Address, 'homelab@lab.test');
  assert.deepEqual(m.To.map((t) => t.Address), ['owner@lab.test']);
  assert.match(m.Text, /Body of starttls/);
});

test('real SMTP: the usual mistakes come back as sentences', { skip }, async () => {
  // A self-signed certificate with verification on.
  await rejectsWith({ ...GOOD, verifyTls: true }, /TLS certificate of 127\.0\.0\.1:1025 could not be verified/);
  // Wrong password.
  await rejectsWith({ ...GOOD, password: 'wrong' }, /rejected the user name or password/);
  // Implicit TLS on a STARTTLS port.
  await rejectsWith({ ...GOOD, security: 'tls' }, /^TLS failed at 127\.0\.0\.1:1025 \(wrong version number\)\. The security setting probably does not match the port/);
  // Nothing listening.
  await rejectsWith({ ...GOOD, port: 1026 }, /Connection refused at 127\.0\.0\.1:1026/);
});

test('real SMTP: an event becomes a delivered mail with the sealed password', { skip, timeout: 60_000 }, async () => {
  const ctx = await createTestContext();
  try {
    (ctx as AppContext).mailer = smtpTransport;
    const userId = await seedUser(ctx);
    await saveMailConfig(ctx, userId, {
      enabled: true, host: '127.0.0.1', port: 1025, security: 'starttls', username: 'homelab', password: 'dev-smtp-password',
      verifyTls: false, from: 'Homelab <homelab@lab.test>', to: ['owner@lab.test'], baseUrl: 'http://homelab.lan:3400',
    });
    const marker = crypto.randomUUID().slice(0, 8);
    await emitEvent(ctx, { type: 'rollback_performed', severity: 'critical', title: `web-${marker}: update rolled back`, body: 'The health check failed after updating. password=hunter2hunter2' });
    const s = await sendPendingMail(ctx);
    assert.equal(s.sent, 1, JSON.stringify(s));
    const subject = (await (await fetch(`${API}/messages?limit=50`)).json() as { messages: MailpitSummary[] }).messages.find((m) => m.Subject.includes(marker))?.Subject;
    assert.ok(subject, 'delivered');
    assert.match(subject!, /^\[\S+\] web-\w+: update rolled back$/);
    const m = await findBySubject(subject!);
    assert.match(m.Text, /The health check failed after updating/);
    assert.equal(m.Text.includes('hunter2hunter2'), false);
    assert.match(m.Text, /http:\/\/homelab\.lan:3400\/settings/);
    console.log(`  delivered: ${subject}`);
  } finally {
    await ctx.close();
  }
});
