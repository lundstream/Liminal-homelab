import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import {
  acknowledgeFinding, findingCounts, listFindings, scanImages, unacknowledgeFinding, type FindingView,
} from '../../services/findings';
import { audit } from '../../lib/audit';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function findingRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Querystring: { view?: FindingView; targetId?: string } }>('/api/v1/findings', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: ['open', 'acknowledged', 'resolved', 'all'] },
          targetId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req) => ({
    findings: await listFindings(ctx, req.query.view ?? 'open', { targetId: req.query.targetId }),
    counts: await findingCounts(ctx),
  }));

  app.post<{ Params: { id: string }; Body: { reason: string; reviewAt?: string | null } }>('/api/v1/findings/:id/acknowledge', {
    schema: {
      params: idParam,
      body: {
        type: 'object', required: ['reason'], additionalProperties: false,
        properties: { reason: { type: 'string', maxLength: 2000 }, reviewAt: { anyOf: [{ type: 'string', maxLength: 40 }, { type: 'null' }] } },
      },
    },
  }, async (req) => {
    await acknowledgeFinding(ctx, req.user!.id, req.params.id, req.body);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/v1/findings/:id/unacknowledge', { schema: { params: idParam } }, async (req) => {
    await unacknowledgeFinding(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  app.post('/api/v1/findings/scan', async (req) => {
    const summary = await scanImages(ctx, { maxAgeHours: 0 });
    await audit(ctx, { userId: req.user!.id, action: 'findings.scan', details: { ...summary } });
    return { summary };
  });
}
