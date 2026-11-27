// Database schema. Column names are camelCase here and snake_case in Postgres
// (drizzle `casing: 'snake_case'`, set in db/index.ts and drizzle.config.ts).
import { sql } from 'drizzle-orm';
import {
  pgTable, uuid, text, timestamp, jsonb, index, uniqueIndex, bigserial, integer, boolean, real, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { TargetKind, TargetSettings, TargetState } from '../providers/types';
import type { Timing } from '../policy/timing';

const tz = () => timestamp({ withTimezone: true });

// ---------------------------------------------------------------------------
// Users and sessions. v1 has one local admin, but every action stores user ids.
// ---------------------------------------------------------------------------
export const users = pgTable('users', {
  id: uuid().primaryKey().defaultRandom(),
  username: text().notNull(),
  passwordHash: text().notNull(),
  createdAt: tz().notNull().defaultNow(),
  lastLoginAt: tz(),
  /**
   * Item 55: the second factor's secret, sealed (`user:<id>:totp`). Set and with no `totpEnabledAt`, the
   * owner is setting it up and it is not asked at sign-in yet.
   */
  totpSecret: text(),
  totpEnabledAt: tz(),
  /** The last time step a code was accepted for: a step is never accepted twice (RFC 6238 section 5.2). */
  totpLastStep: integer(),
}, (t) => [uniqueIndex('users_username_uq').on(sql`lower(${t.username})`)]);

export const sessions = pgTable('sessions', {
  /** sha256 of the cookie token; the token itself is never stored. */
  id: text().primaryKey(),
  /** Item 55: how the sessions list and "End" name a session; never the token or its hash. */
  publicId: uuid().notNull().defaultRandom(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: tz().notNull().defaultNow(),
  lastSeenAt: tz().notNull().defaultNow(),
  expiresAt: tz().notNull(),
  ip: text(),
  userAgent: text(),
  /** Item 55: when a code was last entered on this session before a dangerous action (it counts 5 minutes). */
  stepUpAt: tz(),
}, (t) => [index('sessions_user_idx').on(t.userId), uniqueIndex('sessions_public_id_uq').on(t.publicId)]);

/** Item 55: ten recovery codes per user, each used once; only an HMAC of each is kept. */
export const recoveryCodes = pgTable('recovery_codes', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: text().notNull(),
  createdAt: tz().notNull().defaultNow(),
  usedAt: tz(),
}, (t) => [uniqueIndex('recovery_codes_user_hash_uq').on(t.userId, t.codeHash)]);

export type SignInResult = 'success' | 'recovery_code' | 'code_asked' | 'wrong_password' | 'wrong_code' | 'unknown_user' | 'delayed';

/** Item 55: every sign-in attempt, kept 90 days. The user name as typed (at most 64 characters). */
export const signIns = pgTable('sign_ins', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  ts: tz().notNull().defaultNow(),
  username: text().notNull(),
  userId: uuid().references(() => users.id, { onDelete: 'set null' }),
  ip: text(),
  /** The user agent, shortened ("Firefox 133 on Linux"). */
  browser: text(),
  result: text().$type<SignInResult>().notNull(),
  /** The session it made (its public id), so the demo can show a visitor their own entries. */
  sessionId: uuid(),
}, (t) => [index('sign_ins_ts_idx').on(t.ts)]);

// ---------------------------------------------------------------------------
// Audit log: every action, with the user id (null = the system itself).
// ---------------------------------------------------------------------------
export const auditLog = pgTable('audit_log', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  ts: tz().notNull().defaultNow(),
  userId: uuid().references(() => users.id, { onDelete: 'set null' }),
  action: text().notNull(),
  subjectType: text(),
  subjectId: text(),
  details: jsonb().$type<Record<string, unknown>>(),
  ip: text(),
  /** Zone and executor of the action, when it touched a target (item 17). */
  zoneId: uuid(),
  executor: text(),
}, (t) => [index('audit_ts_idx').on(t.ts), index('audit_subject_idx').on(t.subjectType, t.subjectId)]);

// ---------------------------------------------------------------------------
// Zones (item 17): every target and credential belongs to exactly one zone.
// Credentials never cross zones. Each zone names the executor that opens its
// connections; today that is always the core itself ("core").
// ---------------------------------------------------------------------------
export const DEFAULT_ZONE_ID = '00000000-0000-4000-8000-000000000001';

export const zones = pgTable('zones', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  description: text().notNull().default(''),
  /** Optional tier label such as T0, T1, T2. */
  tier: text(),
  executor: text().notNull().default('core'),
  isDefault: boolean().notNull().default(false),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('zones_name_uq').on(sql`lower(${t.name})`)]);

// ---------------------------------------------------------------------------
// Settings: key/value. Secret values inside are encrypted by the settings module.
// ---------------------------------------------------------------------------
export const settings = pgTable('settings', {
  key: text().primaryKey(),
  value: jsonb().$type<unknown>().notNull(),
  updatedAt: tz().notNull().defaultNow(),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
});

// ---------------------------------------------------------------------------
// Credentials (item 2). The secret part is sealed JSON; public parts are plain.
// ---------------------------------------------------------------------------
export type CredentialKind = 'ssh_key' | 'proxmox_token';

export interface CredentialPublicInfo {
  keyType?: string;
  publicKey?: string;
  fingerprint?: string;
  generated?: boolean;
}

export const credentials = pgTable('credentials', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  kind: text().$type<CredentialKind>().notNull(),
  /** SSH user name, or the Proxmox token id (user@realm!name). */
  username: text().notNull(),
  zoneId: uuid().notNull().references(() => zones.id, { onDelete: 'restrict' }),
  /** Which executor holds the secret material. Today always "core". */
  secretHolder: text().notNull().default('core'),
  /** Sealed secret; null when the secret lives only on a remote executor. */
  secret: text(),
  publicInfo: jsonb().$type<CredentialPublicInfo>().notNull().default({}),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('credentials_name_uq').on(sql`lower(${t.name})`)]);

// ---------------------------------------------------------------------------
// Targets: things the owner added by address and credential.
// ---------------------------------------------------------------------------
export type TargetStatus = 'unknown' | 'ok' | 'warning' | 'untrusted' | 'unreachable' | 'auth_failed' | 'error';

export const targets = pgTable('targets', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  kind: text().$type<TargetKind>().notNull(),
  address: text().notNull(),
  port: integer().notNull().default(22),
  zoneId: uuid().notNull().references(() => zones.id, { onDelete: 'restrict' }),
  /** Null after a zone move broke the binding; the owner picks a new one. */
  credentialId: uuid().references(() => credentials.id, { onDelete: 'restrict' }),
  sshCredentialId: uuid().references(() => credentials.id, { onDelete: 'restrict' }),
  settings: jsonb().$type<TargetSettings>().notNull().default({}),
  status: text().$type<TargetStatus>().notNull().default('unknown'),
  statusMessage: text(),
  facts: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  lastCheckedAt: tz(),
  lastOkAt: tz(),
  /** Ring (item 6). Null = not patched automatically. */
  ringId: uuid().references((): AnyPgColumn => rings.id, { onDelete: 'set null' }),
  excluded: boolean().notNull().default(false),
  excludeReason: text(),
  excludedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  excludedAt: tz(),
  /** The Proxmox guest this target runs in (item 3); matched automatically unless set by hand. */
  guestItemId: uuid().references((): AnyPgColumn => inventoryItems.id, { onDelete: 'set null' }),
  guestLinkManual: boolean().notNull().default(false),
  lastDiscoveryAt: tz(),
  lastDiscoveryError: text(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
  updatedAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('targets_name_uq').on(sql`lower(${t.name})`)]);

// ---------------------------------------------------------------------------
// Rings (item 6): delay, deadline, maintenance window and mode. A ring may be
// limited to one zone (null = any zone).
// ---------------------------------------------------------------------------
export const rings = pgTable('rings', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  kind: text().notNull().default('custom'),
  description: text().notNull().default(''),
  delayDays: integer().notNull(),
  deadlineDays: integer().notNull(),
  mode: text().$type<'automatic' | 'approve'>().notNull(),
  window: jsonb().$type<{ days: number[]; start: string; durationMinutes: number }>().notNull(),
  sortOrder: integer().notNull().default(50),
  /** Item 47: updates that fix a known exploited vulnerability skip the waiting days (off by default). */
  fastKev: boolean().notNull().default(false),
  zoneId: uuid().references(() => zones.id, { onDelete: 'restrict' }),
  createdAt: tz().notNull().defaultNow(),
  updatedAt: tz().notNull().defaultNow(),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
}, (t) => [uniqueIndex('rings_name_uq').on(sql`lower(${t.name})`)]);

// ---------------------------------------------------------------------------
// Inventory (item 3): nodes, guests and containers found by discovery. New and
// vanished items are flagged; nothing is patched automatically without a ring.
// ---------------------------------------------------------------------------
export type InventoryKindDb = 'node' | 'vm' | 'lxc' | 'container';

export const inventoryItems = pgTable('inventory_items', {
  id: uuid().primaryKey().defaultRandom(),
  /** The target whose discovery found this item (a Proxmox or Docker target). */
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  kind: text().$type<InventoryKindDb>().notNull(),
  externalId: text().notNull(),
  name: text().notNull(),
  parentId: uuid().references((): AnyPgColumn => inventoryItems.id, { onDelete: 'set null' }),
  data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  firstSeenAt: tz().notNull().defaultNow(),
  lastSeenAt: tz().notNull().defaultNow(),
  vanishedAt: tz(),
  /** Flagged until the owner acknowledges it or gives it a ring. */
  isNew: boolean().notNull().default(true),
  acknowledgedAt: tz(),
  acknowledgedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  /** Containers have their own ring (item 6); a new container has none. */
  ringId: uuid().references((): AnyPgColumn => rings.id, { onDelete: 'set null' }),
  excluded: boolean().notNull().default(false),
  excludeReason: text(),
}, (t) => [
  uniqueIndex('inventory_items_uq').on(t.targetId, t.kind, t.externalId),
  index('inventory_items_parent_idx').on(t.parentId),
]);

// ---------------------------------------------------------------------------
// State (item 4): the last collected state per target, and every pending update
// with the date it was first seen (ring delays and deadlines count from there).
// ---------------------------------------------------------------------------
export const targetStates = pgTable('target_states', {
  targetId: uuid().primaryKey().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  /** Last attempt, successful or not. */
  attemptedAt: tz().notNull(),
  ok: boolean().notNull(),
  error: text(),
  /** Last successful state; kept when a later attempt fails. */
  state: jsonb().$type<TargetState>(),
  collectedAt: tz(),
  /**
   * First failed attempt since the last success; null while collection works.
   * "Unreachable for N hours" counts from here, so time the app itself was down is
   * not counted as an outage (item 19).
   */
  failingSince: tz(),
});

export const pendingUpdates = pgTable('pending_updates', {
  id: uuid().primaryKey().defaultRandom(),
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  /** '' for the target itself; the container name for container images. */
  subject: text().notNull().default(''),
  name: text().notNull(),
  newVersion: text().notNull().default(''),
  currentVersion: text(),
  security: boolean().notNull().default(false),
  severity: text(),
  data: jsonb().$type<{ advisories?: string[]; cves?: string[]; title?: string | null; source?: { name: string; version: string | null; currentVersion: string | null } | null }>().notNull().default({}),
  firstSeenAt: tz().notNull(),
  lastSeenAt: tz().notNull(),
  resolvedAt: tz(),
  /** Held back after a rollback (item 18b): this exact version is not offered again. */
  heldAt: tz(),
  heldByJobId: uuid(),
}, (t) => [
  uniqueIndex('pending_updates_uq').on(t.targetId, t.subject, t.name, t.newVersion),
  index('pending_updates_open_idx').on(t.targetId).where(sql`${t.resolvedAt} is null`),
]);

// ---------------------------------------------------------------------------
// Item 49: what is installed where. The current list per machine (from the state collection), the
// changes between two collections (never a full copy per collection), and per machine when its list
// was last read. A change is the app's when a job of the app explains it (services/installed.ts).
// ---------------------------------------------------------------------------
export const installedPackages = pgTable('installed_packages', {
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  /** dpkg or rpm architecture; on Windows the registry view (x64, x86); '' when none. */
  arch: text().notNull().default(''),
  version: text().notNull().default(''),
  /** Linux: the source package, when it differs from the name. */
  source: text(),
  /** Windows: the uninstall entry's Publisher. */
  publisher: text(),
  /** Windows: the entry's InstallDate (YYYY-MM-DD). */
  installedOn: text(),
  /** The collection that first saw this exact version here. */
  firstSeenAt: tz().notNull(),
}, (t) => [
  uniqueIndex('installed_packages_uq').on(t.targetId, t.name, t.arch, t.version),
  index('installed_packages_name_idx').on(sql`lower(${t.name})`),
]);

export const installedChanges = pgTable('installed_changes', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  arch: text().notNull().default(''),
  change: text().$type<'added' | 'removed' | 'changed'>().notNull(),
  fromVersion: text(),
  toVersion: text(),
  /** The collection that saw it, and the one before (the change happened in between). */
  seenAt: tz().notNull(),
  sinceAt: tz().notNull(),
  /** True when a job of the app explains it (a patch, a software install or removal, a rollback). */
  byApp: boolean().notNull(),
  jobId: uuid().references((): AnyPgColumn => jobs.id, { onDelete: 'set null' }),
  /** Why it counts as the app's ("patch", "install of 7-Zip", "rollback"); null when outside. */
  why: text(),
}, (t) => [
  index('installed_changes_target_idx').on(t.targetId, t.seenAt),
  index('installed_changes_seen_idx').on(t.seenAt),
]);

export const installedScans = pgTable('installed_scans', {
  targetId: uuid().primaryKey().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  source: text().$type<'dpkg' | 'rpm' | 'registry'>().notNull(),
  /** The last list read in full; changes are counted from here. */
  collectedAt: tz().notNull(),
  /** The collection before it (null until a second one). */
  previousAt: tz(),
  /** The first list: everything in it was there before the app looked. */
  baselineAt: tz().notNull(),
  count: integer().notNull(),
  /** The last list was incomplete (limit or cut output): nothing was taken as removed. */
  truncated: boolean().notNull().default(false),
  /** The last attempt, and its error when the list could not be read (the list is kept). */
  attemptedAt: tz().notNull(),
  error: text(),
  /**
   * Jobs whose change of the machine had ended when the last list was read: they explain nothing in a
   * later collection (exact even when two collections and a job share a timestamp).
   */
  settledJobIds: jsonb().$type<string[]>().notNull().default([]),
});

// ---------------------------------------------------------------------------
// Findings (item 5): vulnerabilities from the scanner (container images) and
// from pending security updates (hosts). Log findings (item 13) reuse the same
// acknowledge fields. Findings are never deleted: resolved ones keep a date.
// ---------------------------------------------------------------------------
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

export const findings = pgTable('findings', {
  id: uuid().primaryKey().defaultRandom(),
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  /** '' for the target itself; the container name for image findings. */
  subject: text().notNull().default(''),
  /** trivy, apt, dnf, wua (and later: log analysis). */
  source: text().notNull(),
  /** CVE id when known, otherwise the advisory (RHSA-..., KB...) or package update id. */
  vulnId: text().notNull(),
  pkg: text().notNull().default(''),
  installedVersion: text(),
  fixedVersion: text(),
  severity: text().$type<Severity>().notNull(),
  fixAvailable: boolean().notNull(),
  title: text(),
  data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  firstSeenAt: tz().notNull(),
  lastSeenAt: tz().notNull(),
  resolvedAt: tz(),
  ackBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ackAt: tz(),
  ackReason: text(),
  reviewAt: tz(),
}, (t) => [
  uniqueIndex('findings_uq').on(t.targetId, t.subject, t.source, t.vulnId, t.pkg),
  index('findings_open_idx').on(t.targetId).where(sql`${t.resolvedAt} is null`),
]);

/**
 * A public rating of a vulnerability (item 32, D-191): the NVD's severity and score and its one
 * line, attached by a module with `findings.rate` (the vulnerability watch). The scanner's own
 * severity stays on the finding; `findings.known()` gives both, so a module that writes about a
 * CVE says what the vulnerability watch's page says.
 */
/**
 * Item 47 (D-209): what a pending update fixes, as an official source says (Debian's security
 * tracker, Ubuntu's notices, Microsoft's update guide), and which of those CVEs are in CISA's catalogue
 * of known exploited vulnerabilities. Written by a module with `updates.annotate`; a row says only what
 * is known, from where and when, never that a machine is free of vulnerabilities.
 */
export const updateFixes = pgTable('update_fixes', {
  pendingUpdateId: uuid().primaryKey().references((): AnyPgColumn => pendingUpdates.id, { onDelete: 'cascade' }),
  cves: jsonb().$type<string[]>().notNull().default([]),
  /** The subset of `cves` in CISA's catalogue of known exploited vulnerabilities. */
  kev: jsonb().$type<string[]>().notNull().default([]),
  /** The source that said so ("Debian security tracker"). */
  source: text().notNull(),
  /** When that source's data was fetched. */
  fetchedAt: tz().notNull(),
  moduleId: text().notNull(),
  updatedAt: tz().notNull(),
}, (t) => [index('update_fixes_kev_idx').on(t.pendingUpdateId).where(sql`jsonb_array_length(${t.kev}) > 0`)]);

export const vulnRatings = pgTable('vuln_ratings', {
  vulnId: text().primaryKey(),
  severity: text().$type<Severity>().notNull(),
  score: real(),
  /** Who rated it ("NVD"). */
  source: text().notNull(),
  summary: text().notNull().default(''),
  moduleId: text().notNull(),
  updatedAt: tz().notNull(),
});

/**
 * Every call to the app's language model (item 35b): who asked, which model, and the tokens as
 * the provider reported them. Never the prompt or the answer.
 */
export const llmCalls = pgTable('llm_calls', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  at: tz().notNull(),
  /** 'ollama' | 'openai' | 'anthropic' */
  kind: text().notNull(),
  model: text().notNull(),
  /** Whether the address was on the owner's network at the time (local) or outside it (cloud). */
  local: boolean().notNull(),
  /** What the call was for: "reports.report", "log-analysis.analysis", "settings.test". */
  purpose: text().notNull(),
  /** 'ok', 'error' (the endpoint answered with an error), 'unavailable' (no answer). */
  outcome: text().notNull(),
  /** Null when the provider reported no count. */
  promptTokens: integer(),
  completionTokens: integer(),
  /** The provider's own usage numbers, as reported (numbers only). */
  usage: jsonb().$type<Record<string, number>>().notNull().default({}),
  durationMs: integer().notNull(),
}, (t) => [index('llm_calls_at_idx').on(t.at)]);

/** One scan per image digest, shared by every container that runs it. */
export const imageScans = pgTable('image_scans', {
  digestRef: text().primaryKey(),
  scannedAt: tz().notNull(),
  scanner: text().notNull(),
  scannerVersion: text().notNull(),
  ok: boolean().notNull(),
  error: text(),
  vulnerabilities: jsonb().$type<unknown[]>().notNull().default([]),
});

// ---------------------------------------------------------------------------
// Jobs (item 7): a general engine. A job has a type, one target (selections are
// split into one job per target, which also splits them per zone), parameters,
// a persisted memo, and steps. Everything survives a restart of the app.
// ---------------------------------------------------------------------------
export type JobStatus =
  | 'queued' | 'awaiting_approval' | 'running' | 'waiting'
  | 'succeeded' | 'failed' | 'rolled_back' | 'stopped' | 'cancelled';

export const jobs = pgTable('jobs', {
  id: uuid().primaryKey().defaultRandom(),
  type: text().notNull(),
  status: text().$type<JobStatus>().notNull(),
  dryRun: boolean().notNull().default(false),
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  /** '' for the target itself; the container name for container jobs. */
  subject: text().notNull().default(''),
  zoneId: uuid().notNull(),
  executor: text().notNull(),
  /** Jobs on the same Proxmox node never run at the same time. */
  nodeKey: text(),
  groupId: uuid(),
  trigger: text().$type<'policy' | 'manual' | 'schedule'>().notNull(),
  params: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  memo: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  plan: jsonb().$type<Record<string, unknown> | null>(),
  summary: text(),
  error: text(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  approvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  approvedAt: tz(),
  createdAt: tz().notNull().defaultNow(),
  runAfter: tz(),
  /** A policy job that has not started by this time is cancelled (window closed). */
  notAfter: tz(),
  startedAt: tz(),
  finishedAt: tz(),
  leaseOwner: text(),
  leaseUntil: tz(),
  /** The schedule and the run of it that created this job (item 16.1). */
  scheduleId: uuid().references((): AnyPgColumn => schedules.id, { onDelete: 'set null' }),
  scheduleRunId: uuid().references((): AnyPgColumn => scheduleRuns.id, { onDelete: 'set null' }),
}, (t) => [
  index('jobs_status_idx').on(t.status),
  index('jobs_target_idx').on(t.targetId, t.createdAt),
  index('jobs_schedule_idx').on(t.scheduleId, t.createdAt),
]);

export const jobSteps = pgTable('job_steps', {
  id: uuid().primaryKey().defaultRandom(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  seq: integer().notNull(),
  key: text().notNull(),
  title: text().notNull(),
  status: text().$type<'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'>().notNull(),
  attempt: integer().notNull().default(0),
  zoneId: uuid(),
  executor: text(),
  startedAt: tz(),
  finishedAt: tz(),
  output: jsonb().$type<Record<string, unknown> | null>(),
  error: text(),
}, (t) => [uniqueIndex('job_steps_uq').on(t.jobId, t.seq)]);

export const jobLogs = pgTable('job_logs', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  seq: integer(),
  ts: tz().notNull().defaultNow(),
  level: text().notNull().default('info'),
  message: text().notNull(),
}, (t) => [index('job_logs_job_idx').on(t.jobId, t.id)]);

/** Snapshots and backups taken as a safety net; deleted after the retention period. */
export const safetyNets = pgTable('safety_nets', {
  id: uuid().primaryKey().defaultRandom(),
  jobId: uuid().references(() => jobs.id, { onDelete: 'set null' }),
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  hypervisorTargetId: uuid().notNull(),
  node: text().notNull(),
  vmid: integer().notNull(),
  guestType: text().$type<'qemu' | 'lxc'>().notNull(),
  kind: text().$type<'snapshot' | 'backup'>().notNull(),
  /** Snapshot name, or backup volume id. */
  ref: text().notNull(),
  createdAt: tz().notNull(),
  expiresAt: tz().notNull(),
  deletedAt: tz(),
  deleteError: text(),
});

/** User-defined health checks per target (TCP, HTTP, command). */
export const healthChecks = pgTable('health_checks', {
  id: uuid().primaryKey().defaultRandom(),
  targetId: uuid().notNull().references((): AnyPgColumn => targets.id, { onDelete: 'cascade' }),
  subject: text().notNull().default(''),
  kind: text().$type<'tcp' | 'http' | 'command'>().notNull(),
  config: jsonb().$type<Record<string, unknown>>().notNull(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
});

/** Things the owner may need to hear about; the notifier (item 9) mails them. */
export const events = pgTable('events', {
  id: uuid().primaryKey().defaultRandom(),
  type: text().notNull(),
  severity: text().$type<'info' | 'warning' | 'critical'>().notNull(),
  jobId: uuid().references(() => jobs.id, { onDelete: 'set null' }),
  targetId: uuid().references((): AnyPgColumn => targets.id, { onDelete: 'set null' }),
  title: text().notNull(),
  body: text().notNull(),
  createdAt: tz().notNull().defaultNow(),
  /** Set once the notifier has handled the event (mailed, skipped or given up). */
  notifiedAt: tz(),
  dedupeKey: text(),
  /** Item 9: sent, failed, not_mailed (not a mail event), mail_off (mail not set up or off). */
  mailStatus: text().$type<'sent' | 'failed' | 'not_mailed' | 'mail_off'>(),
  mailError: text(),
  mailAttempts: integer().notNull().default(0),
  lastMailAttemptAt: tz(),
  /** Item 15: a module asked for this event to be mailed at once. */
  mailNow: boolean().notNull().default(false),
  /** Item 42: delivery to each notification channel (ntfy, Discord), by channel id. */
  channels: jsonb().$type<Record<string, { status: 'sent' | 'failed'; attempts: number; at: string; error: string | null } | { status: 'retry'; attempts: number; at: string; error: string | null }>>().notNull().default({}),
}, (t) => [index('events_pending_idx').on(t.createdAt).where(sql`${t.notifiedAt} is null`)]);

// ---------------------------------------------------------------------------
// Schedules (item 16.1): what runs (a pinned version of a script or a module's
// item), on which machines (resolved again at every run), and when (wall-clock
// time in the installation's time zone). The machines the owner last saw are kept:
// a machine that joins later waits for approval instead of running.
// ---------------------------------------------------------------------------
export interface ScheduleWhat {
  /** A registered kind of work: "script", or "<module>.<source>". */
  kind: string;
  itemId: string;
  /** The pinned version; the schedule runs it until the owner moves it. */
  version: number;
  /** Install or uninstall for packages; "run" for scripts. */
  op?: 'run' | 'install' | 'uninstall';
  /** Parameter values that are not secret (secret ones are sealed in `secrets`). */
  params?: Record<string, string>;
}

export type ScheduleTargeting =
  | { kind: 'targets'; ids: string[] }
  | { kind: 'ring'; ringId: string }
  | { kind: 'tag'; tag: string }
  | { kind: 'zone'; zoneId: string }
  | { kind: 'os'; os: 'linux' | 'windows' };

export const schedules = pgTable('schedules', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  description: text().notNull().default(''),
  /** False while paused. */
  enabled: boolean().notNull().default(true),
  what: jsonb().$type<ScheduleWhat>().notNull(),
  targeting: jsonb().$type<ScheduleTargeting>().notNull(),
  timing: jsonb().$type<Timing>().notNull(),
  /** Snapshot or verified backup first, health check after, rollback on failure. On by default. */
  safetyNet: boolean().notNull().default(true),
  /** Machines with no snapshot path run without approval (off by default). */
  allowWithoutSnapshot: boolean().notNull().default(false),
  /** When the app was down at a run time: skip (default) or run once when back. Never a backlog. */
  missedPolicy: text().$type<'skip' | 'run_once'>().notNull().default('skip'),
  /** The machines the owner saw and confirmed when saving. */
  confirmedTargetIds: jsonb().$type<string[]>().notNull().default([]),
  /** Sealed values of secret parameters, by name (context "schedule:<id>:secret:<name>"). */
  secrets: jsonb().$type<Record<string, string>>().notNull().default({}),
  nextRunAt: tz(),
  lastRunAt: tz(),
  /** Window schedules: the machines whose window has had its run. */
  state: jsonb().$type<{ windowDone?: string[] }>().notNull().default({}),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('schedules_name_uq').on(sql`lower(${t.name})`)]);

export interface ScheduleRunTarget {
  targetId: string;
  name: string;
  jobId: string | null;
  /** Why this machine has no job in this run, or what is special about its job. */
  note: string | null;
}

export const scheduleRuns = pgTable('schedule_runs', {
  id: uuid().primaryKey().defaultRandom(),
  scheduleId: uuid().notNull().references((): AnyPgColumn => schedules.id, { onDelete: 'cascade' }),
  /** scheduled, manual (Run now), dry_run (after saving), missed (the app was down), skipped (still running). */
  kind: text().$type<'scheduled' | 'manual' | 'dry_run' | 'missed' | 'skipped'>().notNull(),
  scheduledFor: tz(),
  createdAt: tz().notNull(),
  /** What ran: kind, item and version. */
  pin: text().notNull(),
  summary: text().notNull().default(''),
  targets: jsonb().$type<ScheduleRunTarget[]>().notNull().default([]),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
}, (t) => [index('schedule_runs_schedule_idx').on(t.scheduleId, t.createdAt)]);

// ---------------------------------------------------------------------------
// The script library (item 16.2). A script has versions; a saved version never
// changes (no update path exists), and a schedule pins one.
// ---------------------------------------------------------------------------
export interface ScriptParamDef {
  name: string;
  description: string;
  /** Plain default; null when there is none or the parameter is secret. */
  default: string | null;
  secret: boolean;
  required: boolean;
  /** A secret default, sealed (context "script_version:<id>:param:<name>"); never returned. */
  defaultSealed?: string | null;
}

export const scripts = pgTable('scripts', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  description: text().notNull().default(''),
  /** sh (Linux, as root) or powershell (Windows, as SYSTEM through the helper). */
  language: text().$type<'sh' | 'powershell'>().notNull(),
  /** Hidden from the pickers; schedules pinned to it still run. */
  archivedAt: tz(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('scripts_name_uq').on(sql`lower(${t.name})`)]);

export const scriptVersions = pgTable('script_versions', {
  id: uuid().primaryKey().defaultRandom(),
  scriptId: uuid().notNull().references(() => scripts.id, { onDelete: 'restrict' }),
  version: integer().notNull(),
  body: text().notNull(),
  params: jsonb().$type<ScriptParamDef[]>().notNull().default([]),
  expectedExitCodes: jsonb().$type<number[]>().notNull().default([0]),
  timeoutSeconds: integer().notNull().default(600),
  /** What changed in this version. */
  note: text().notNull().default(''),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('script_versions_uq').on(t.scriptId, t.version)]);

// ---------------------------------------------------------------------------
// Modules (item 15). Every module stores JSON records in collections of its own;
// the core scopes every read and write to the module's id. Module migrations
// (indexes, data changes) are recorded so each runs once.
// ---------------------------------------------------------------------------
export const moduleRecords = pgTable('module_records', {
  id: uuid().primaryKey().defaultRandom(),
  moduleId: text().notNull(),
  collection: text().notNull(),
  /** Optional unique key within the collection ("<target>:<day>"). */
  key: text(),
  ts: tz().notNull().defaultNow(),
  data: jsonb().$type<Record<string, unknown>>().notNull(),
}, (t) => [
  uniqueIndex('module_records_key_uq').on(t.moduleId, t.collection, t.key).where(sql`${t.key} is not null`),
  index('module_records_ts_idx').on(t.moduleId, t.collection, t.ts),
]);

/**
 * Files uploaded for a module (item 16.4: zip packages), stored under the data
 * directory by id. A stored file never changes; its SHA-256 and size are checked
 * whenever it is read, and again by the Windows helper before anything is extracted.
 */
export const storedFiles = pgTable('stored_files', {
  id: uuid().primaryKey(),
  moduleId: text().notNull(),
  name: text().notNull(),
  size: integer().notNull(),
  sha256: text().notNull(),
  /** Starts like a zip archive (PK\x03\x04). */
  isZip: boolean().notNull(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
}, (t) => [index('stored_files_module_idx').on(t.moduleId)]);

export const moduleMigrations = pgTable('module_migrations', {
  moduleId: text().notNull(),
  migrationId: text().notNull(),
  appliedAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('module_migrations_pk').on(t.moduleId, t.migrationId)]);

// ---------------------------------------------------------------------------
// Pinned SSH host keys and TLS certificate fingerprints (trust on first use,
// confirmed by the owner). Keyed by host and port, not by target, so a cluster's
// other nodes can be pinned too.
// ---------------------------------------------------------------------------
export const trustedIdentities = pgTable('trusted_identities', {
  id: uuid().primaryKey().defaultRandom(),
  kind: text().$type<'ssh' | 'tls'>().notNull(),
  host: text().notNull(),
  port: integer().notNull(),
  fingerprint: text().notNull(),
  trustedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  trustedAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('trusted_identities_uq').on(t.kind, t.host, t.port)]);
