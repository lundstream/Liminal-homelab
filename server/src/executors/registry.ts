import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { zones } from '../db/schema';
import type { Executor, ExecutorRegistry } from './types';

/** Maps each zone to its executor by the executor id stored on the zone. */
export function createExecutorRegistry(db: Db, executors: Executor[]): ExecutorRegistry {
  const byId = new Map(executors.map((e) => [e.id, e]));
  return {
    async forZone(zoneId: string) {
      const [zone] = await db.select().from(zones).where(eq(zones.id, zoneId));
      if (!zone) throw new Error(`Zone ${zoneId} does not exist`);
      const executor = byId.get(zone.executor);
      if (!executor) throw new Error(`Zone "${zone.name}" is served by executor "${zone.executor}", which is not available`);
      return { executor, zone: { id: zone.id, name: zone.name, tier: zone.tier, executor: zone.executor } };
    },
  };
}
