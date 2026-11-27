// The script library (item 16.2): scripts with immutable versions, parameters with
// defaults (secret ones sealed), expected exit codes and a timeout. A schedule runs
// one pinned version through the core's job chain (jobs/action.ts). Decisions D-145
// to D-147.
import crypto from 'node:crypto';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import { scripts, scriptVersions, type ScriptParamDef } from '../db/schema';
import type { ActionParam, TargetAction } from '../providers/types';
import { registerActionJobType } from '../jobs/action';
import { registerWorkKind, WorkError, type WorkDescription, type WorkParam } from '../jobs/work';
import { openJobSecrets, useJobSecrets } from '../jobs/secrets';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../http/errors';

export const SCRIPT = 'script';
export type ScriptRow = typeof scripts.$inferSelect;
export type ScriptVersionRow = typeof scriptVersions.$inferSelect;

const MAX_BODY = 256 * 1024;
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
/** Environment names a parameter must not replace in a shell script (they change how the shell itself works). */
const RESERVED = /^(PATH|HOME|IFS|SHELL|USER|LOGNAME|PWD|OLDPWD|ENV|BASH_ENV|CDPATH|PS[1-4]|TERM|TMPDIR|HOSTNAME|UID|EUID|PPID|LANG|LC_\w*|LD_\w*|SUDO_\w*|LIMINAL_\w*)$/i;

export interface ScriptParamInput {
  name: string;
  description?: string;
  default?: string | null;
  secret?: boolean;
  required?: boolean;
  /** Secret parameters: keep the sealed default of the previous version. */
  keepDefault?: boolean;
}

export interface ScriptVersionInput {
  body: string;
  params?: ScriptParamInput[];
  expectedExitCodes?: number[];
  timeoutSeconds?: number;
  note?: string;
}

export interface ScriptInput extends ScriptVersionInput {
  name: string;
  description?: string;
  language: 'sh' | 'powershell';
}

const paramContext = (versionId: string, name: string) => `script_version:${versionId}:param:${name}`;

function validateVersion(input: ScriptVersionInput) {
  if (typeof input.body !== 'string' || !input.body.trim()) throw badRequest('The script is empty');
  if (Buffer.byteLength(input.body) > MAX_BODY) throw badRequest(`A script can be at most ${MAX_BODY / 1024} KB`);
  const codes = input.expectedExitCodes ?? [0];
  if (!Array.isArray(codes) || !codes.length || codes.length > 20 || codes.some((c) => !Number.isInteger(c) || c < -2147483648 || c > 4294967295)) {
    throw badRequest('Expected exit codes are whole numbers, for example 0, or 0 and 3010');
  }
  const t = input.timeoutSeconds ?? 600;
  if (!Number.isInteger(t) || t < 10 || t > 86400) throw badRequest('The timeout is 10 seconds to 24 hours');
  const seen = new Set<string>();
  for (const p of input.params ?? []) {
    if (!PARAM_NAME.test(p.name ?? '')) throw badRequest(`"${p.name}" is not a parameter name: letters, digits and _, starting with a letter or _`);
    if (RESERVED.test(p.name)) throw badRequest(`"${p.name}" would replace a variable the shell itself uses; choose another name`);
    const k = p.name.toLowerCase();
    if (seen.has(k)) throw badRequest(`The parameter "${p.name}" appears twice`);
    seen.add(k);
    if (p.secret && p.default && p.default.length < 4) throw badRequest(`The secret default of "${p.name}" is too short to be hidden reliably in output (at least 4 characters)`);
  }
}

function buildParams(ctx: AppContext, versionId: string, input: ScriptParamInput[], previous: ScriptParamDef[] | null, prevVersionId: string | null): ScriptParamDef[] {
  return input.map((p) => {
    const base = { name: p.name, description: (p.description ?? '').trim(), secret: !!p.secret, required: !!p.required };
    if (!p.secret) return { ...base, default: p.default?.length ? p.default : null, defaultSealed: null };
    let sealed: string | null = null;
    if (p.default) sealed = ctx.box.seal(p.default, paramContext(versionId, p.name));
    else if (p.keepDefault && previous && prevVersionId) {
      const old = previous.find((x) => x.name === p.name && x.secret && x.defaultSealed);
      if (old?.defaultSealed) sealed = ctx.box.seal(ctx.box.open(old.defaultSealed, paramContext(prevVersionId, p.name)), paramContext(versionId, p.name));
    }
    return { ...base, default: null, defaultSealed: sealed };
  });
}

export async function createScript(ctx: AppContext, userId: string, input: ScriptInput): Promise<{ script: ScriptRow; version: ScriptVersionRow }> {
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 80) throw badRequest('Give the script a name (at most 80 characters)');
  if (input.language !== 'sh' && input.language !== 'powershell') throw badRequest('The language is shell (Linux) or PowerShell (Windows)');
  validateVersion(input);
  const versionId = crypto.randomUUID();
  try {
    return await ctx.db.transaction(async (tx) => {
      const [script] = await tx.insert(scripts).values({ name, description: input.description?.trim() ?? '', language: input.language, createdBy: userId, createdAt: ctx.clock.now() }).returning();
      const [version] = await tx.insert(scriptVersions).values({
        id: versionId, scriptId: script.id, version: 1, body: input.body, params: buildParams(ctx, versionId, input.params ?? [], null, null),
        expectedExitCodes: input.expectedExitCodes ?? [0], timeoutSeconds: input.timeoutSeconds ?? 600, note: input.note?.trim() || 'First version',
        createdBy: userId, createdAt: ctx.clock.now(),
      }).returning();
      await audit(ctx, { userId, action: 'script.create', subjectType: 'script', subjectId: script.id, details: { name, language: input.language, version: 1, params: version.params.map((p) => p.name) } });
      return { script, version };
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A script named "${name}" already exists`);
    throw err;
  }
}

/** A new version: the earlier ones stay exactly as they were (no update path exists). */
export async function addScriptVersion(ctx: AppContext, userId: string, scriptId: string, input: ScriptVersionInput): Promise<ScriptVersionRow> {
  const script = await getScript(ctx, scriptId);
  validateVersion(input);
  const [latest] = await ctx.db.select().from(scriptVersions).where(eq(scriptVersions.scriptId, scriptId)).orderBy(desc(scriptVersions.version)).limit(1);
  const versionId = crypto.randomUUID();
  const next = (latest?.version ?? 0) + 1;
  const [version] = await ctx.db.insert(scriptVersions).values({
    id: versionId, scriptId, version: next, body: input.body,
    params: buildParams(ctx, versionId, input.params ?? [], latest?.params ?? null, latest?.id ?? null),
    expectedExitCodes: input.expectedExitCodes ?? [0], timeoutSeconds: input.timeoutSeconds ?? 600, note: input.note?.trim() ?? '',
    createdBy: userId, createdAt: ctx.clock.now(),
  }).returning();
  await audit(ctx, { userId, action: 'script.version', subjectType: 'script', subjectId: scriptId, details: { name: script.name, version: next, note: version.note } });
  return version;
}

export async function updateScriptInfo(ctx: AppContext, userId: string, id: string, patch: { name?: string; description?: string; archived?: boolean }): Promise<ScriptRow> {
  const s = await getScript(ctx, id);
  const set: Partial<typeof scripts.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name || name.length > 80) throw badRequest('Give the script a name (at most 80 characters)');
    set.name = name;
  }
  if (patch.description !== undefined) set.description = patch.description.trim();
  if (patch.archived !== undefined) set.archivedAt = patch.archived ? ctx.clock.now() : null;
  try {
    const [row] = await ctx.db.update(scripts).set(set).where(eq(scripts.id, id)).returning();
    await audit(ctx, { userId, action: 'script.update', subjectType: 'script', subjectId: id, details: { name: s.name, fields: Object.keys(set) } });
    return row;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A script named "${patch.name}" already exists`);
    throw err;
  }
}

export async function getScript(ctx: AppContext, id: string): Promise<ScriptRow> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound('Script not found');
  const [row] = await ctx.db.select().from(scripts).where(eq(scripts.id, id));
  if (!row) throw notFound('Script not found');
  return row;
}

/** Parameters as the API shows them: a secret default is never returned, only that it exists. */
export function publicParams(params: ScriptParamDef[]): WorkParam[] {
  return params.map((p) => ({
    name: p.name, description: p.description, default: p.secret ? null : p.default, secret: p.secret, required: p.required,
    hasDefault: p.secret ? !!p.defaultSealed : p.default !== null && p.default !== '',
  }));
}

export async function scriptViews(ctx: AppContext, opts: { includeArchived?: boolean } = {}) {
  const rows = await ctx.db.select().from(scripts).where(opts.includeArchived ? undefined : isNull(scripts.archivedAt)).orderBy(asc(scripts.name));
  const versions = await ctx.db.select().from(scriptVersions).orderBy(desc(scriptVersions.version));
  return rows.map((s) => ({
    id: s.id, name: s.name, description: s.description, language: s.language, archived: !!s.archivedAt, createdAt: s.createdAt.toISOString(),
    versions: versions.filter((v) => v.scriptId === s.id).map((v) => ({
      id: v.id, version: v.version, note: v.note, body: v.body, params: publicParams(v.params), expectedExitCodes: v.expectedExitCodes,
      timeoutSeconds: v.timeoutSeconds, createdAt: v.createdAt.toISOString(),
    })),
  }));
}

async function versionOf(ctx: AppContext, scriptId: string, version: number): Promise<{ script: ScriptRow; v: ScriptVersionRow }> {
  if (!/^[0-9a-f-]{36}$/.test(scriptId)) throw new WorkError('That script does not exist');
  const [script] = await ctx.db.select().from(scripts).where(eq(scripts.id, scriptId));
  if (!script) throw new WorkError('That script does not exist any more');
  const [v] = await ctx.db.select().from(scriptVersions).where(and(eq(scriptVersions.scriptId, scriptId), eq(scriptVersions.version, version)));
  if (!v) throw new WorkError(`${script.name} has no version ${version}`);
  return { script, v };
}

const lang = (l: 'sh' | 'powershell') => (l === 'sh' ? 'Shell' : 'PowerShell');

export function describeScript(script: ScriptRow, v: ScriptVersionRow): WorkDescription {
  const lines = v.body.split('\n').length;
  return {
    label: `Script ${script.name}, version ${v.version}`, name: script.name, version: v.version,
    platforms: [script.language === 'sh' ? 'linux' : 'windows'], params: publicParams(v.params),
    summary: `${lang(script.language)} script, ${lines} line${lines === 1 ? '' : 's'}, run as ${script.language === 'sh' ? 'root' : 'SYSTEM'}; exit ${v.expectedExitCodes.join(' or ')} expected; stopped after ${v.timeoutSeconds} s`,
    ops: ['run'],
    notes: script.language === 'powershell'
      ? ['PowerShell scripts run as SYSTEM through the Windows helper (ran for real on Windows Server 2025, with a secret and a failing version rolled back; docs/verification-log.md).']
      : [],
  };
}

/** The id of one version of a script (installs by script, item 16.3). */
export async function scriptVersionId(ctx: AppContext, scriptId: string, version: number): Promise<string> {
  const { v } = await versionOf(ctx, scriptId, version);
  return v.id;
}

/** The action of a script job, with its parameter values; secret ones opened and registered for redaction. */
export async function scriptAction(ctx: AppContext, job: { id: string; params: Record<string, unknown> }, versionId: string): Promise<Extract<TargetAction, { kind: 'script' }>> {
  const [v] = await ctx.db.select().from(scriptVersions).where(eq(scriptVersions.id, versionId));
  if (!v) throw new Error('The script version of this job does not exist any more');
  const [script] = await ctx.db.select().from(scripts).where(eq(scripts.id, v.scriptId));
  const plain = (job.params.values ?? {}) as Record<string, string>;
  const secrets = openJobSecrets(ctx, job);
  const params: ActionParam[] = [];
  for (const p of v.params) {
    let value: string;
    if (p.secret) value = secrets[p.name] ?? (p.defaultSealed ? ctx.box.open(p.defaultSealed, paramContext(v.id, p.name)) : '');
    else value = plain[p.name] ?? p.default ?? '';
    if (p.required && !value) throw new Error(`The parameter ${p.name} has no value (set it on the schedule)`);
    params.push({ name: p.name, value, secret: p.secret });
  }
  useJobSecrets(job.id, params.filter((p) => p.secret).map((p) => p.value));
  return {
    kind: 'script', language: script.language, name: script.name, version: v.version, body: v.body, params,
    expectedExitCodes: v.expectedExitCodes, timeoutSeconds: v.timeoutSeconds, op: 'run',
  };
}

// The script job type and the "script" kind of work.
registerActionJobType({
  type: SCRIPT,
  title: 'Script',
  resolve: (s) => scriptAction(s.ctx, s.job, String(s.job.params.scriptVersionId)),
});

registerWorkKind({
  kind: SCRIPT,
  title: 'Script',
  jobType: SCRIPT,
  async list(ctx) {
    return (await scriptViews(ctx)).map((s) => ({
      itemId: s.id, name: s.name, description: s.description, platforms: [s.language === 'sh' ? 'linux' as const : 'windows' as const], ops: ['run' as const],
      versions: s.versions.map((v) => ({ version: v.version, label: `v${v.version}${v.note ? `: ${v.note}` : ''}`, createdAt: v.createdAt })),
    }));
  },
  async describe(ctx, what) {
    const { script, v } = await versionOf(ctx, what.itemId, what.version);
    return describeScript(script, v);
  },
  async forTarget(ctx, what) {
    const { script, v } = await versionOf(ctx, what.itemId, what.version);
    return {
      params: { scriptId: script.id, scriptVersionId: v.id, version: v.version, name: script.name, language: script.language, values: what.params ?? {}, label: `script ${script.name} v${v.version}` },
      stepTitles: { apply: `Run ${script.name} v${v.version}` },
    };
  },
});
