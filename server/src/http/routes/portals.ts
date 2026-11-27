// Item 41: Portals. Links only: the server stores and checks them, and never fetches one.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { badRequest } from '../errors';
import { addPortal, portals, PortalError, removePortal, setShowOnWall, updatePortal, type PortalInput } from '../../services/portals';

const body = {
  type: 'object', required: ['name', 'url'], additionalProperties: false,
  properties: { group: { type: 'string', maxLength: 100 }, name: { type: 'string', maxLength: 200 }, url: { type: 'string', maxLength: 600 }, note: { type: 'string', maxLength: 400 } },
} as const;
const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function portalRoutes(app: FastifyInstance, ctx: AppContext) {
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PortalError) throw badRequest(err.message);
      throw err;
    }
  };
  app.get('/api/v1/portals', async () => portals(ctx));
  app.post<{ Body: PortalInput }>('/api/v1/portals', { schema: { body } }, async (req) => guard(async () => ({ portal: await addPortal(ctx, req.user!.id, req.body) })));
  app.put<{ Params: { id: string }; Body: PortalInput }>('/api/v1/portals/:id', { schema: { params: idParam, body } }, async (req) => guard(async () => ({ portal: await updatePortal(ctx, req.user!.id, req.params.id, req.body) })));
  app.delete<{ Params: { id: string } }>('/api/v1/portals/:id', { schema: { params: idParam } }, async (req) => guard(async () => {
    await removePortal(ctx, req.user!.id, req.params.id);
    return { ok: true };
  }));
  app.put<{ Body: { show: boolean } }>('/api/v1/portals-wall', {
    schema: { body: { type: 'object', required: ['show'], additionalProperties: false, properties: { show: { type: 'boolean' } } } },
  }, async (req) => {
    await setShowOnWall(ctx, req.user!.id, req.body.show);
    return { wall: req.body.show };
  });
}
