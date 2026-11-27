// Mail settings, notification settings, the test mail and the weekly mail (item 9).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { getMailConfig, saveMailConfig, sendMail, sendTestMail, type MailConfigInput } from '../../services/mail';
import { buildWeeklyReport, weeklySlot } from '../../services/notify';
import { getSetting, getState, setSetting } from '../../services/settings';
import { audit } from '../../lib/audit';
import { errorMessage } from '../../lib/log';
import { HttpError } from '../errors';

const mailBody = {
  type: 'object',
  additionalProperties: false,
  required: ['enabled', 'host', 'port', 'security', 'username', 'verifyTls', 'from', 'to', 'baseUrl'],
  properties: {
    enabled: { type: 'boolean' },
    host: { type: 'string', maxLength: 253 },
    port: { type: 'integer' },
    security: { type: 'string', enum: ['tls', 'starttls', 'none'] },
    username: { type: 'string', maxLength: 320 },
    password: { anyOf: [{ type: 'string', maxLength: 1000 }, { type: 'null' }] },
    verifyTls: { type: 'boolean' },
    from: { type: 'string', maxLength: 320 },
    to: { type: 'array', items: { type: 'string', maxLength: 320 }, maxItems: 20 },
    baseUrl: { type: 'string', maxLength: 500 },
  },
} as const;

interface NotifySettings {
  unreachableHours: number;
  weeklyDay: number;
  weeklyHour: number;
  immediateJobFailures: boolean;
  /** Item 54: last night's summary in the morning, only when something happened (off by default). */
  morningSummary?: boolean;
  morningHour?: number;
}

const notifyBody = {
  type: 'object',
  additionalProperties: false,
  required: ['unreachableHours', 'weeklyDay', 'weeklyHour', 'immediateJobFailures'],
  properties: {
    unreachableHours: { type: 'integer', minimum: 1, maximum: 168 },
    weeklyDay: { type: 'integer', minimum: 0, maximum: 6 },
    weeklyHour: { type: 'integer', minimum: 0, maximum: 23 },
    immediateJobFailures: { type: 'boolean' },
    morningSummary: { type: 'boolean' },
    morningHour: { type: 'integer', minimum: 0, maximum: 23 },
  },
} as const;

async function notifySettings(ctx: AppContext) {
  const s: NotifySettings = {
    unreachableHours: await getSetting(ctx, 'notify.unreachableHours'),
    weeklyDay: await getSetting(ctx, 'notify.weeklyDay'),
    weeklyHour: await getSetting(ctx, 'notify.weeklyHour'),
    immediateJobFailures: await getSetting(ctx, 'notify.immediateJobFailures'),
    morningSummary: await getSetting(ctx, 'notify.morningSummary'),
    morningHour: await getSetting(ctx, 'notify.morningHour'),
  };
  const last = weeklySlot(ctx.clock.now(), s.weeklyDay, s.weeklyHour);
  const next = new Date(last.getTime() + 7 * 86400_000);
  return { ...s, nextWeekly: next.toISOString(), lastWeeklySentAt: await getState<string>(ctx, 'notify.weeklySentAt') };
}

export async function notifyRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/settings/mail', async () => ({ mail: await getMailConfig(ctx) }));

  app.put<{ Body: MailConfigInput }>('/api/v1/settings/mail', { schema: { body: mailBody } }, async (req) => ({
    mail: await saveMailConfig(ctx, req.user!.id, req.body),
  }));

  /** Sends a test mail with the saved settings; the SMTP error comes back as the message. */
  app.post('/api/v1/settings/mail/test', async (req) => {
    try {
      const sent = await sendTestMail(ctx, req.user!.id);
      return { ok: true, response: sent.response };
    } catch (err) {
      throw new HttpError(400, errorMessage(err));
    }
  });

  app.get('/api/v1/settings/notify', async () => ({ notify: await notifySettings(ctx) }));

  app.put<{ Body: NotifySettings }>('/api/v1/settings/notify', { schema: { body: notifyBody } }, async (req) => {
    const uid = req.user!.id;
    await setSetting(ctx, uid, 'notify.unreachableHours', req.body.unreachableHours);
    await setSetting(ctx, uid, 'notify.weeklyDay', req.body.weeklyDay);
    await setSetting(ctx, uid, 'notify.weeklyHour', req.body.weeklyHour);
    await setSetting(ctx, uid, 'notify.immediateJobFailures', req.body.immediateJobFailures);
    if (req.body.morningSummary !== undefined) await setSetting(ctx, uid, 'notify.morningSummary', req.body.morningSummary);
    if (req.body.morningHour !== undefined) await setSetting(ctx, uid, 'notify.morningHour', req.body.morningHour);
    await audit(ctx, { userId: uid, action: 'settings.notify', subjectType: 'settings', details: { ...req.body } });
    return { notify: await notifySettings(ctx) };
  });

  /** The weekly mail as it would look now (the last seven days), without sending it. */
  app.get('/api/v1/notify/weekly-preview', async () => {
    const now = ctx.clock.now();
    return { report: await buildWeeklyReport(ctx, new Date(now.getTime() - 7 * 86400_000), now) };
  });

  /** Sends the weekly mail for the last seven days now (does not move the schedule). */
  app.post('/api/v1/notify/weekly-send', async (req) => {
    const now = ctx.clock.now();
    const report = await buildWeeklyReport(ctx, new Date(now.getTime() - 7 * 86400_000), now);
    try {
      const sent = await sendMail(ctx, { subject: report.subject, text: report.text }, { ignoreEnabled: true });
      await audit(ctx, { userId: req.user!.id, action: 'notify.weekly_send', subjectType: 'settings', details: { fine: report.fine } });
      return { ok: true, response: sent.response, fine: report.fine };
    } catch (err) {
      throw new HttpError(400, errorMessage(err));
    }
  });
}
