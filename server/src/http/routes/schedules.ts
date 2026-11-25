// Schedules (item 16.1): list, preview, create, edit, pause, run now, history.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import {
  createSchedule, deleteSchedule, getSchedule, listScheduleViews, previewSchedule, runScheduleNow, scheduleHistory,
  scheduleView, setSchedulePaused, updateSchedule, workCatalog, type ScheduleInput,
} from '../../services/schedules';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

const what = {
  type: 'object', required: ['kind', 'itemId', 'version'], additionalProperties: false,
  properties: {
    kind: { type: 'string', maxLength: 80 }, itemId: { type: 'string', maxLength: 200 }, version: { type: 'integer', minimum: 1 },
    op: { type: 'string', enum: ['run', 'install', 'uninstall'] },
    params: { type: 'object', additionalProperties: { type: 'string', maxLength: 4000 } },
  },
} as const;

const targeting = {
  type: 'object', required: ['kind'],
  properties: {
    kind: { type: 'string', enum: ['targets', 'ring', 'tag', 'zone', 'os'] },
    ids: { type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 500 },
    ringId: { type: 'string', format: 'uuid' }, zoneId: { type: 'string', format: 'uuid' },
    tag: { type: 'string', maxLength: 100 }, os: { type: 'string', enum: ['linux', 'windows'] },
  },
} as const;

const timing = {
  type: 'object', required: ['kind'],
  properties: {
    kind: { type: 'string', enum: ['manual', 'once', 'daily', 'weekly', 'monthly', 'cron', 'window'] },
    at: { type: 'string', maxLength: 40 }, time: { type: 'string', maxLength: 10 },
    days: { type: 'array', items: { type: 'integer' }, maxItems: 7 },
    day: { anyOf: [{ type: 'integer' }, { type: 'string', enum: ['last'] }] },
    expr: { type: 'string', maxLength: 200 },
  },
} as const;

const scheduleBody = {
  type: 'object', required: ['name', 'what', 'targeting', 'timing', 'confirmedTargetIds'], additionalProperties: false,
  properties: {
    name: { type: 'string', maxLength: 120 }, description: { type: 'string', maxLength: 2000 },
    what, targeting, timing,
    safetyNet: { type: 'boolean' }, allowWithoutSnapshot: { type: 'boolean' },
    missedPolicy: { type: 'string', enum: ['skip', 'run_once'] },
    confirmedTargetIds: { type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 1000 },
    secrets: { type: 'object', additionalProperties: { anyOf: [{ type: 'string', maxLength: 4000 }, { type: 'null' }] } },
  },
} as const;

export async function scheduleRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/schedules', async () => ({ schedules: await listScheduleViews(ctx), timeZone: ctx.cfg.timeZone }));

  app.get('/api/v1/work', async () => ({ kinds: await workCatalog(ctx), timeZone: ctx.cfg.timeZone }));

  app.post<{ Body: Pick<ScheduleInput, 'what' | 'targeting' | 'timing'> }>('/api/v1/schedules/preview', {
    schema: { body: { type: 'object', required: ['what', 'targeting', 'timing'], properties: { what, targeting, timing } } },
  }, async (req) => previewSchedule(ctx, req.body));

  app.get<{ Params: { id: string } }>('/api/v1/schedules/:id', { schema: { params: idParam } }, async (req) => {
    const s = await getSchedule(ctx, req.params.id);
    return { schedule: await scheduleView(ctx, s), history: await scheduleHistory(ctx, s.id) };
  });

  app.post<{ Body: ScheduleInput }>('/api/v1/schedules', { schema: { body: scheduleBody } }, async (req) => {
    const s = await createSchedule(ctx, req.user!.id, req.body);
    return { schedule: await scheduleView(ctx, s) };
  });

  app.put<{ Params: { id: string }; Body: ScheduleInput }>('/api/v1/schedules/:id', { schema: { params: idParam, body: scheduleBody } }, async (req) => {
    const s = await updateSchedule(ctx, req.user!.id, req.params.id, req.body);
    return { schedule: await scheduleView(ctx, s) };
  });

  app.post<{ Params: { id: string } }>('/api/v1/schedules/:id/pause', { schema: { params: idParam } }, async (req) => ({
    schedule: await scheduleView(ctx, await setSchedulePaused(ctx, req.user!.id, req.params.id, true)),
  }));

  app.post<{ Params: { id: string } }>('/api/v1/schedules/:id/resume', { schema: { params: idParam } }, async (req) => ({
    schedule: await scheduleView(ctx, await setSchedulePaused(ctx, req.user!.id, req.params.id, false)),
  }));

  app.post<{ Params: { id: string } }>('/api/v1/schedules/:id/run', { schema: { params: idParam } }, async (req) => {
    const r = await runScheduleNow(ctx, req.user!.id, req.params.id);
    return { run: { id: r.run.id, summary: r.run.summary }, jobs: r.jobs.map((j) => ({ id: j.id, targetId: j.targetId, dryRun: j.dryRun, status: j.status })) };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/schedules/:id', { schema: { params: idParam } }, async (req) => {
    await deleteSchedule(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });
}
