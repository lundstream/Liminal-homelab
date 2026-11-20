// Managing modules (item 15): list them with their manifests, enable or disable
// them (applies at the next start), set the endpoints a module may call, and
// restart the app in production so a change applies.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { deleteEndpoint, listEndpoints, saveEndpoint, setModuleEnabled } from '../../modules/host';
import { ModuleRequestError } from '../../modules/api';
import { audit } from '../../lib/audit';
import { HttpError, notFound } from '../errors';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,30}$' } } } as const;
const endpointParams = {
  type: 'object', required: ['id', 'name'],
  properties: { id: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,30}$' }, name: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,40}$' } },
} as const;

export async function moduleRoutes(app: FastifyInstance, ctx: AppContext) {
  const known = async (id: string) => {
    const info = (await ctx.modules.info()).find((m) => m.manifest.id === id);
    if (!info) throw notFound('No such module');
    return info;
  };

  app.get('/api/v1/modules', async () => {
    const list = await ctx.modules.info();
    return {
      modules: list.map((m) => ({ ...m, restartNeeded: m.enabled !== m.active && !m.problem })),
      canRestart: ctx.cfg.env === 'production',
    };
  });

  app.put<{ Params: { id: string }; Body: { enabled: boolean } }>('/api/v1/modules/:id/enabled', {
    schema: { params: idParam, body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } } },
  }, async (req) => {
    const info = await known(req.params.id);
    if (info.problem && req.body.enabled) throw new HttpError(409, `This module cannot be loaded: ${info.problem}`);
    await setModuleEnabled(ctx, req.user!.id, req.params.id, req.body.enabled);
    return { restartNeeded: req.body.enabled !== info.active };
  });

  app.get<{ Params: { id: string } }>('/api/v1/modules/:id/endpoints', { schema: { params: idParam } }, async (req) => {
    await known(req.params.id);
    return { endpoints: await listEndpoints(ctx, req.params.id) };
  });

  app.put<{ Params: { id: string; name: string }; Body: { url: string; secret?: string | null } }>('/api/v1/modules/:id/endpoints/:name', {
    schema: {
      params: endpointParams,
      body: { type: 'object', required: ['url'], additionalProperties: false, properties: { url: { type: 'string', maxLength: 500 }, secret: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }] } } },
    },
  }, async (req) => {
    await known(req.params.id);
    try {
      return { endpoint: await saveEndpoint(ctx, req.user!.id, req.params.id, req.params.name, req.body) };
    } catch (err) {
      if (err instanceof ModuleRequestError) throw new HttpError(err.status, err.message);
      throw err;
    }
  });

  app.delete<{ Params: { id: string; name: string } }>('/api/v1/modules/:id/endpoints/:name', { schema: { params: endpointParams } }, async (req) => {
    await known(req.params.id);
    await deleteEndpoint(ctx, req.user!.id, req.params.id, req.params.name);
    return { ok: true };
  });

  /**
   * Production only: the process exits and Docker starts it again (restart policy
   * "unless-stopped"). Jobs in progress resume at their step after the restart.
   */
  app.post('/api/v1/system/restart', async (req, reply) => {
    if (ctx.cfg.env !== 'production') throw new HttpError(409, 'Restart the app yourself here (only the production container restarts itself)');
    await audit(ctx, { userId: req.user!.id, action: 'system.restart', subjectType: 'system', ip: req.ip });
    ctx.log.warn('restart requested by the owner');
    reply.send({ ok: true });
    setTimeout(() => process.kill(process.pid, 'SIGTERM'), 500).unref();
    return reply;
  });
}
