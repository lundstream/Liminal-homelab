// Item 53: a machine's own page, and the search that opens from any page.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { machinePage } from '../../services/machine-page';
import { search } from '../../services/search';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function machineRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Params: { id: string } }>('/api/v1/machines/:id', { schema: { params: idParam } }, async (req) => machinePage(ctx, req.params.id));

  app.get<{ Querystring: { q: string } }>('/api/v1/search', {
    schema: { querystring: { type: 'object', required: ['q'], properties: { q: { type: 'string', minLength: 1, maxLength: 100 } } } },
  }, async (req) => search(ctx, req.query.q));
}
