// Item 42: notification channels next to mail (ntfy, Discord). The address is sealed and never
// returned; only its origin is shown.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { badRequest } from '../errors';
import { addChannel, ChannelError, channelDeliveries, listChannels, removeChannel, setChannelEnabled, testChannel, type ChannelKind } from '../../services/channels';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function channelRoutes(app: FastifyInstance, ctx: AppContext) {
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ChannelError) throw badRequest(err.message);
      throw err;
    }
  };
  app.get('/api/v1/channels', async () => ({ channels: await listChannels(ctx), deliveries: await channelDeliveries(ctx) }));
  app.post<{ Body: { kind: ChannelKind; name: string; url: string; token?: string | null } }>('/api/v1/channels', {
    schema: {
      body: {
        type: 'object', required: ['kind', 'name', 'url'], additionalProperties: false,
        properties: { kind: { type: 'string', enum: ['ntfy', 'discord'] }, name: { type: 'string', maxLength: 100 }, url: { type: 'string', maxLength: 600 }, token: { type: ['string', 'null'], maxLength: 300 } },
      },
    },
  }, async (req) => guard(async () => ({ channel: await addChannel(ctx, req.user!.id, req.body) })));
  app.put<{ Params: { id: string }; Body: { enabled: boolean } }>('/api/v1/channels/:id', {
    schema: { params: idParam, body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } } },
  }, async (req) => guard(async () => ({ channel: await setChannelEnabled(ctx, req.user!.id, req.params.id, req.body.enabled) })));
  app.delete<{ Params: { id: string } }>('/api/v1/channels/:id', { schema: { params: idParam } }, async (req) => guard(async () => {
    await removeChannel(ctx, req.user!.id, req.params.id);
    return { ok: true };
  }));
  app.post<{ Params: { id: string } }>('/api/v1/channels/:id/test', { schema: { params: idParam } }, async (req) => guard(async () => {
    try {
      await testChannel(ctx, req.user!.id, req.params.id);
    } catch (err) {
      if (err instanceof ChannelError) throw err;
      throw badRequest((err as Error).message);
    }
    return { ok: true };
  }));
}
