import type { AppContext } from '../context';
import { auditLog } from '../db/schema';
import { errorMessage } from './log';

export interface AuditEntry {
  /** null when the system acted on its own (scheduler, job runner). */
  userId: string | null;
  action: string;
  subjectType?: string;
  subjectId?: string | null;
  details?: Record<string, unknown>;
  ip?: string | null;
  /** Zone and executor, when the action touched a target (item 17). */
  zoneId?: string | null;
  executor?: string | null;
}

export async function audit(ctx: Pick<AppContext, 'db' | 'log'>, e: AuditEntry): Promise<void> {
  try {
    await ctx.db.insert(auditLog).values({
      userId: e.userId,
      action: e.action,
      subjectType: e.subjectType ?? null,
      subjectId: e.subjectId ?? null,
      details: e.details ?? null,
      ip: e.ip ?? null,
      zoneId: e.zoneId ?? null,
      executor: e.executor ?? null,
    });
  } catch (err) {
    // The audit log must never break the action itself, but a failure is loud.
    ctx.log.error('audit write failed', { action: e.action, err: errorMessage(err) });
  }
}
