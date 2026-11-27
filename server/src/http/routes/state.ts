import { computeStatus } from '../../services/status';
import { coreStatusSections, machineStatus } from '../../services/machine-status';
import { activity } from '../../services/activity';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { collectNow, openUpdates, stateSummaries } from '../../services/state';
import { getTargetRow } from '../../services/targets';
import { fixesForUpdates, machineFixes } from '../../services/update-fixes';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function stateRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/state', async () => ({ states: await stateSummaries(ctx) }));

  /** The overview's verdict: on plan, or what needs attention (item 11). */
  app.get('/api/v1/status', async () => ({ status: await computeStatus(ctx) }));

  /** The Status page (item 37): every machine and container, one state each, and why. */
  // Below the machines: the core's sections (item 50: certificates), then the modules' (item 40).
  app.get('/api/v1/status/machines', async () => ({ ...(await machineStatus(ctx)), sections: [...(await coreStatusSections(ctx)), ...(await ctx.modules.statusSections())] }));

  /** The overview's activity strip: the last days of patches, rollbacks, holds, findings, approvals (item 22). */
  app.get<{ Querystring: { days?: number } }>('/api/v1/activity', {
    schema: { querystring: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 60 } } } },
  }, async (req) => ({ activity: await activity(ctx, req.query.days ?? 14) }));

  /** Cards that loaded modules contribute to the overview (item 22); none when no module is on. */
  app.get('/api/v1/overview/cards', async () => ({ cards: await ctx.modules.overviewCards() }));

  app.get<{ Params: { id: string } }>('/api/v1/targets/:id/updates', { schema: { params: idParam } }, async (req) => {
    await getTargetRow(ctx, req.params.id);
    // Item 47: with what each fixes, as a confirmed source said (empty when nothing is known).
    const updates = await openUpdates(ctx, req.params.id);
    const fixes = await fixesForUpdates(ctx, updates.map((u) => u.id));
    return { updates: updates.map((u) => ({ ...u, fixes: fixes.get(u.id) ?? null })) };
  });

  /** Item 47: every machine whose pending updates fix known CVEs, known exploited first (the Findings page). */
  app.get('/api/v1/update-fixes', async () => ({ machines: await machineFixes(ctx) }));

  app.post<{ Params: { id: string } }>('/api/v1/targets/:id/collect', { schema: { params: idParam } }, async (req) => ({
    result: await collectNow(ctx, req.user!.id, req.params.id),
  }));
}
