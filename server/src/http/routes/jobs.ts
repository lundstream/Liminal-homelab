import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gt, inArray, isNull, type SQL } from 'drizzle-orm';
import type { AppContext } from '../../context';
import { events, healthChecks, inventoryItems, jobLogs, jobs, jobSteps, rings, targets } from '../../db/schema';
import { ACTIVE, cancelJob, createJob, jobType } from '../../jobs/engine';
import { PATCH } from '../../jobs/patch';
import { CONTAINER_UPDATE } from '../../jobs/container';
import { WINDOWS_HELPER } from '../../jobs/helper';
import { redactSecrets, safeAddress } from '../../lib/redact';
import { BRAND } from '../../brand';
import { approveJob, hasActiveJob, needsFirstDryRun, nodeKeyFor, WINDOW_RING } from '../../jobs/planner';
import { nextWindowStart } from '../../policy/policy';
import { getTargetRow } from '../../services/targets';
import { audit } from '../../lib/audit';
import { badRequest, conflict, HttpError, notFound } from '../errors';
import '../../jobs/types';
import { helperFiles } from '../../lib/windows-helper-files';
import { jobOutcome, jobSafetyNet } from '../../jobs/story';
import { confirmScheduledMachine } from '../../services/schedules';
import { openJobSecrets, redactValues } from '../../jobs/secrets';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function jobRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Querystring: { status?: string; targetId?: string; limit?: number } }>('/api/v1/jobs', {
    schema: {
      querystring: {
        type: 'object',
        properties: { status: { type: 'string', enum: ['active', 'finished', 'all'] }, targetId: { type: 'string', format: 'uuid' }, limit: { type: 'integer', minimum: 1, maximum: 500 } },
      },
    },
  }, async (req) => {
    const conds: SQL[] = [];
    if (req.query.status === 'active') conds.push(inArray(jobs.status, ACTIVE));
    if (req.query.status === 'finished') conds.push(inArray(jobs.status, ['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled']));
    if (req.query.targetId) conds.push(eq(jobs.targetId, req.query.targetId));
    const rows = await ctx.db.select({
      id: jobs.id, type: jobs.type, status: jobs.status, dryRun: jobs.dryRun, targetId: jobs.targetId, subject: jobs.subject,
      zoneId: jobs.zoneId, executor: jobs.executor, trigger: jobs.trigger, summary: jobs.summary, createdAt: jobs.createdAt,
      startedAt: jobs.startedAt, finishedAt: jobs.finishedAt, runAfter: jobs.runAfter, approvedAt: jobs.approvedAt, targetName: targets.name,
    }).from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId))
      .where(conds.length ? and(...conds) : undefined).orderBy(desc(jobs.createdAt)).limit(req.query.limit ?? 200);
    return { jobs: rows };
  });

  app.get<{ Params: { id: string }; Querystring: { afterLogId?: number } }>('/api/v1/jobs/:id', {
    schema: { params: idParam, querystring: { type: 'object', properties: { afterLogId: { type: 'integer' } } } },
  }, async (req) => {
    const [job] = await ctx.db.select().from(jobs).where(eq(jobs.id, req.params.id));
    if (!job) throw notFound('Job not found');
    const [target] = await ctx.db.select({ name: targets.name, kind: targets.kind }).from(targets).where(eq(targets.id, job.targetId));
    const steps = await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, job.id)).orderBy(asc(jobSteps.seq));
    const logs = await ctx.db.select().from(jobLogs)
      .where(and(eq(jobLogs.jobId, job.id), req.query.afterLogId ? gt(jobLogs.id, req.query.afterLogId) : undefined))
      .orderBy(asc(jobLogs.id)).limit(5000);
    const { memo: _memo, ...rest } = job;
    // The page follows a running job with afterLogId every few seconds (item 21). The
    // server's time lets it count elapsed seconds without trusting the browser's clock.
    return {
      job: { ...rest, params: publicParams(job.params), targetName: target?.name ?? null, targetKind: target?.kind ?? null },
      steps, logs,
      safetyNet: await jobSafetyNet(ctx, job, steps),
      outcome: jobOutcome(job),
      serverTime: ctx.clock.now().toISOString(),
    };
  });

  /** Manual jobs: one per target (which also splits a selection per zone). */
  app.post<{ Body: { type: string; targetIds: string[]; containers?: string[]; dryRun?: boolean; when?: 'now' | 'window' } }>('/api/v1/jobs', {
    schema: {
      body: {
        type: 'object', required: ['type', 'targetIds'], additionalProperties: false,
        properties: {
          type: { type: 'string', enum: [PATCH, CONTAINER_UPDATE] },
          targetIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1, maxItems: 200 },
          containers: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 200 },
          dryRun: { type: 'boolean' },
          when: { type: 'string', enum: ['now', 'window'] },
        },
      },
    },
  }, async (req) => {
    const created: Array<{ jobId: string; targetId: string; dryRun: boolean }> = [];
    if (req.body.type === CONTAINER_UPDATE) {
      // One Docker host, one job per container, as one batch.
      if (req.body.targetIds.length !== 1 || !req.body.containers?.length) throw badRequest('Name one Docker host and its containers');
      const host = await getTargetRow(ctx, req.body.targetIds[0]);
      if (host.kind !== 'docker') throw badRequest('Container updates run on Docker host targets');
      // Item 63b: "in the next window" is the window of each container's own ring (a Docker host has none), resolved
      // for every container before the first job of the batch is made, so a refusal leaves none behind.
      const windows = new Map<string, { runAfter: Date; notAfter: Date; ringId: string }>();
      if (req.body.when === 'window') {
        for (const name of req.body.containers) {
          const [item] = await ctx.db.select({ ringId: inventoryItems.ringId }).from(inventoryItems)
            .where(and(eq(inventoryItems.targetId, host.id), eq(inventoryItems.kind, 'container'), eq(inventoryItems.name, name), isNull(inventoryItems.vanishedAt))).limit(1);
          const [ring] = item?.ringId ? await ctx.db.select().from(rings).where(eq(rings.id, item.ringId)) : [];
          if (!ring) throw badRequest(`${name} is in no ring, so it has no maintenance window: update it now, or put it in a ring first`);
          const runAfter = nextWindowStart(ring.window, ctx.clock.now());
          windows.set(name, { runAfter, notAfter: new Date(runAfter.getTime() + ring.window.durationMinutes * 60_000), ringId: ring.id });
        }
      }
      const groupId = crypto.randomUUID();
      let first = true;
      for (const name of req.body.containers) {
        if (await hasActiveJob(ctx, host.id, name)) throw conflict(`${name} already has an active job`);
        const dryRun = req.body.dryRun ?? (await needsFirstDryRun(ctx, host.id, CONTAINER_UPDATE));
        const w = windows.get(name);
        const job = await createJob(ctx, {
          type: CONTAINER_UPDATE, target: host, subject: name, dryRun, trigger: 'manual', createdBy: req.user!.id, groupId,
          params: { container: name, hostSnapshot: first && !!host.settings.snapshotHostBeforeBatch, ...(w ? { [WINDOW_RING]: w.ringId } : {}) },
          nodeKey: `docker:${host.id}`, runAfter: w?.runAfter ?? null, notAfter: w?.notAfter ?? null,
        });
        first = false;
        await audit(ctx, { userId: req.user!.id, action: 'job.create', subjectType: 'job', subjectId: job.id, zoneId: job.zoneId, executor: job.executor, details: { type: CONTAINER_UPDATE, target: host.name, container: name, dryRun } });
        created.push({ jobId: job.id, targetId: host.id, dryRun });
      }
      return { jobs: created };
    }
    const groupId = req.body.targetIds.length > 1 ? crypto.randomUUID() : null;
    if (req.body.when === 'window') {
      // Every machine is checked before the first job is made, so a refusal leaves none behind.
      for (const id of req.body.targetIds) {
        const t = await getTargetRow(ctx, id);
        const [r] = t.ringId ? await ctx.db.select({ id: rings.id }).from(rings).where(eq(rings.id, t.ringId)) : [];
        if (!r) throw badRequest(`${t.name} is in no ring, so it has no maintenance window: patch it now, or put it in a ring first`);
      }
    }
    for (const id of req.body.targetIds) {
      const target = await getTargetRow(ctx, id);
      if (target.kind !== 'linux' && target.kind !== 'windows') throw badRequest(`${target.name}: patch jobs are for Linux and Windows guests`);
      if (await hasActiveJob(ctx, id)) throw conflict(`${target.name} already has an active job`);
      // The first job against a target is a dry run unless the owner says otherwise.
      const dryRun = req.body.dryRun ?? (await needsFirstDryRun(ctx, id, PATCH));
      let runAfter: Date | null = null;
      let notAfter: Date | null = null;
      let params: Record<string, unknown> = {};
      if (req.body.when === 'window') {
        // Item 59a (D-220): "in the next window" never becomes "now" because the machine has no window.
        const [ring] = target.ringId ? await ctx.db.select().from(rings).where(eq(rings.id, target.ringId)) : [];
        if (!ring) throw badRequest(`${target.name} is in no ring, so it has no maintenance window: patch it now, or put it in a ring first`);
        runAfter = nextWindowStart(ring.window, ctx.clock.now());
        notAfter = new Date(runAfter.getTime() + ring.window.durationMinutes * 60_000);
        params = { [WINDOW_RING]: ring.id };
      }
      const job = await createJob(ctx, {
        type: PATCH, target, dryRun, trigger: 'manual', createdBy: req.user!.id, groupId,
        runAfter, notAfter, nodeKey: await nodeKeyFor(ctx, target), params,
      });
      await audit(ctx, { userId: req.user!.id, action: 'job.create', subjectType: 'job', subjectId: job.id, zoneId: job.zoneId, executor: job.executor, details: { type: PATCH, target: target.name, dryRun } });
      created.push({ jobId: job.id, targetId: id, dryRun });
    }
    return { jobs: created };
  });

  app.post<{ Params: { id: string }; Body: { runNow?: boolean } }>('/api/v1/jobs/:id/approve', {
    schema: { params: idParam, body: { type: 'object', properties: { runNow: { type: 'boolean' } } } },
  }, async (req) => {
    try {
      await approveJob(ctx, req.user!.id, req.params.id, !!req.body?.runNow);
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
    // A machine that joined a schedule later is confirmed for it once its job is approved (item 16.1).
    const [job] = await ctx.db.select().from(jobs).where(eq(jobs.id, req.params.id));
    if (job) await confirmScheduledMachine(ctx, req.user!.id, job);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/v1/jobs/:id/cancel', { schema: { params: idParam } }, async (req) => {
    try {
      await cancelJob(ctx, req.params.id);
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
    await audit(ctx, { userId: req.user!.id, action: 'job.cancel', subjectType: 'job', subjectId: req.params.id });
    return { ok: true };
  });

  app.get('/api/v1/events', async () => ({
    events: await ctx.db.select().from(events).orderBy(desc(events.createdAt)).limit(200),
    pending: (await ctx.db.select({ id: events.id }).from(events).where(isNull(events.notifiedAt))).length,
  }));

  // ---- health checks per target -------------------------------------------
  app.get<{ Params: { id: string } }>('/api/v1/targets/:id/health-checks', { schema: { params: idParam } }, async (req) => ({
    checks: (await ctx.db.select().from(healthChecks).where(eq(healthChecks.targetId, req.params.id))).map((c) => ({ ...c, config: shownConfig(c.kind, c.config) })),
  }));

  app.post<{ Params: { id: string }; Body: { kind: 'tcp' | 'http' | 'command'; config: Record<string, unknown>; subject?: string } }>('/api/v1/targets/:id/health-checks', {
    schema: {
      params: idParam,
      body: {
        type: 'object', required: ['kind', 'config'], additionalProperties: false,
        properties: { kind: { type: 'string', enum: ['tcp', 'http', 'command'] }, config: { type: 'object' }, subject: { type: 'string', maxLength: 200 } },
      },
    },
  }, async (req) => {
    const t = await getTargetRow(ctx, req.params.id);
    const c = req.body.config;
    if (req.body.kind === 'tcp' && !(Number(c.port) > 0 && Number(c.port) < 65536)) throw badRequest('A TCP check needs a port');
    if (req.body.kind === 'http') {
      try {
        new URL(String(c.url));
      } catch {
        throw badRequest('An HTTP check needs a valid URL');
      }
      if (!Number.isInteger(Number(c.expectStatus))) throw badRequest('An HTTP check needs the expected status');
    }
    if (req.body.kind === 'command' && (!String(c.command ?? '').trim() || !Number.isInteger(Number(c.expectExit)))) throw badRequest('A command check needs a command and the expected exit code');
    // Item 63f: a container's health check runs from the app's side (running, restarts, its own healthcheck, HTTP and
    // TCP): a command check would never run, and a job would pass without it. Refused instead of silently left out.
    if (req.body.kind === 'command' && t.kind === 'docker') throw badRequest('Containers take an HTTP or TCP check: a command check is not run for a container. Add an HTTP or TCP check instead.');
    const config = req.body.kind === 'tcp' ? { port: Number(c.port), host: c.host ? String(c.host) : undefined }
      : req.body.kind === 'http' ? { url: String(c.url), expectStatus: Number(c.expectStatus), insecureTls: !!c.insecureTls }
      : { command: String(c.command), expectExit: Number(c.expectExit) };
    const [row] = await ctx.db.insert(healthChecks).values({ targetId: t.id, subject: req.body.subject ?? '', kind: req.body.kind, config, createdBy: req.user!.id }).returning();
    // Item 65b: the audit log gets the kind and an address without its user part and query values, never the whole config.
    await audit(ctx, { userId: req.user!.id, action: 'health_check.create', subjectType: 'target', subjectId: t.id, zoneId: t.zoneId, details: { kind: row.kind, ...checkSummary(row.kind, config) } });
    return { check: { ...row, config: shownConfig(row.kind, row.config) } };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/health-checks/:id', { schema: { params: idParam } }, async (req) => {
    const [row] = await ctx.db.delete(healthChecks).where(eq(healthChecks.id, req.params.id)).returning();
    if (!row) throw notFound('Health check not found');
    await audit(ctx, { userId: req.user!.id, action: 'health_check.delete', subjectType: 'target', subjectId: row.targetId, details: { kind: row.kind } });
    return { ok: true };
  });

  // ---- the Windows helper ---------------------------------------------------
  app.get('/api/v1/windows-helper', async () => {
    const f = helperFiles();
    return {
      version: f.version,
      folder: 'C:\\ProgramData\\LiminalHelper (bin, inbox, running, done, logs); only SYSTEM and Administrators may write',
      task: '\\Liminal\\LiminalHelper, runs as SYSTEM, on demand only (no trigger)',
      runner: f.runner,
      install: f.install,
      uninstall: f.uninstall,
    };
  });

  /** Installs or updates the helper as a job, so every step and error is in a job log (item 18d). */
  app.post<{ Params: { id: string } }>('/api/v1/targets/:id/helper', { schema: { params: idParam } }, async (req) => {
    const t = await getTargetRow(ctx, req.params.id);
    if (t.kind !== 'windows') throw badRequest('The helper is for Windows targets');
    if (await hasActiveJob(ctx, t.id)) throw conflict(`${t.name} already has an active job; install the helper when it has finished`);
    const job = await createJob(ctx, { type: WINDOWS_HELPER, target: t, dryRun: false, trigger: 'manual', createdBy: req.user!.id, params: {} });
    await audit(ctx, { userId: req.user!.id, action: 'windows_helper.install', subjectType: 'job', subjectId: job.id, zoneId: job.zoneId, executor: job.executor, details: { target: t.name, version: helperFiles().version } });
    return { jobId: job.id };
  });

  /** The whole job as plain text for copying into a ticket or a forum post; secrets redacted (item 18d). */
  app.get<{ Params: { id: string } }>('/api/v1/jobs/:id/log.txt', { schema: { params: idParam } }, async (req, reply) => {
    const [job] = await ctx.db.select().from(jobs).where(eq(jobs.id, req.params.id));
    if (!job) throw notFound('Job not found');
    const [target] = await ctx.db.select({ name: targets.name, kind: targets.kind, address: targets.address }).from(targets).where(eq(targets.id, job.targetId));
    const steps = await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, job.id)).orderBy(asc(jobSteps.seq));
    const logs = await ctx.db.select().from(jobLogs).where(eq(jobLogs.jobId, job.id)).orderBy(asc(jobLogs.id));
    reply.header('Content-Type', 'text/plain; charset=utf-8');
    reply.header('Cache-Control', 'no-store');
    // Secret parameter values are replaced again here, whatever was stored (item 16.2).
    return redactValues(jobLogText({ ...job, params: publicParams(job.params) }, target ?? null, steps, logs), Object.values(openJobSecrets(ctx, job)));
  });
}

/** Item 65b: what is recorded about a health check: no user part or query values of an address, a command redacted. */
export function checkSummary(kind: string, config: Record<string, unknown>): Record<string, unknown> {
  if (kind === 'http') return { address: safeAddress(String(config.url ?? '')), expectStatus: config.expectStatus };
  if (kind === 'tcp') return { port: config.port, ...(config.host ? { host: config.host } : {}) };
  return { command: redactSecrets(String(config.command ?? '')), expectExit: config.expectExit };
}

/** A check's config as the API shows it: the stored address keeps its secrets, the one shown does not (item 65b). */
export function shownConfig(kind: string, config: Record<string, unknown>): Record<string, unknown> {
  return kind === 'http' ? { ...config, url: safeAddress(String(config.url ?? '')) } : config;
}

/** Job parameters as the API shows them: secret values (sealed) are replaced by their names (item 16.2). */
export function publicParams(params: Record<string, unknown>): Record<string, unknown> {
  const { secrets, ...rest } = params;
  return secrets && typeof secrets === 'object' ? { ...rest, secretNames: Object.keys(secrets as object) } : rest;
}

type JobRowT = typeof jobs.$inferSelect;
type StepRowT = typeof jobSteps.$inferSelect;
type LogRowT = typeof jobLogs.$inferSelect;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : '-');

/** Plain-text rendering of a job. Everything passes through redactSecrets once more. */
export function jobLogText(job: JobRowT, target: { name: string; kind: string; address: string } | null, steps: StepRowT[], logs: LogRowT[]): string {
  let title = job.type;
  try {
    title = jobType(job.type).title;
  } catch {
    // an unknown type keeps its id
  }
  const stepTitle = new Map(steps.map((s) => [s.seq, s.title]));
  const out: string[] = [
    `${BRAND.name}: job log`,
    `Job:      ${job.id}`,
    `Type:     ${title} (${job.type})${job.dryRun ? ', dry run' : ''}${job.subject ? `, ${job.subject}` : ''}`,
    `Target:   ${target ? `${target.name} (${target.kind}, ${target.address})` : job.targetId}`,
    `Zone:     ${job.zoneId}, executor ${job.executor}`,
    `Trigger:  ${job.trigger}`,
    `Status:   ${job.status}`,
    `Created:  ${iso(job.createdAt)}`,
    `Started:  ${iso(job.startedAt)}`,
    `Finished: ${iso(job.finishedAt)}`,
    `Summary:  ${job.summary ?? '-'}`,
  ];
  if (job.error) out.push('', 'Error:', job.error);
  if (job.plan && Object.keys(job.plan).length) out.push('', 'Plan:', JSON.stringify(job.plan, null, 2));
  out.push('', 'Steps:');
  for (const s of steps) {
    out.push(`  ${s.seq + 1}. ${s.title}: ${s.status}${s.attempt > 1 ? ` (attempts: ${s.attempt})` : ''}${s.startedAt ? `, ${iso(s.startedAt)} to ${iso(s.finishedAt)}` : ''}`);
    if (s.error) out.push(...s.error.split('\n').map((l) => `       ${l}`));
  }
  out.push('', 'Log:');
  for (const l of logs) {
    const where = l.seq === null ? 'job' : `step ${l.seq + 1} ${stepTitle.get(l.seq) ?? ''}`.trim();
    const [first, ...rest] = l.message.split('\n');
    out.push(`${iso(l.ts)} ${l.level.toUpperCase().padEnd(5)} [${where}] ${first}`);
    for (const r of rest) out.push(`    ${r}`);
  }
  return redactSecrets(`${out.join('\n')}\n`);
}
