// Item 56: the app updates itself (docs/self-update.md). Starting it and confirming the address need the second factor
// again when one is on (auth/step-up.ts); none of these is on the demo's allow-list.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { confirmRemote, locateSelf, requestCheck, selfUpdateView, startSelfUpdate } from '../../services/self-update';

export async function selfUpdateRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/self/update', async () => ({ update: await selfUpdateView(ctx) }));

  app.post('/api/v1/self/update/locate', async (req) => {
    await locateSelf(ctx, req.user!.id);
    return { update: await selfUpdateView(ctx) };
  });

  app.put<{ Body: { remote: string | null } }>('/api/v1/self/update/remote', {
    schema: { body: { type: 'object', required: ['remote'], additionalProperties: false, properties: { remote: { anyOf: [{ type: 'string', maxLength: 300 }, { type: 'null' }] } } } },
  }, async (req) => {
    await confirmRemote(ctx, req.user!.id, req.body.remote);
    return { update: await selfUpdateView(ctx) };
  });

  app.post('/api/v1/self/update/check', async (req) => {
    await requestCheck(ctx, req.user!.id);
    return { update: await selfUpdateView(ctx) };
  });

  app.post<{ Body: { tag: string; commit: string } }>('/api/v1/self/update', {
    schema: { body: { type: 'object', required: ['tag', 'commit'], additionalProperties: false, properties: { tag: { type: 'string', maxLength: 20 }, commit: { type: 'string', maxLength: 40 } } } },
  }, async (req) => {
    const job = await startSelfUpdate(ctx, req.user!.id, req.body);
    return { jobId: job.id };
  });
}
