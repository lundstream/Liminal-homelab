// Item 56: the app's own check, for the health route (read from outside by deploy/self-update.sh) and the self-update
// job: "ok" only when every migration of this version is applied and the background work went round in the last minutes.
import type { AppContext } from '../context';
import { migrationState } from '../db';
import { lastBeat, processStartedAt } from '../lib/heartbeat';

/** "ok", "starting" (in the first 90 seconds, before the background work went round), or "failing: what". */
export async function selfCheck(ctx: AppContext): Promise<string> {
  const m = await migrationState(ctx.db).catch(() => null);
  if (!m) return 'failing: the database does not answer';
  if (m.applied < m.expected) return `failing: ${m.applied} of ${m.expected} migrations applied`;
  // Item 59b (D-221): a database from a newer version (a restored backup, or code put back by hand) is not this
  // version's schema, even though every migration this version knows is in it.
  if (m.applied > m.expected) return `failing: the database is from a newer version (${m.applied} migrations applied, this version knows ${m.expected})`;
  const b = lastBeat();
  if (!b) return Date.now() - processStartedAt().getTime() < 90_000 ? 'starting' : 'failing: the background work has not run';
  if (Date.now() - b.getTime() > 3 * 60_000) return 'failing: the background work stopped';
  return 'ok';
}
