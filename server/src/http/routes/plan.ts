// Item 54: the plan ahead (the next 14 days, from the planner's own decisions) and last night's summary.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { planAhead } from '../../services/plan-ahead';
import { lastNight } from '../../services/last-night';

export async function planRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/v1/plan', async () => ({ plan: await planAhead(ctx) }));
  app.get('/api/v1/last-night', async () => ({ night: await lastNight(ctx) }));
}
