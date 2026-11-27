// Item 49: what is installed where (the Installed page). Read only: everything here comes from the
// lists the state collection already brought back; nothing is asked of a machine.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { getTargetRow } from '../../services/targets';
import { installedChangeList, installedDiffering, installedOverview, installedPackageDetail, machineInstalled, searchInstalled } from '../../services/installed';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;
const text = (max: number) => ({ type: 'string', maxLength: max }) as const;

export async function installedRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Every machine's list: where it comes from, when it was read, and what changed outside the app. */
  app.get('/api/v1/installed', async () => installedOverview(ctx));

  /** Where a program or package is installed, and in which version. */
  app.get<{ Querystring: { q: string; limit?: number } }>('/api/v1/installed/search', {
    schema: { querystring: { type: 'object', required: ['q'], properties: { q: text(200), limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  }, async (req) => searchInstalled(ctx, req.query.q, req.query.limit ?? 40));

  /** One name on every machine: versions side by side, its pending update and the CVEs that fixes, its changes. */
  app.get<{ Querystring: { name: string } }>('/api/v1/installed/package', {
    schema: { querystring: { type: 'object', required: ['name'], properties: { name: text(300) } } },
  }, async (req) => installedPackageDetail(ctx, req.query.name));

  /** Names whose machines do not all have the same version. */
  app.get<{ Querystring: { q?: string; limit?: number } }>('/api/v1/installed/differ', {
    schema: { querystring: { type: 'object', properties: { q: text(200), limit: { type: 'integer', minimum: 1, maximum: 500 } } } },
  }, async (req) => installedDiffering(ctx, { q: req.query.q, limit: req.query.limit }));

  /** Changes between collections; `outside=true` only those no job of the app explains, `last=true` only each machine's last collection. */
  app.get<{ Querystring: { outside?: boolean; last?: boolean; days?: number; targetId?: string; name?: string; limit?: number } }>('/api/v1/installed/changes', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          outside: { type: 'boolean' }, last: { type: 'boolean' }, days: { type: 'integer', minimum: 1, maximum: 400 },
          targetId: { type: 'string', format: 'uuid' }, name: text(300), limit: { type: 'integer', minimum: 1, maximum: 2000 },
        },
      },
    },
  }, async (req) => installedChangeList(ctx, req.query));

  /** One machine's whole list, each package with its pending update where one waits. */
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>('/api/v1/targets/:id/installed', {
    schema: { params: idParam, querystring: { type: 'object', properties: { q: text(200) } } },
  }, async (req) => {
    const t = await getTargetRow(ctx, req.params.id);
    return { target: { id: t.id, name: t.name, kind: t.kind }, ...(await machineInstalled(ctx, t.id, req.query.q)) };
  });
}
