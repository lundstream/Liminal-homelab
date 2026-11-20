import type { FastifyInstance } from 'fastify';
import { inArray, isNull, and } from 'drizzle-orm';
import type { AppContext } from '../../context';
import { inventoryItems } from '../../db/schema';
import {
  acknowledgeItem, discoverAll, discoverTarget, forgetItem, inventoryTree, linkTargetToGuest, matchTargets,
} from '../../services/inventory';
import { getTargetRow } from '../../services/targets';
import { audit } from '../../lib/audit';
import { badRequest } from '../errors';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function inventoryRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/inventory', async () => inventoryTree(ctx));

  app.get('/api/v1/inventory/guests', async () => ({
    guests: await ctx.db.select({ id: inventoryItems.id, name: inventoryItems.name, kind: inventoryItems.kind, data: inventoryItems.data })
      .from(inventoryItems)
      .where(and(inArray(inventoryItems.kind, ['vm', 'lxc']), isNull(inventoryItems.vanishedAt)))
      .orderBy(inventoryItems.name),
  }));

  app.post<{ Body: { targetId?: string } }>('/api/v1/inventory/discover', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { targetId: { type: 'string', format: 'uuid' } } } },
  }, async (req) => {
    let results;
    if (req.body?.targetId) {
      const row = await getTargetRow(ctx, req.body.targetId);
      if (row.kind !== 'proxmox' && row.kind !== 'docker') throw badRequest('Only Proxmox and Docker targets have an inventory');
      results = [await discoverTarget(ctx, row)];
      await matchTargets(ctx);
    } else {
      results = await discoverAll(ctx);
    }
    await audit(ctx, { userId: req.user!.id, action: 'inventory.discover', details: { targetId: req.body?.targetId ?? null } });
    return { results };
  });

  app.post<{ Params: { id: string } }>('/api/v1/inventory/:id/acknowledge', { schema: { params: idParam } }, async (req) => {
    await acknowledgeItem(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/inventory/:id', { schema: { params: idParam } }, async (req) => {
    await forgetItem(ctx, req.user!.id, req.params.id);
    return { ok: true };
  });

  app.put<{ Params: { id: string }; Body: { guestItemId: string | null } }>('/api/v1/targets/:id/guest', {
    schema: {
      params: idParam,
      body: {
        type: 'object',
        required: ['guestItemId'],
        properties: { guestItemId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] } },
      },
    },
  }, async (req) => {
    await getTargetRow(ctx, req.params.id);
    await linkTargetToGuest(ctx, req.user!.id, req.params.id, req.body.guestItemId);
    return { target: await getTargetRow(ctx, req.params.id) };
  });
}
