import type { FastifyInstance } from 'fastify';
import { desc } from 'drizzle-orm';
import type { AppContext } from '../../context';
import { targets, trustedIdentities } from '../../db/schema';
import {
  createCredential, deleteCredential, listCredentials, updateCredential, type CredentialInput,
} from '../../services/credentials';
import {
  createTarget, deleteTarget, getTargetRow, testTarget, trustIdentity, updateTarget, type TargetInput,
} from '../../services/targets';
import { badRequest } from '../errors';
import { matchTargets } from '../../services/inventory';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

const targetSettingsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    apiPort: { type: 'integer', minimum: 1, maximum: 65535 },
    sshPort: { type: 'integer', minimum: 1, maximum: 65535 },
    dockerSocket: { type: 'string', maxLength: 200, pattern: '^/[A-Za-z0-9._/-]+$' },
    snapshotHostBeforeBatch: { type: 'boolean' },
    roles: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 10 },
  },
} as const;

export async function targetRoutes(app: FastifyInstance, ctx: AppContext) {
  // ---- credentials --------------------------------------------------------
  app.get('/api/credentials', async () => ({ credentials: await listCredentials(ctx) }));

  app.post<{ Body: CredentialInput }>('/api/credentials', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'kind', 'username'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          kind: { type: 'string', enum: ['ssh_key', 'proxmox_token'] },
          username: { type: 'string', minLength: 1, maxLength: 128 },
          privateKey: { type: 'string', maxLength: 20000 },
          passphrase: { type: 'string', maxLength: 1000 },
          generate: { type: 'boolean' },
          tokenSecret: { type: 'string', maxLength: 200 },
        },
      },
    },
  }, async (req) => ({ credential: await createCredential(ctx, req.user!.id, req.body) }));

  app.patch<{ Params: { id: string }; Body: Partial<CredentialInput> }>('/api/credentials/:id', {
    schema: {
      params: idParam,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          username: { type: 'string', minLength: 1, maxLength: 128 },
          privateKey: { type: 'string', maxLength: 20000 },
          passphrase: { type: 'string', maxLength: 1000 },
          generate: { type: 'boolean' },
          tokenSecret: { type: 'string', maxLength: 200 },
        },
      },
    },
  }, async (req) => ({ credential: await updateCredential(ctx, req.user!.id, req.params.id, req.body) }));

  app.delete<{ Params: { id: string } }>('/api/credentials/:id', { schema: { params: idParam } }, async (req) => {
    await deleteCredential(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  // ---- targets ------------------------------------------------------------
  app.get('/api/targets', async () => ({
    targets: await ctx.db.select().from(targets).orderBy(targets.kind, targets.name),
  }));

  app.get<{ Params: { id: string } }>('/api/targets/:id', { schema: { params: idParam } }, async (req) => ({
    target: await getTargetRow(ctx, req.params.id),
  }));

  app.post<{ Body: TargetInput }>('/api/targets', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'kind', 'address', 'credentialId'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          kind: { type: 'string', enum: ['proxmox', 'linux', 'windows', 'docker'] },
          address: { type: 'string', minLength: 1, maxLength: 253 },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          credentialId: { type: 'string', format: 'uuid' },
          sshCredentialId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
          settings: targetSettingsSchema,
        },
      },
    },
  }, async (req) => ({ target: await createTarget(ctx, req.user!.id, req.body) }));

  app.patch<{ Params: { id: string }; Body: Partial<TargetInput> }>('/api/targets/:id', {
    schema: {
      params: idParam,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          address: { type: 'string', minLength: 1, maxLength: 253 },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          credentialId: { type: 'string', format: 'uuid' },
          sshCredentialId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
          settings: targetSettingsSchema,
        },
      },
    },
  }, async (req) => ({ target: await updateTarget(ctx, req.user!.id, req.params.id, req.body) }));

  app.delete<{ Params: { id: string } }>('/api/targets/:id', { schema: { params: idParam } }, async (req) => {
    await deleteTarget(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/targets/:id/test', { schema: { params: idParam } }, async (req) => {
    const result = await testTarget(ctx, req.user!.id, req.params.id);
    // A successful test may report a host name that links the target to its guest.
    if (result.ok) await matchTargets(ctx);
    return { result, target: await getTargetRow(ctx, req.params.id) };
  });

  // ---- pinned identities --------------------------------------------------
  app.get('/api/trust', async () => ({
    identities: await ctx.db.select().from(trustedIdentities).orderBy(desc(trustedIdentities.trustedAt)),
  }));

  app.post<{ Body: { kind: 'ssh' | 'tls'; host: string; port: number; fingerprint: string } }>('/api/trust', {
    schema: {
      body: {
        type: 'object',
        required: ['kind', 'host', 'port', 'fingerprint'],
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['ssh', 'tls'] },
          host: { type: 'string', minLength: 1, maxLength: 253 },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          fingerprint: { type: 'string', minLength: 8, maxLength: 200 },
        },
      },
    },
  }, async (req) => {
    if (req.body.kind === 'ssh' && !req.body.fingerprint.startsWith('SHA256:')) throw badRequest('SSH fingerprints start with SHA256:');
    await trustIdentity(ctx, req.user!.id, req.body);
    return { ok: true };
  });
}
