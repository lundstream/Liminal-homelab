// The owner's read-only preflight of a target (item 20): will the first real patch
// work here? It runs the connection test first (reused, not repeated), then the
// target's readiness checks through the zone's executor. Nothing on the target
// changes, so it is a request like the connection test, not a job (D-127).
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import { inventoryItems, targets } from '../db/schema';
import type { CheckLine, ConnectionTest, ReadinessOptions } from '../providers/types';
import { getTargetRow, refWithGuest, testTarget, type TargetRow } from './targets';
import { getSetting } from './settings';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';

export interface PreflightResult {
  /** True when nothing failed (warnings allowed) and the connection works. */
  ok: boolean;
  /** The connection test, as Targets > Test runs it. */
  connection: ConnectionTest;
  /** The readiness checks; empty when the connection failed. */
  checks: CheckLine[];
  /** One sentence for the top of the result. */
  summary: string;
  at: string;
}

/** The backup server is never its own safety net (D-070); the name, role or OS says so. */
function looksLikeBackupServer(row: TargetRow): boolean {
  return (row.settings.roles ?? []).includes('pbs') || /\bpbs\b|backup-server/i.test(row.name) || /proxmox backup server/i.test(String(row.facts?.os ?? ''));
}

/** Guests of a Proxmox target that are linked to a Linux or Windows target. */
async function linkedGuests(ctx: AppContext, row: TargetRow): Promise<NonNullable<ReadinessOptions['guests']>> {
  const items = await ctx.db.select({ id: inventoryItems.id, name: inventoryItems.name, data: inventoryItems.data }).from(inventoryItems)
    .where(and(eq(inventoryItems.targetId, row.id), inArray(inventoryItems.kind, ['vm', 'lxc']), isNull(inventoryItems.vanishedAt)));
  const linked = new Set((await ctx.db.select({ g: targets.guestItemId }).from(targets).where(isNotNull(targets.guestItemId))).map((t) => t.g));
  return items.filter((i) => linked.has(i.id)).map((i) => ({
    node: String(i.data.node ?? ''), vmid: Number(i.data.vmid), type: i.data.type === 'lxc' ? 'lxc' as const : 'qemu' as const, name: i.name,
  }));
}

export async function preflightTarget(ctx: AppContext, userId: string, id: string): Promise<PreflightResult> {
  const connection = await testTarget(ctx, userId, id);
  const row = await getTargetRow(ctx, id);
  const { executor } = await ctx.executors.forZone(row.zoneId);
  let checks: CheckLine[] = [];
  if (connection.ok) {
    const { ref, guestProblem } = await refWithGuest(ctx, row, executor.id);
    const opts: ReadinessOptions = {
      backupStorage: (await getSetting(ctx, 'patch.backupStorage')) || null,
      allowBackup: !looksLikeBackupServer(row),
      guests: row.kind === 'proxmox' ? await linkedGuests(ctx, row) : undefined,
    };
    try {
      checks = await executor.readiness(ref, opts);
    } catch (err) {
      checks = [{ name: 'Preflight', ok: false, detail: errorMessage(err), fix: 'Run the connection test (Machines, its page, Test) and fix what it reports.' }];
    }
    // Say why there is no guest link when the reason is not simply "not linked".
    if (guestProblem && guestProblem !== 'not linked to a Proxmox guest') {
      checks = checks.map((c) => (c.name === 'Safety net' && !c.ok ? { ...c, detail: `Not possible: this target is ${guestProblem}` } : c));
    }
  }
  const failed = [...(connection.ok ? [] : ['connection']), ...checks.filter((c) => !c.ok && !c.warning).map((c) => c.name)];
  const warnings = checks.filter((c) => !c.ok && c.warning).length;
  const ok = failed.length === 0;
  const summary = !connection.ok
    ? 'The connection test failed: fix that first, then run the preflight again.'
    : ok
      ? `Ready for a patch job${warnings ? ` (${warnings} warning${warnings === 1 ? '' : 's'})` : ''}. Nothing was changed on the target.`
      : `${failed.length} thing${failed.length === 1 ? '' : 's'} to fix before the first patch job. Nothing was changed on the target.`;
  await audit(ctx, {
    userId, action: 'target.preflight', subjectType: 'target', subjectId: id, zoneId: row.zoneId, executor: executor.id,
    details: { ok, failed, warnings },
  });
  return { ok, connection, checks, summary, at: ctx.clock.now().toISOString() };
}
