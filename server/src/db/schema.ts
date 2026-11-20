// Database schema. Column names are camelCase here and snake_case in Postgres
// (drizzle `casing: 'snake_case'`, set in db/index.ts and drizzle.config.ts).
import { sql } from 'drizzle-orm';
import {
  pgTable, uuid, text, timestamp, jsonb, index, uniqueIndex, bigserial, integer, boolean, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { TargetKind, TargetSettings, TargetState } from '../providers/types';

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
}, (t) => [uniqueIndex('users_username_uq').on(sql`lower(${t.username})`)]);

export const sessions = pgTable('sessions', {
  /** sha256 of the cookie token; the token itself is never stored. */
  id: text().primaryKey(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: tz().notNull().defaultNow(),
  lastSeenAt: tz().notNull().defaultNow(),
  expiresAt: tz().notNull(),
  ip: text(),
  userAgent: text(),
}, (t) => [index('sessions_user_idx').on(t.userId)]);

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
  data: jsonb().$type<{ advisories?: string[]; cves?: string[]; title?: string | null }>().notNull().default({}),
  firstSeenAt: tz().notNull(),
  lastSeenAt: tz().notNull(),
  resolvedAt: tz(),
}, (t) => [
  uniqueIndex('pending_updates_uq').on(t.targetId, t.subject, t.name, t.newVersion),
  index('pending_updates_open_idx').on(t.targetId).where(sql`${t.resolvedAt} is null`),
]);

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
