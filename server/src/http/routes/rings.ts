import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import {
  createRing, deleteRing, evaluateAll, listRings, releaseHold, setContainerExclusion, setContainerRings, setTargetExclusion,
  setTargetRing, updateRing, type RingInput,
} from '../../services/rings';
import { onboarding } from '../../services/onboarding';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;
const uuidOrNull = { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] } as const;

const ringBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 60 },
    description: { type: 'string', maxLength: 500 },
    delayDays: { type: 'integer' },
    deadlineDays: { type: 'integer' },
    mode: { type: 'string', enum: ['automatic', 'approve'] },
    fastKev: { type: 'boolean' },
    window: {
      type: 'object', required: ['days', 'start', 'durationMinutes'], additionalProperties: false,
      properties: {
        days: { type: 'array', items: { type: 'integer' }, maxItems: 7 },
        start: { type: 'string', maxLength: 5 },
        durationMinutes: { type: 'integer' },
      },
    },
    sortOrder: { type: 'integer' },
    zoneId: uuidOrNull,
  },
} as const;

export async function ringRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/rings', async () => ({ rings: await listRings(ctx) }));

  app.post<{ Body: RingInput }>('/api/v1/rings', {
    schema: { body: { ...ringBody, required: ['name', 'delayDays', 'deadlineDays', 'mode', 'window'] } },
  }, async (req) => ({ ring: await createRing(ctx, req.user!.id, req.body) }));

  app.patch<{ Params: { id: string }; Body: Partial<RingInput> }>('/api/v1/rings/:id', { schema: { params: idParam, body: ringBody } },
    async (req) => ({ ring: await updateRing(ctx, req.user!.id, req.params.id, req.body) }));

  app.delete<{ Params: { id: string } }>('/api/v1/rings/:id', { schema: { params: idParam } }, async (req) => {
    await deleteRing(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  app.put<{ Params: { id: string }; Body: { ringId: string | null } }>('/api/v1/targets/:id/ring', {
    schema: { params: idParam, body: { type: 'object', required: ['ringId'], properties: { ringId: uuidOrNull } } },
  }, async (req) => {
    await setTargetRing(ctx, req.user!.id, req.params.id, req.body.ringId);
    return { ok: true };
  });

  app.put<{ Params: { id: string }; Body: { excluded: boolean; reason?: string } }>('/api/v1/targets/:id/exclusion', {
    schema: {
      params: idParam,
      body: { type: 'object', required: ['excluded'], properties: { excluded: { type: 'boolean' }, reason: { type: 'string', maxLength: 1000 } } },
    },
  }, async (req) => {
    await setTargetExclusion(ctx, req.user!.id, req.params.id, req.body.excluded, req.body.reason);
    return { ok: true };
  });

  app.put<{ Body: { itemIds: string[]; ringId: string | null } }>('/api/v1/containers/ring', {
    schema: {
      body: {
        type: 'object', required: ['itemIds', 'ringId'],
        properties: { itemIds: { type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 500 }, ringId: uuidOrNull },
      },
    },
  }, async (req) => {
    await setContainerRings(ctx, req.user!.id, req.body.itemIds, req.body.ringId);
    return { ok: true };
  });

  app.put<{ Params: { id: string }; Body: { excluded: boolean; reason?: string } }>('/api/v1/containers/:id/exclusion', {
    schema: {
      params: idParam,
      body: { type: 'object', required: ['excluded'], properties: { excluded: { type: 'boolean' }, reason: { type: 'string', maxLength: 1000 } } },
    },
  }, async (req) => {
    await setContainerExclusion(ctx, req.user!.id, req.params.id, req.body.excluded, req.body.reason);
    return { ok: true };
  });

  app.get('/api/v1/policy', async () => ({ subjects: await evaluateAll(ctx) }));

  /** Offers an update that was held back after a rollback again (item 18b). */
  app.delete<{ Params: { id: string } }>('/api/v1/pending-updates/:id/hold', { schema: { params: idParam } }, async (req) => {
    await releaseHold(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  /** First-run guidance and the count of targets and containers without a ring (item 18). */
  app.get('/api/v1/onboarding', async () => onboarding(ctx));
}
