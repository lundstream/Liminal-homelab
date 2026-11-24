// The core side of modules (item 15). It validates each manifest, asks the one
// entitlement function, honours the owner's enable/disable setting, and builds the
// API a module registers through. A module that is not enabled at startup adds
// nothing: no routes, jobs, pages, background work or weekly sections.
import { and, eq, isNull, notInArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { findings, moduleMigrations, pendingUpdates, settings, targets, targetStates } from '../db/schema';
import { createJob, emitEvent, registerJobType, type StepDef } from '../jobs/engine';
import { executorFor, getTargetRow, type TargetRow } from '../services/targets';
import type { PeriodicTask } from '../services/scheduler';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';
import { mayUse } from './entitlement';
import { checkName, createFieldIndex, createStore } from './records';
import {
  MODULE_API_VERSION, MODULE_PERMISSIONS, ModulePermissionError, ModuleRequestError,
  type ModuleApi, type ModuleBackgroundTask, type ModuleDefinition, type ModuleFinding, type ModuleJobType,
  type ModuleManifest, type ModuleMigration, type ModulePage, type ModulePermission, type ModuleRoute,
  type ModuleTarget, type OverviewCard, type WeeklySection,
} from './api';

const ENABLED_KEY = 'modules.enabled';
const ID = /^[a-z][a-z0-9-]{1,30}$/;
const MAX_RESPONSE = 8 * 1024 * 1024;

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
      const loaded: Loaded = { def, routes: [], migrations: [], pages: [], tasks: [], weekly: [], cards: [] };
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
      },

      store: createStore(ctx.db, id, () => ctx.clock.now()),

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
          const text = (await res.text()).slice(0, MAX_RESPONSE);
          const out: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            out[k] = v;
          });
          return { status: res.status, headers: out, text };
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
    };
    return api;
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

