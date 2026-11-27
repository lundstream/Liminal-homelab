// The core side of modules (item 15). It validates each manifest, asks the one
// entitlement function, honours the owner's enable/disable setting, and builds the
// API a module registers through. A module that is not enabled at startup adds
// nothing: no routes, jobs, pages, background work or weekly sections.
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { findings, moduleMigrations, pendingUpdates, settings, targets, targetStates, updateFixes, vulnRatings } from '../db/schema';
import { selectJson } from '../lib/json-select';
import { createJob, emitEvent, registerJobType, type StepDef } from '../jobs/engine';
import { executorFor, getTargetRow, type TargetRow } from '../services/targets';
import type { PeriodicTask } from '../services/scheduler';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';
import { mayUse } from './entitlement';
import { checkName, createFieldIndex, createStore } from './records';
import type { Readable } from 'node:stream';
import type { TargetAction } from '../providers/types';
import { registerActionJobType } from '../jobs/action';
import { registerWorkKind, WorkError } from '../jobs/work';
import { scriptAction, scriptVersionId } from '../services/scripts';
import { moduleFile, storeUpload } from '../services/files';
import { getLlmConfig, llmChat, LlmUnavailable } from '../services/llm';
import { collectPeriod } from '../services/notify';
import { computeStatus } from '../services/status';
import { mailBaseUrl, mailReady, sendMail } from '../services/mail';
import { HttpError } from '../http/errors';
import {
  MODULE_API_VERSION, MODULE_PERMISSIONS, ModuleLlmError, ModulePermissionError, ModuleRequestError,
  type ModuleActionDetail, type ModuleActionSource,
  type ModuleApi, type ModuleBackgroundTask, type ModuleDefinition, type ModuleFinding, type ModuleJobType,
  type ModuleManifest, type ModuleMigration, type ModulePage, type ModulePermission, type ModuleRoute,
  type ModuleTarget, type OverviewCard, type StatusSection, type WeeklySection,
} from './api';

const ENABLED_KEY = 'modules.enabled';
const ID = /^[a-z][a-z0-9-]{1,30}$/;
const MAX_RESPONSE = 8 * 1024 * 1024;

/**
 * A response body, read only up to `max` bytes: the rest is never read into memory, and the
 * connection is cancelled (found in review: a module's endpoint could stream without end).
 */
export async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = max - size;
    parts.push(value.byteLength > room ? value.subarray(0, room) : value);
    size += Math.min(value.byteLength, room);
    if (size >= max) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return Buffer.concat(parts).toString('utf8');
}

export interface ModuleInfo {
  manifest: ModuleManifest;
  /** The owner's setting. */
  enabled: boolean;
  /** Loaded in this run of the app (enabled when it started, and valid). */
  active: boolean;
  entitled: boolean;
  problem: string | null;
  pages: ModulePage[];
}

interface Loaded {
  def: ModuleDefinition;
  routes: ModuleRoute[];
  migrations: ModuleMigration[];
  pages: ModulePage[];
  tasks: ModuleBackgroundTask[];
  weekly: Array<(from: Date, to: Date) => Promise<WeeklySection | null>>;
  cards: Array<() => Promise<OverviewCard | null>>;
  sections: Array<() => Promise<StatusSection | null>>;
}

/** A Status page section as the web app gets it (item 40): checked, the module named. */
export interface StatusSectionView {
  module: string; moduleName: string; title: string; note: string | null;
  rows: Array<{ name: string; state: 'ok' | 'warning' | 'critical' | 'unknown'; text: string; at: string | null; link: string | null }>;
}

/** An overview card as the web app gets it: the module named, the link resolved to a UI path. */
export interface OverviewCardView {
  module: string;
  moduleName: string;
  title: string;
  tone: OverviewCard['tone'];
  headline: string;
  detail: string | null;
  action: string | null;
  link: { label: string; to: string } | null;
  at: string | null;
}

export function validateManifest(m: ModuleManifest): string | null {
  if (!m || typeof m !== 'object') return 'the manifest is missing';
  if (typeof m.id !== 'string' || !ID.test(m.id)) return 'id must be 2 to 31 lower case letters, digits or dashes, starting with a letter';
  if (!m.name || typeof m.name !== 'string') return 'name is missing';
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+/.test(m.version)) return 'version must be a semantic version (1.2.3)';
  if (!['analysis', 'automation', 'integration'].includes(m.type)) return 'type must be analysis, automation or integration';
  if (m.apiVersion !== MODULE_API_VERSION) return `it needs module API version ${m.apiVersion}; this version of the app has ${MODULE_API_VERSION}`;
  if (!Array.isArray(m.permissions) || m.permissions.some((p) => !MODULE_PERMISSIONS.includes(p))) return `permissions must be from: ${MODULE_PERMISSIONS.join(', ')}`;
  if (typeof m.license !== 'string') return 'license must be a string (empty for now)';
  if (m.network !== undefined) {
    if (!Array.isArray(m.network)) return 'network must be a list';
    if (m.network.length && !m.permissions.includes('net.endpoints')) return 'a module that lists network needs must ask for net.endpoints';
    for (const n of m.network) {
      if (!n || typeof n.name !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/.test(n.name)) return 'each network need has an endpoint name (lower case letters, digits, dashes)';
      let url: URL;
      try { url = new URL(n.url); } catch { return `network need ${n.name}: url is not a URL`; }
      if (url.protocol !== 'https:') return `network need ${n.name}: only https addresses`;
      if (typeof n.purpose !== 'string' || !n.purpose.trim()) return `network need ${n.name}: say what is fetched (purpose)`;
    }
  }
  return null;
}

export async function enabledModules(ctx: Pick<AppContext, 'db'>): Promise<Record<string, boolean>> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, ENABLED_KEY));
  return (row?.value as Record<string, boolean> | undefined) ?? {};
}

export async function setModuleEnabled(ctx: AppContext, userId: string, id: string, enabled: boolean): Promise<void> {
  const value = { ...(await enabledModules(ctx)), [id]: enabled };
  await ctx.db.insert(settings).values({ key: ENABLED_KEY, value, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: userId, updatedAt: ctx.clock.now() } });
  await audit(ctx, { userId, action: enabled ? 'module.enable' : 'module.disable', subjectType: 'module', subjectId: id });
}

const toTarget = (t: TargetRow): ModuleTarget => ({
  id: t.id, name: t.name, kind: t.kind, address: t.address, zoneId: t.zoneId, ringId: t.ringId, excluded: t.excluded, status: t.status,
});

type FindingRow = typeof findings.$inferSelect;
const toFinding = (f: FindingRow): ModuleFinding => ({
  id: f.id, targetId: f.targetId, key: f.vulnId, subject: f.subject, title: f.title ?? '', severity: f.severity, details: f.data,
  firstSeenAt: f.firstSeenAt, lastSeenAt: f.lastSeenAt, resolvedAt: f.resolvedAt, acknowledged: !!f.ackAt, ackReason: f.ackReason,
});

interface StoredEndpoint {
  url: string;
  secret: string | null;
}

export const endpointKey = (moduleId: string, name: string) => `module:${moduleId}:endpoint:${name}`;
const settingKey = (moduleId: string, name: string) => `module:${moduleId}:setting:${name}`;

export class ModuleHost {
  private readonly loaded = new Map<string, Loaded>();
  private readonly problems = new Map<string, string>();

  constructor(private readonly ctx: AppContext, private readonly defs: ModuleDefinition[]) {}

  /** Loads the enabled, valid, entitled modules and applies their migrations. Call once at startup. */
  async start(): Promise<void> {
    const enabled = await enabledModules(this.ctx);
    const seen = new Set<string>();
    for (const def of this.defs) {
      const id = def.manifest?.id;
      const problem = validateManifest(def.manifest) ?? (seen.has(id) ? 'another module has the same id' : null);
      seen.add(id);
      if (problem) {
        this.problems.set(id ?? '?', problem);
        this.ctx.log.warn('module not loaded', { module: id, problem });
        continue;
      }
      if (!enabled[id] || !mayUse(id)) continue;
      const loaded: Loaded = { def, routes: [], migrations: [], pages: [], tasks: [], weekly: [], cards: [], sections: [] };
      try {
        await def.register(this.apiFor(def.manifest, loaded));
        await this.migrate(def.manifest.id, loaded.migrations);
        this.loaded.set(id, loaded);
        this.ctx.log.info('module loaded', { module: id, version: def.manifest.version });
      } catch (err) {
        this.problems.set(id, errorMessage(err));
        this.ctx.log.error('module failed to load', { module: id, err: errorMessage(err) });
      }
    }
  }

  isActive(id: string): boolean {
    return this.loaded.has(id);
  }

  async info(): Promise<ModuleInfo[]> {
    const enabled = await enabledModules(this.ctx);
    return this.defs.map((d) => ({
      manifest: d.manifest,
      enabled: !!enabled[d.manifest.id],
      active: this.loaded.has(d.manifest.id),
      entitled: mayUse(d.manifest.id),
      problem: this.problems.get(d.manifest.id) ?? null,
      pages: this.loaded.get(d.manifest.id)?.pages ?? [],
    }));
  }

  /** Module routes below /api/v1/modules/<id>; only for loaded modules. */
  registerRoutes(app: FastifyInstance): void {
    for (const [id, l] of this.loaded) {
      // Item 16.4: a module that stores files gets an upload route; the core enforces the size limit.
      if (l.def.manifest.permissions.includes('files.store')) {
        if (!app.hasContentTypeParser('application/octet-stream')) app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
        app.post(`/api/v1/modules/${id}/files`, async (req, reply) => {
          if (req.headers['content-type'] !== 'application/octet-stream') return reply.code(415).send({ error: 'Send the file as application/octet-stream' });
          const len = req.headers['content-length'];
          try {
            const f = await storeUpload(this.ctx, id, req.user!.id, {
              name: decodeURIComponent(String(req.headers['x-file-name'] ?? 'upload')),
              contentLength: len === undefined ? null : Number(len),
              stream: req.body as Readable,
            });
            return { file: { id: f.id, name: f.name, size: f.size, sha256: f.sha256, isZip: f.isZip } };
          } catch (err) {
            if (err instanceof HttpError) {
              // The rest of a refused body is not read: close the connection after answering.
              reply.header('Connection', 'close');
              return reply.code(err.status).send({ error: err.message });
            }
            throw err;
          }
        });
      }
      for (const r of l.routes) {
        app.route({
          method: r.method,
          url: `/api/v1/modules/${id}${r.path}`,
          schema: r.schema,
          handler: async (req, reply) => {
            try {
              return await r.handler({
                params: (req.params ?? {}) as Record<string, string>,
                query: (req.query ?? {}) as Record<string, string>,
                body: req.body,
                userId: req.user!.id,
              });
            } catch (err) {
              if (err instanceof ModuleRequestError) return reply.code(err.status).send({ error: err.message });
              throw err;
            }
          },
        });
      }
    }
  }

  tasks(): PeriodicTask[] {
    const out: PeriodicTask[] = [];
    for (const [id, l] of this.loaded) {
      for (const t of l.tasks) {
        out.push({
          name: `module:${id}:${t.name}`,
          intervalMs: () => (typeof t.intervalMs === 'number' ? t.intervalMs : t.intervalMs()),
          run: () => t.run(),
        });
      }
    }
    return out;
  }

  async weeklySections(from: Date, to: Date): Promise<Array<WeeklySection & { module: string }>> {
    const out: Array<WeeklySection & { module: string }> = [];
    for (const [id, l] of this.loaded) {
      for (const fn of l.weekly) {
        try {
          const s = await fn(from, to);
          if (s) out.push({ ...s, module: l.def.manifest.name });
        } catch (err) {
          this.ctx.log.warn('module weekly section failed', { module: id, err: errorMessage(err) });
        }
      }
    }
    return out;
  }

  /**
   * Sections from loaded modules for the Status page and its wall view (item 40). Everything is
   * checked here before the page gets it: lengths, the states, and a link only if it is a plain http
   * or https address without a user name or password. A failing section is left out and logged.
   */
  async statusSections(): Promise<StatusSectionView[]> {
    const out: StatusSectionView[] = [];
    const cut = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
    const safeLink = (l: unknown) => {
      try {
        const u = new URL(String(l));
        return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.toString() : null;
      } catch {
        return null;
      }
    };
    for (const [id, l] of this.loaded) {
      for (const fn of l.sections) {
        try {
          const s = await fn();
          if (!s) continue;
          out.push({
            module: id, moduleName: l.def.manifest.name, title: cut(s.title, 80), note: s.note ? cut(s.note, 300) : null,
            rows: (s.rows ?? []).slice(0, 50).map((r) => ({
              name: cut(r.name, 80), text: cut(r.text, 300),
              state: (['ok', 'warning', 'critical', 'unknown'] as const).includes(r.state) ? r.state : 'unknown',
              at: r.at instanceof Date && !Number.isNaN(r.at.getTime()) ? r.at.toISOString() : null,
              link: r.link ? safeLink(r.link) : null,
            })),
          });
        } catch (err) {
          this.ctx.log.warn('module status section failed', { module: id, err: errorMessage(err) });
        }
      }
    }
    return out;
  }

  /** Cards from loaded modules for the overview (item 22). A failing card is left out and logged. */
  async overviewCards(): Promise<OverviewCardView[]> {
    const out: OverviewCardView[] = [];
    for (const [id, l] of this.loaded) {
      for (const fn of l.cards) {
        try {
          const c = await fn();
          if (!c) continue;
          const page = c.link ? c.link.page.replace(/^\/+/, '') : null;
          out.push({
            module: id, moduleName: l.def.manifest.name, title: c.title, tone: c.tone, headline: c.headline,
            detail: c.detail ?? null, action: c.action ?? null,
            link: c.link && page !== null && !page.includes('..') ? { label: c.link.label, to: `/m/${id}${page ? `/${page}` : ''}` } : null,
            at: c.at ? c.at.toISOString() : null,
          });
        } catch (err) {
          this.ctx.log.warn('module overview card failed', { module: id, err: errorMessage(err) });
        }
      }
    }
    return out;
  }

  private async migrate(moduleId: string, list: ModuleMigration[]): Promise<void> {
    const done = new Set((await this.ctx.db.select().from(moduleMigrations).where(eq(moduleMigrations.moduleId, moduleId))).map((m) => m.migrationId));
    const store = createStore(this.ctx.db, moduleId, () => this.ctx.clock.now());
    for (const m of list) {
      if (done.has(m.id)) continue;
      await m.up({ index: (collection, field) => createFieldIndex(this.ctx.db, moduleId, collection, field), store });
      await this.ctx.db.insert(moduleMigrations).values({ moduleId, migrationId: m.id });
      this.ctx.log.info('module migration applied', { module: moduleId, migration: m.id });
    }
  }

  /** The API one module sees. Every capability checks the manifest's permissions. */
  private apiFor(manifest: ModuleManifest, loaded: Loaded): ModuleApi {
    const ctx = this.ctx;
    const id = manifest.id;
    const need = (p: ModulePermission) => {
      if (!manifest.permissions.includes(p)) throw new ModulePermissionError(id, p);
    };
    const log = ctx.log.child(`module:${id}`);
    const source = id;

    const api: ModuleApi = {
      manifest,
      log: { info: (m, d) => log.info(m, d), warn: (m, d) => log.warn(m, d), error: (m, d) => log.error(m, d) },
      now: () => ctx.clock.now(),

      route(def) {
        if (!def.path.startsWith('/') || def.path.includes('..')) throw new Error(`Route path ${def.path} must start with /`);
        loaded.routes.push(def);
      },
      migrations(list) {
        const ids = new Set<string>();
        for (const m of list) {
          if (ids.has(m.id)) throw new Error(`Migration ${m.id} appears twice`);
          ids.add(m.id);
        }
        loaded.migrations.push(...list);
      },
      jobType(def: ModuleJobType) {
        need('jobs.run');
        checkName('Job type', def.name);
        const steps: StepDef[] = def.steps.map((st) => ({
          key: st.key,
          title: st.title,
          inDryRun: st.inDryRun,
          onError: st.onError,
          when: st.when ? (memo) => st.when!(memo) : undefined,
          async run(s) {
            const res = await st.run({
              io: {
                jobId: s.io.jobId, dryRun: s.io.dryRun, attempt: s.io.attempt, params: s.io.params, memo: s.io.memo,
                saveMemo: () => s.io.saveMemo(), log: (line) => s.io.log(line), now: () => s.io.now(),
              },
              target: toTarget(s.target),
              setPlan: (plan) => s.setPlan(plan),
            });
            return res && 'skip' in res ? { kind: 'skip', reason: res.skip } : { kind: 'done' };
          },
        }));
        registerJobType({ type: `${id}.${def.name}`, title: def.title, steps, finish: (memo, job) => def.finish(memo, job.dryRun) });
      },
      page(def) {
        loaded.pages.push(def);
      },
      background(task) {
        checkName('Task', task.name.replace(/-/g, '_'));
        loaded.tasks.push(task);
      },
      weeklySection(fn) {
        need('mail.weekly');
        loaded.weekly.push(fn);
      },
      overviewCard(fn) {
        need('ui.overview');
        loaded.cards.push(fn);
      },
      statusSection(fn) {
        need('ui.status');
        loaded.sections.push(fn);
      },
      actionSource(def) {
        need('targets.act');
        checkName('Action source', def.name);
        registerModuleActionSource(ctx, id, def);
      },

      targets: {
        async list() {
          need('targets.read');
          return (await ctx.db.select().from(targets)).map(toTarget);
        },
        async collectLogs(targetId, opts) {
          need('targets.collectLogs');
          const row = await getTargetRow(ctx, targetId);
          // The zone's executor opens the target with a credential of that zone; the module sees only the logs.
          const { executor, ref } = await executorFor(ctx, row);
          return executor.collectLogs(ref, opts);
        },
        async facts(targetId) {
          need('targets.state');
          const row = await getTargetRow(ctx, targetId);
          const [st] = await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, targetId));
          const open = await ctx.db.select({ security: pendingUpdates.security }).from(pendingUpdates)
            .where(and(eq(pendingUpdates.targetId, targetId), isNull(pendingUpdates.resolvedAt)));
          const s = st?.state ?? null;
          return {
            os: s?.os ? `${s.os.name}${s.os.build ? ` (build ${s.os.build})` : ''}` : null,
            kernel: s?.os?.kernel ?? null,
            uptimeSeconds: s?.uptimeSeconds ?? null,
            pendingUpdates: open.length,
            securityUpdates: open.filter((o) => o.security).length,
            rebootRequired: s?.rebootRequired ?? null,
            roles: row.settings.roles ?? [],
            collectedAt: st?.collectedAt ?? null,
          };
        },
      },

      findings: {
        async report(f, opts = {}) {
          need('findings.write');
          await getTargetRow(ctx, f.targetId);
          const now = ctx.clock.now();
          const subject = f.subject ?? '';
          const [row] = await ctx.db.insert(findings).values({
            targetId: f.targetId, subject, source, vulnId: f.key, pkg: '', severity: f.severity, fixAvailable: false,
            title: f.title, data: f.details, firstSeenAt: now, lastSeenAt: now,
          }).onConflictDoUpdate({
            target: [findings.targetId, findings.subject, findings.source, findings.vulnId, findings.pkg],
            set: { severity: f.severity, title: f.title, data: f.details, lastSeenAt: now, resolvedAt: null },
          }).returning();
          if (opts.reopen && row.ackAt) {
            const [reopened] = await ctx.db.update(findings).set({ ackAt: null, ackBy: null, ackReason: null, reviewAt: null })
              .where(eq(findings.id, row.id)).returning();
            await audit(ctx, { userId: null, action: `module.${id}.finding_reopened`, subjectType: 'finding', subjectId: row.id, details: { key: f.key, title: f.title } });
            return toFinding(reopened);
          }
          return toFinding(row);
        },
        async resolveOthers(targetId, keep) {
          need('findings.write');
          const conds = [eq(findings.source, source), eq(findings.targetId, targetId), isNull(findings.resolvedAt)];
          if (keep.length) conds.push(notInArray(findings.vulnId, keep));
          const rows = await ctx.db.update(findings).set({ resolvedAt: ctx.clock.now() }).where(and(...conds)).returning({ id: findings.id });
          return rows.length;
        },
        async list(q = {}) {
          need('findings.write');
          const conds = [eq(findings.source, source)];
          if (q.targetId) conds.push(eq(findings.targetId, q.targetId));
          if (q.open) conds.push(isNull(findings.resolvedAt));
          return (await ctx.db.select().from(findings).where(and(...conds))).map(toFinding);
        },
        async known(q = {}) {
          need('findings.read');
          // Only the core's own findings (item 32): never another module's.
          const conds = [isNull(findings.resolvedAt), inArray(findings.source, ['trivy', 'apt', 'dnf', 'wua'])];
          if (q.targetId) conds.push(eq(findings.targetId, q.targetId));
          const rows = await ctx.db.select({ f: findings, targetName: targets.name }).from(findings)
            .innerJoin(targets, eq(targets.id, findings.targetId)).where(and(...conds));
          const targetIds = [...new Set(rows.map((r) => r.f.targetId))];
          const pending = targetIds.length ? await ctx.db.select().from(pendingUpdates)
            .where(and(inArray(pendingUpdates.targetId, targetIds), isNull(pendingUpdates.resolvedAt))) : [];
          // A container's pending update is a newer image; a host finding's is its package (or KB).
          const pendingFor = (f: typeof findings.$inferSelect) => {
            const p = f.subject
              ? pending.find((u) => u.targetId === f.targetId && u.subject === f.subject)
              : pending.find((u) => u.targetId === f.targetId && u.subject === '' && (u.name === f.pkg || u.name === f.vulnId));
            return p ? { name: p.name, version: p.newVersion, held: !!p.heldAt } : null;
          };
          const ids = [...new Set(rows.map((r) => r.f.vulnId))];
          const ratings = new Map((ids.length ? await ctx.db.select().from(vulnRatings).where(inArray(vulnRatings.vulnId, ids)) : [])
            .map((r) => [r.vulnId, { severity: r.severity, score: r.score, source: r.source, summary: r.summary, updatedAt: r.updatedAt }]));
          return rows.map(({ f, targetName }) => ({
            id: f.id, targetId: f.targetId, targetName, subject: f.subject, source: f.source, vulnId: f.vulnId, pkg: f.pkg,
            installedVersion: f.installedVersion, fixedVersion: f.fixedVersion, severity: f.severity, fixAvailable: f.fixAvailable,
            title: f.title, firstSeenAt: f.firstSeenAt, acknowledged: !!f.ackAt, pendingUpdate: pendingFor(f),
            rating: ratings.get(f.vulnId) ?? null,
          }));
        },
        async rate(list) {
          need('findings.rate');
          if (!Array.isArray(list) || list.length > 500) throw new Error('findings.rate takes a list of at most 500 ratings');
          const now = ctx.clock.now();
          for (const r of list) {
            if (!/^CVE-\d{4}-\d{4,}$/.test(r.vulnId ?? '')) throw new Error(`Only CVE ids can be rated: ${String(r.vulnId).slice(0, 40)}`);
            if (!['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'].includes(r.severity)) throw new Error(`Unknown severity for ${r.vulnId}`);
            if (r.score != null && !(Number.isFinite(r.score) && r.score >= 0 && r.score <= 10)) throw new Error(`A score is 0 to 10 (${r.vulnId})`);
            if (typeof r.source !== 'string' || !r.source.trim() || r.source.length > 40) throw new Error(`A rating needs a short source (${r.vulnId})`);
          }
          for (const r of list) {
            const row = {
              vulnId: r.vulnId, severity: r.severity, score: r.score ?? null, source: r.source.trim(),
              summary: (r.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 400), moduleId: id, updatedAt: now,
            };
            await ctx.db.insert(vulnRatings).values(row).onConflictDoUpdate({ target: vulnRatings.vulnId, set: row });
          }
          return list.length;
        },
      },

      store: createStore(ctx.db, id, () => ctx.clock.now()),

      files: {
        async info(fileId) {
          need('files.store');
          const f = await moduleFile(ctx, id, fileId);
          return f ? { id: f.id, name: f.name, size: f.size, sha256: f.sha256, isZip: f.isZip, createdAt: f.createdAt } : null;
        },
      },

      settings: {
        async get<T>(name: string, fallback: T): Promise<T> {
          checkName('Setting', name);
          const [row] = await ctx.db.select().from(settings).where(eq(settings.key, settingKey(id, name)));
          return row ? (row.value as T) : fallback;
        },
        async set(name, value) {
          checkName('Setting', name);
          const key = settingKey(id, name);
          await ctx.db.insert(settings).values({ key, value: value as object, updatedAt: ctx.clock.now() })
            .onConflictDoUpdate({ target: settings.key, set: { value: value as object, updatedAt: ctx.clock.now() } });
        },
      },

      http: {
        async endpoint(name) {
          need('net.endpoints');
          const ep = await readEndpoint(ctx, id, name);
          return ep ? { name, url: ep.url, hasSecret: !!ep.secret } : null;
        },
        async request(name, req) {
          need('net.endpoints');
          const ep = await readEndpoint(ctx, id, name);
          if (!ep) throw new Error(`The endpoint "${name}" is not set up`);
          if (req.path && !req.path.startsWith('/')) throw new Error('A request path must start with /');
          const base = new URL(ep.url);
          const url = new URL(`${base.pathname.replace(/\/+$/, '')}${req.path ?? ''}`, base);
          // Only the configured endpoint: same scheme, host and port.
          if (url.origin !== base.origin) throw new Error(`Requests for "${name}" must stay on ${base.origin}`);
          const headers: Record<string, string> = { ...(req.headers ?? {}) };
          if (req.secretHeader) {
            if (!ep.secret) throw new Error(`The endpoint "${name}" has no key set`);
            headers[req.secretHeader.header] = `${req.secretHeader.prefix ?? ''}${ctx.box.open(ep.secret, endpointKey(id, name))}`;
          }
          let res: Response;
          try {
            res = await fetch(url, {
              method: req.method ?? 'GET', headers, body: req.body, redirect: 'manual',
              signal: AbortSignal.timeout(req.timeoutMs ?? 60_000),
            });
          } catch (err) {
            // No header (and so no key) is part of a fetch error message, but redact anyway.
            throw new Error(redactSecrets(`${req.method ?? 'GET'} ${url.origin}${url.pathname} failed: ${errorMessage(err)}${(err as { cause?: Error }).cause ? ` (${(err as { cause: Error }).cause.message})` : ''}`));
          }
          const text = await readCapped(res, MAX_RESPONSE);
          const out: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            out[k] = v;
          });
          return { status: res.status, headers: out, text };
        },
        async jsonValues(name, req) {
          need('net.endpoints');
          const ep = await readEndpoint(ctx, id, name);
          if (!ep) throw new Error(`The endpoint "${name}" is not set up`);
          if (req.path && !req.path.startsWith('/')) throw new Error('A request path must start with /');
          const base = new URL(ep.url);
          const url = new URL(`${base.pathname.replace(/\/+$/, '')}${req.path ?? ''}`, base);
          if (url.origin !== base.origin) throw new Error(`Requests for "${name}" must stay on ${base.origin}`);
          let res: Response;
          try {
            res = await fetch(url, {
              method: 'GET', headers: { ...(req.headers ?? {}) }, redirect: 'manual',
              signal: AbortSignal.timeout(req.timeoutMs ?? 5 * 60_000),
            });
          } catch (err) {
            throw new Error(redactSecrets(`GET ${url.origin}${url.pathname} failed: ${errorMessage(err)}${(err as { cause?: Error }).cause ? ` (${(err as { cause: Error }).cause.message})` : ''}`));
          }
          const headers: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            headers[k] = v;
          });
          const values: Array<{ path: Array<string | number>; value: unknown }> = [];
          // Only a 200 is read; a redirect, a 304 or an error answer is reported by its status alone.
          if (res.status !== 200 || !res.body) {
            await res.body?.cancel().catch(() => undefined);
            return { status: res.status, headers, values, bytes: 0 };
          }
          const r = await selectJson(res.body, req.select, (path, value) => values.push({ path, value }), req.maxBytes ?? 128 * 1024 * 1024, req.maxDepth);
          return { status: res.status, headers, values, bytes: r.bytes };
        },
      },

      updates: {
        async pending() {
          need('updates.read');
          const rows = await ctx.db.select().from(targets).where(inArray(targets.kind, ['linux', 'windows']));
          const states = rows.length ? await ctx.db.select().from(targetStates).where(inArray(targetStates.targetId, rows.map((r) => r.id))) : [];
          const open = rows.length ? await ctx.db.select().from(pendingUpdates)
            .where(and(inArray(pendingUpdates.targetId, rows.map((r) => r.id)), isNull(pendingUpdates.resolvedAt), eq(pendingUpdates.subject, ''))) : [];
          return rows.map((t) => {
            const st = states.find((s) => s.targetId === t.id)?.state ?? null;
            return {
              targetId: t.id, targetName: t.name, kind: t.kind as 'linux' | 'windows',
              os: st?.os ? { id: st.os.id ?? '', codename: st.os.codename ?? null, version: st.os.version ?? '' } : null,
              packageManager: st?.packageManager ?? null,
              collectedAt: st?.collectedAt ?? null,
              updates: open.filter((u) => u.targetId === t.id).map((u) => ({
                id: u.id, name: u.name, currentVersion: u.currentVersion, newVersion: u.newVersion, security: u.security,
                heldAt: u.heldAt?.toISOString() ?? null, source: u.data.source ?? null, cves: u.data.cves ?? [], title: u.data.title ?? null,
              })),
            };
          });
        },
        async annotate(list) {
          need('updates.annotate');
          const CVE = /^CVE-\d{4}-\d{4,}$/;
          let n = 0;
          for (const f of list.slice(0, 20_000)) {
            const cves = [...new Set(f.cves.filter((c) => CVE.test(c)))].slice(0, 50_000);
            const kev = [...new Set(f.kev.filter((c) => cves.includes(c)))];
            const fetchedAt = new Date(f.fetchedAt);
            if (Number.isNaN(fetchedAt.getTime())) throw new Error('fetchedAt must be a time');
            const source = String(f.source).slice(0, 80);
            const [pu] = await ctx.db.select({ id: pendingUpdates.id }).from(pendingUpdates).where(eq(pendingUpdates.id, f.pendingUpdateId));
            if (!pu) continue;
            if (!cves.length) {
              await ctx.db.delete(updateFixes).where(and(eq(updateFixes.pendingUpdateId, f.pendingUpdateId), eq(updateFixes.moduleId, id)));
              continue;
            }
            const row = { pendingUpdateId: f.pendingUpdateId, cves, kev, source, fetchedAt, moduleId: id, updatedAt: ctx.clock.now() };
            await ctx.db.insert(updateFixes).values(row).onConflictDoUpdate({ target: updateFixes.pendingUpdateId, set: row });
            n++;
          }
          return n;
        },
      },

      async emit(e) {
        need('events.emit');
        checkName('Event type', e.type);
        await emitEvent(ctx, { ...e, type: `${id}.${e.type}`, targetId: e.targetId ?? null, mailNow: !!e.mailNow });
      },
      async createJob(input) {
        need('jobs.run');
        checkName('Job type', input.type);
        const row = await getTargetRow(ctx, input.targetId);
        const job = await createJob(ctx, {
          type: `${id}.${input.type}`, target: row, dryRun: !!input.dryRun, trigger: input.userId ? 'manual' : 'schedule',
          params: input.params ?? {}, createdBy: input.userId ?? null,
        });
        return { jobId: job.id };
      },
      async audit(action, details, userId) {
        checkName('Audit action', action);
        await audit(ctx, { userId, action: `module.${id}.${action}`, subjectType: 'module', subjectId: id, details });
      },

      // Item 33: one language model for the whole app; the module never sees its key.
      llm: {
        async config() {
          need('llm.use');
          const c = await getLlmConfig(ctx);
          return c ? { kind: c.kind, model: c.model, url: c.url, local: c.local, contextSize: c.contextSize, maxTokens: c.maxTokens } : null;
        },
        async chat(req) {
          need('llm.use');
          try {
            // The purpose always carries the module's id, so a module cannot pose as another (item 35b).
            const what = typeof req.purpose === 'string' && /^[a-z0-9-]{1,40}$/.test(req.purpose) ? req.purpose : 'chat';
            return await llmChat(ctx, { ...req, purpose: `${id}.${what}` });
          } catch (err) {
            throw new ModuleLlmError(errorMessage(err), err instanceof LlmUnavailable);
          }
        },
      },

      summary: {
        async period(from, to) {
          need('summary.read');
          const p = await collectPeriod(ctx, from, to);
          // As the overview's verdict: a failure that a later success of the same kind fixed no
          // longer waits for the owner (item 33: on the lab, eight old helper-install failures).
          const fixedLater = (j: (typeof p.finished)[number]) => p.finished.some((o) => o.status === 'succeeded' && !o.dryRun && o.type === j.type
            && o.targetName === j.targetName && o.subject === j.subject && o.finishedAt! > j.finishedAt!);
          const job = (j: (typeof p.finished)[number]) => ({
            jobId: j.id, target: j.targetName ?? 'a removed target', subject: j.subject, summary: j.summary ?? j.status, status: j.status,
            finishedAt: j.finishedAt!.toISOString(), link: `/jobs/${j.id}`,
          });
          const bySeverity: Record<string, number> = {};
          for (const f of p.openFix) bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
          const status = await computeStatus(ctx);
          return {
            from: from.toISOString(), to: to.toISOString(),
            patched: p.patched.map(job), rolledBack: p.rolledBack.map(job), failedOrStopped: p.failed.filter((j) => !fixedLater(j)).map(job),
            awaitingApproval: p.waiting.map((w) => ({ jobId: w.id, target: w.targetName ?? 'a removed target', subject: w.subject, since: w.createdAt.toISOString(), link: `/jobs/${w.id}` })),
            unreachable: p.unreachable.map((u) => ({ target: u.name, since: u.since.toISOString(), link: '/targets' })),
            heldBack: p.held.map((h) => ({ target: h.targetName, subject: h.subject, name: h.name, version: h.version, link: '/' })),
            openWithFix: {
              total: p.openFix.length, bySeverity,
              worst: p.openFix.slice(0, 20).map((f) => ({ id: f.vulnId, severity: f.severity, target: f.targetName, subject: f.subject, pkg: f.pkg, fixedVersion: f.fixed, link: '/findings' })),
            },
            reviewsDue: p.reviews.length,
            noRing: { ...p.noRing, link: '/rings' },
            attention: status.items.map((i) => ({ severity: i.severity, title: i.title, detail: i.detail, link: i.link })),
          };
        },
      },

      mail: {
        async send(m) {
          need('mail.send');
          if (!(await mailReady(ctx))) return { sent: false, reason: 'Mail is not set up or turned off (Settings, Mail)' };
          // "{{app:/jobs/<id>}}" becomes a link into the app (Settings, Mail: the app's address), or the path when none is set.
          const base = await mailBaseUrl(ctx);
          const text = m.text.replace(/\{\{app:(\/[^}\s]*)\}\}/g, (_, p: string) => (base ? `${base}${p}` : p));
          await sendMail(ctx, { subject: m.subject, text });
          await audit(ctx, { userId: null, action: `module.${id}.mail`, subjectType: 'module', subjectId: id, details: { subject: m.subject } });
          return { sent: true, reason: null };
        },
      },

      moduleActive: (other) => this.loaded.has(other),
    };
    return api;
  }
}

/**
 * A module's action source becomes a kind of work for the scheduler and a job type
 * with the core's chain (item 16.3). The module only describes; the core resolves
 * files and library scripts and runs everything through the zone's executor.
 */
function registerModuleActionSource(ctx: AppContext, moduleId: string, def: ModuleActionSource) {
  const type = `${moduleId}.${def.name}`;
  const detail = async (itemId: string, version: number): Promise<ModuleActionDetail> => {
    const d = await def.get(itemId, version);
    if (!d) throw new WorkError(`${def.title} ${itemId} has no version ${version}`);
    return d;
  };
  registerWorkKind({
    kind: type,
    title: def.title,
    jobType: type,
    async list() {
      return (await def.list()).map((i) => ({
        itemId: i.id, name: i.name, description: i.description, platforms: [i.platform], ops: i.ops,
        versions: i.versions.map((v) => ({ version: v.version, label: v.label, createdAt: v.createdAt.toISOString() })),
      }));
    },
    async describe(_c, what) {
      const d = await detail(what.itemId, what.version);
      const notes = [...(d.notes ?? [])];
      if (d.platform === 'windows') notes.push('Installs on Windows run as SYSTEM through the Windows helper (1.1.3 or later). Zip installs with a file rule and winget ran for real on Windows Server 2025; detection by a registry value or a command has only been verified against fakes (docs/verification-log.md).');
      return { label: `${def.title} ${d.name}, version ${what.version}`, name: d.name, version: what.version, platforms: [d.platform], params: [], summary: d.summary, ops: d.ops, notes };
    },
    async forTarget(_c, what) {
      const d = await detail(what.itemId, what.version);
      const op = what.op === 'uninstall' ? 'uninstall' : 'install';
      return {
        params: { itemId: what.itemId, version: what.version, op, name: d.name, label: `${op === 'install' ? 'install' : 'removal'} of ${d.name}` },
        stepTitles: { apply: `${op === 'install' ? 'Install' : 'Remove'} ${d.name}` },
      };
    },
  });
  registerActionJobType({
    type,
    title: def.title,
    async resolve(s) {
      const d = await detail(String(s.job.params.itemId), Number(s.job.params.version));
      return moduleActionToTarget(ctx, moduleId, d, s.job.params.op === 'uninstall' ? 'uninstall' : 'install', s.job);
    },
  });
}

/** The core's form of a module's action: library scripts and stored files are looked up here, never by the module. */
export async function moduleActionToTarget(ctx: AppContext, moduleId: string, d: ModuleActionDetail, op: 'install' | 'uninstall', job: { id: string; params: Record<string, unknown> }): Promise<TargetAction> {
  const a = d.action;
  const timeout = (t: number) => (Number.isInteger(t) && t >= 30 && t <= 6 * 3600 ? t : 1800);
  switch (a.kind) {
    case 'package':
      return { kind: 'package', op, name: a.name, version: a.version, timeoutSeconds: timeout(a.timeoutSeconds) };
    case 'winget':
      return { kind: 'winget', op, id: a.id, version: a.version, timeoutSeconds: timeout(a.timeoutSeconds) };
    case 'library-script': {
      if (op !== 'install') throw new Error(`${d.name} installs by a script and has no way to be removed`);
      const versionId = await scriptVersionId(ctx, a.scriptId, a.scriptVersion);
      const action = await scriptAction(ctx, job, versionId);
      return { ...action, op: 'install', detection: a.detection };
    }
    case 'zip': {
      const f = await moduleFile(ctx, moduleId, a.fileId);
      if (!f) throw new Error(`The zip of ${d.name} is not stored any more`);
      return {
        kind: 'zip', op, file: { id: f.id, name: f.name, sha256: f.sha256, size: f.size }, installCommand: a.installCommand, uninstallCommand: a.uninstallCommand,
        detection: a.detection, expectedExitCodes: a.expectedExitCodes, timeoutSeconds: timeout(a.timeoutSeconds),
      };
    }
  }
}

async function readEndpoint(ctx: Pick<AppContext, 'db'>, moduleId: string, name: string): Promise<StoredEndpoint | null> {
  checkName('Endpoint', name);
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, endpointKey(moduleId, name)));
  return (row?.value as StoredEndpoint | undefined) ?? null;
}

/** The owner sets an endpoint (URL and optional key) for a module; the key is sealed. */
export async function saveEndpoint(ctx: AppContext, userId: string, moduleId: string, name: string, input: { url: string; secret?: string | null }) {
  checkName('Endpoint', name);
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new ModuleRequestError(400, 'The address must be a URL like http://192.168.1.20:11434');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ModuleRequestError(400, 'The address must start with http:// or https://');
  if (url.username || url.password) throw new ModuleRequestError(400, 'Put the key in the key field, not in the address');
  const key = endpointKey(moduleId, name);
  const prev = await readEndpoint(ctx, moduleId, name);
  const secret = input.secret === undefined ? (prev?.secret ?? null) : input.secret ? ctx.box.seal(input.secret, key) : null;
  const value: StoredEndpoint = { url: url.toString().replace(/\/+$/, ''), secret };
  await ctx.db.insert(settings).values({ key, value, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: userId, updatedAt: ctx.clock.now() } });
  await audit(ctx, { userId, action: 'module.endpoint', subjectType: 'module', subjectId: moduleId, details: { name, url: value.url, keyChanged: input.secret !== undefined } });
  return { name, url: value.url, hasSecret: !!secret };
}

export async function listEndpoints(ctx: Pick<AppContext, 'db'>, moduleId: string) {
  const rows = await ctx.db.select().from(settings);
  const prefix = `module:${moduleId}:endpoint:`;
  return rows.filter((r) => r.key.startsWith(prefix)).map((r) => {
    const v = r.value as StoredEndpoint;
    return { name: r.key.slice(prefix.length), url: v.url, hasSecret: !!v.secret };
  });
}

/** Removes an endpoint and its key. */
export async function deleteEndpoint(ctx: AppContext, userId: string, moduleId: string, name: string) {
  await ctx.db.delete(settings).where(eq(settings.key, endpointKey(moduleId, name)));
  await audit(ctx, { userId, action: 'module.endpoint_delete', subjectType: 'module', subjectId: moduleId, details: { name } });
}

