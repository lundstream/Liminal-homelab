// Item 50: Settings, Certificates: every certificate the app watches, the owner's number of days, the
// addresses added by hand, and Check now. None of these is on the demo's allow-list: adding an address
// would reach outside the pretend home (D-206).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { badRequest } from '../errors';
import {
  addManualCertificate, CertificateError, certificateKey, certificateOverview, checkCertificates, removeManualCertificate, setWarnDays,
} from '../../services/certificates';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

async function owned<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CertificateError) throw badRequest(err.message);
    throw err;
  }
}

export async function certificateRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/certificates', async () => certificateOverview(ctx));

  app.put<{ Body: { warnDays: number } }>('/api/v1/certificates/settings', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['warnDays'], properties: { warnDays: { type: 'integer' } } } },
  }, async (req) => owned(async () => {
    await setWarnDays(ctx, req.user!.id, req.body.warnDays);
    return certificateOverview(ctx);
  }));

  /** An address added by hand, read at once (only that one: the others keep their last check). */
  app.post<{ Body: { host: string; port: number; label?: string } }>('/api/v1/certificates/manual', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['host', 'port'],
        properties: { host: { type: 'string', maxLength: 300 }, port: { type: 'integer' }, label: { type: 'string', maxLength: 200 } },
      },
    },
  }, async (req) => owned(async () => {
    const m = await addManualCertificate(ctx, req.user!.id, req.body);
    await checkCertificates(ctx, { only: certificateKey(m.host, m.port) });
    return certificateOverview(ctx);
  }));

  app.delete<{ Params: { id: string } }>('/api/v1/certificates/manual/:id', { schema: { params: idParam } }, async (req) => owned(async () => {
    await removeManualCertificate(ctx, req.user!.id, req.params.id);
    return certificateOverview(ctx);
  }));

  app.post('/api/v1/certificates/check', async () => {
    await checkCertificates(ctx);
    return certificateOverview(ctx);
  });
}
