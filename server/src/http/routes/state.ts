import { computeStatus } from '../../services/status';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { collectNow, openUpdates, stateSummaries } from '../../services/state';
import { getTargetRow } from '../../services/targets';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function stateRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/state', async () => ({ states: await stateSummaries(ctx) }));

  /** The overview's verdict: on plan, or what needs attention (item 11). */
  app.get('/api/v1/status', async () => ({ status: await computeStatus(ctx) }));

  app.get<{ Params: { id: string } }>('/api/v1/targets/:id/updates', { schema: { params: idParam } }, async (req) => {
    await getTargetRow(ctx, req.params.id);
    return { updates: await openUpdates(ctx, req.params.id) };
  });

  app.post<{ Params: { id: string } }>('/api/v1/targets/:id/collect', { schema: { params: idParam } }, async (req) => ({
    result: await collectNow(ctx, req.user!.id, req.params.id),
  }));
}
