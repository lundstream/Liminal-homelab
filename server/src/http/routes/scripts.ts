// The script library (item 16.2). Versions are added, never edited.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { addScriptVersion, createScript, scriptViews, updateScriptInfo, type ScriptInput, type ScriptVersionInput } from '../../services/scripts';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

const param = {
  type: 'object', required: ['name'], additionalProperties: false,
  properties: {
    name: { type: 'string', maxLength: 40 }, description: { type: 'string', maxLength: 500 },
    default: { anyOf: [{ type: 'string', maxLength: 4000 }, { type: 'null' }] },
    secret: { type: 'boolean' }, required: { type: 'boolean' }, keepDefault: { type: 'boolean' },
  },
} as const;

const versionProps = {
  body: { type: 'string', maxLength: 300_000 },
  params: { type: 'array', items: param, maxItems: 30 },
  expectedExitCodes: { type: 'array', items: { type: 'integer' }, maxItems: 20 },
  timeoutSeconds: { type: 'integer' },
  note: { type: 'string', maxLength: 300 },
} as const;

export async function scriptRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Querystring: { archived?: string } }>('/api/v1/scripts', async (req) => ({
    scripts: await scriptViews(ctx, { includeArchived: req.query.archived === '1' }),
  }));

  app.post<{ Body: ScriptInput }>('/api/v1/scripts', {
    schema: {
      body: {
        type: 'object', required: ['name', 'language', 'body'], additionalProperties: false,
        properties: { name: { type: 'string', maxLength: 80 }, description: { type: 'string', maxLength: 2000 }, language: { type: 'string', enum: ['sh', 'powershell'] }, ...versionProps },
      },
    },
  }, async (req) => {
    const r = await createScript(ctx, req.user!.id, req.body);
    return { id: r.script.id, version: r.version.version };
  });

  app.post<{ Params: { id: string }; Body: ScriptVersionInput }>('/api/v1/scripts/:id/versions', {
    schema: { params: idParam, body: { type: 'object', required: ['body'], additionalProperties: false, properties: versionProps } },
  }, async (req) => {
    const v = await addScriptVersion(ctx, req.user!.id, req.params.id, req.body);
    return { id: req.params.id, version: v.version };
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; description?: string; archived?: boolean } }>('/api/v1/scripts/:id', {
    schema: {
      params: idParam,
      body: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', maxLength: 80 }, description: { type: 'string', maxLength: 2000 }, archived: { type: 'boolean' } } },
    },
  }, async (req) => {
    const s = await updateScriptInfo(ctx, req.user!.id, req.params.id, req.body);
    return { id: s.id };
  });
}
