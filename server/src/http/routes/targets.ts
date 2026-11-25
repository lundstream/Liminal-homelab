import type { FastifyInstance } from 'fastify';
import { desc } from 'drizzle-orm';
import type { AppContext } from '../../context';
import { targets, trustedIdentities } from '../../db/schema';
import {
  createCredential, deleteCredential, listCredentials, moveCredential, updateCredential, type CredentialInput,
} from '../../services/credentials';
import {
  createTarget, deleteTarget, getTargetRow, testTarget, updateTarget, type TargetInput,
} from '../../services/targets';
import { trustIdentity } from '../../services/trust';
import { createZone, deleteZone, listZones, moveTarget, updateZone, type ZoneInput } from '../../services/zones';
import { badRequest } from '../errors';
import { discoverForUnlinked, discoverIfNew, matchTargets } from '../../services/inventory';
import { preflightTarget } from '../../services/preflight';

const uuidOrNull = { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] } as const;

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

const targetSettingsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    apiPort: { type: 'integer', minimum: 1, maximum: 65535 },
    sshPort: { type: 'integer', minimum: 1, maximum: 65535 },
    dockerSocket: { type: 'string', maxLength: 200, pattern: '^/[A-Za-z0-9._/-]+$' },
    snapshotHostBeforeBatch: { type: 'boolean' },
    newContainerRingId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
    roles: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 10 },
    // Item 16.1: the owner's tags, for schedules ("web", "lab-2").
    tags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40, pattern: '^[A-Za-z0-9._-]+$' }, maxItems: 20 },
  },
} as const;

export async function targetRoutes(app: FastifyInstance, ctx: AppContext) {
  // ---- zones (item 17) ----------------------------------------------------
  const zoneBody = {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 60 },
      description: { type: 'string', maxLength: 500 },
      tier: { anyOf: [{ type: 'string', maxLength: 20 }, { type: 'null' }] },
    },
  } as const;

  app.get('/api/v1/zones', async () => ({ zones: await listZones(ctx) }));

  app.post<{ Body: ZoneInput }>('/api/v1/zones', { schema: { body: { ...zoneBody, required: ['name'] } } },
    async (req) => ({ zone: await createZone(ctx, req.user!.id, req.body) }));

  app.patch<{ Params: { id: string }; Body: Partial<ZoneInput> }>('/api/v1/zones/:id', { schema: { params: idParam, body: zoneBody } },
    async (req) => ({ zone: await updateZone(ctx, req.user!.id, req.params.id, req.body) }));

  app.delete<{ Params: { id: string } }>('/api/v1/zones/:id', { schema: { params: idParam } }, async (req) => {
    await deleteZone(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { zoneId: string; credentialId?: string | null; sshCredentialId?: string | null } }>('/api/v1/targets/:id/move', {
    schema: {
      params: idParam,
      body: {
        type: 'object', required: ['zoneId'], additionalProperties: false,
        properties: { zoneId: { type: 'string', format: 'uuid' }, credentialId: uuidOrNull, sshCredentialId: uuidOrNull },
      },
    },
  }, async (req) => ({ target: await moveTarget(ctx, req.user!.id, req.params.id, req.body) }));

  app.post<{ Params: { id: string }; Body: { zoneId: string } }>('/api/v1/credentials/:id/move', {
    schema: {
      params: idParam,
      body: { type: 'object', required: ['zoneId'], additionalProperties: false, properties: { zoneId: { type: 'string', format: 'uuid' } } },
    },
  }, async (req) => ({ credential: await moveCredential(ctx, req.user!.id, req.params.id, req.body.zoneId) }));

  // ---- credentials --------------------------------------------------------
  app.get('/api/v1/credentials', async () => ({ credentials: await listCredentials(ctx) }));

  app.post<{ Body: CredentialInput }>('/api/v1/credentials', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'kind', 'username'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          kind: { type: 'string', enum: ['ssh_key', 'proxmox_token'] },
          username: { type: 'string', minLength: 1, maxLength: 128 },
          zoneId: { type: 'string', format: 'uuid' },
          privateKey: { type: 'string', maxLength: 20000 },
          passphrase: { type: 'string', maxLength: 1000 },
          generate: { type: 'boolean' },
          tokenSecret: { type: 'string', maxLength: 200 },
        },
      },
    },
  }, async (req) => ({ credential: await createCredential(ctx, req.user!.id, req.body) }));

  app.patch<{ Params: { id: string }; Body: Partial<CredentialInput> }>('/api/v1/credentials/:id', {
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

  app.delete<{ Params: { id: string } }>('/api/v1/credentials/:id', { schema: { params: idParam } }, async (req) => {
    await deleteCredential(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  // ---- targets ------------------------------------------------------------
  app.get('/api/v1/targets', async () => ({
    targets: await ctx.db.select().from(targets).orderBy(targets.kind, targets.name),
  }));

  app.get<{ Params: { id: string } }>('/api/v1/targets/:id', { schema: { params: idParam } }, async (req) => ({
    target: await getTargetRow(ctx, req.params.id),
  }));

  app.post<{ Body: TargetInput }>('/api/v1/targets', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'kind', 'address'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          kind: { type: 'string', enum: ['proxmox', 'linux', 'windows', 'docker'] },
          address: { type: 'string', minLength: 1, maxLength: 253 },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          zoneId: { type: 'string', format: 'uuid' },
          credentialId: uuidOrNull,
          sshCredentialId: uuidOrNull,
          newKey: {
            type: 'object', required: ['username'], additionalProperties: false,
            properties: { username: { type: 'string', minLength: 1, maxLength: 128 } },
          },
          settings: targetSettingsSchema,
        },
      },
    },
  }, async (req) => createTarget(ctx, req.user!.id, req.body));

  app.patch<{ Params: { id: string }; Body: Partial<TargetInput> }>('/api/v1/targets/:id', {
    schema: {
      params: idParam,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          address: { type: 'string', minLength: 1, maxLength: 253 },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          credentialId: uuidOrNull,
          sshCredentialId: uuidOrNull,
          settings: targetSettingsSchema,
        },
      },
    },
  }, async (req) => ({ target: await updateTarget(ctx, req.user!.id, req.params.id, req.body) }));

  app.delete<{ Params: { id: string } }>('/api/v1/targets/:id', { schema: { params: idParam } }, async (req) => {
    await deleteTarget(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/v1/targets/:id/test', { schema: { params: idParam } }, async (req) => {
    const result = await testTarget(ctx, req.user!.id, req.params.id);
    // A node or Docker host is discovered right after its first good test (D-153); a
    // successful test may also report a host name that links the target to its guest.
    if (result.ok) {
      await discoverIfNew(ctx, req.params.id);
      await matchTargets(ctx);
      // A guest made after the last discovery is found now, not at the next hourly run (D-162).
      await discoverForUnlinked(ctx, req.params.id);
    }
    return { result, target: await getTargetRow(ctx, req.params.id) };
  });

  /** Read-only: the connection test, then whether a patch job will work here (item 20). */
  app.post<{ Params: { id: string } }>('/api/v1/targets/:id/preflight', { schema: { params: idParam } }, async (req) => {
    const result = await preflightTarget(ctx, req.user!.id, req.params.id);
    if (result.connection.ok) await matchTargets(ctx);
    return { result, target: await getTargetRow(ctx, req.params.id) };
  });

  // ---- pinned identities --------------------------------------------------
  app.get('/api/v1/trust', async () => ({
    identities: await ctx.db.select().from(trustedIdentities).orderBy(desc(trustedIdentities.trustedAt)),
  }));

  app.post<{ Body: { kind: 'ssh' | 'tls'; host: string; port: number; fingerprint: string } }>('/api/v1/trust', {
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
