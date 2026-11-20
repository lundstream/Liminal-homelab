// Database schema. Column names are camelCase here and snake_case in Postgres
// (drizzle `casing: 'snake_case'`, set in db/index.ts and drizzle.config.ts).
import { sql } from 'drizzle-orm';
import {
  pgTable, uuid, text, timestamp, jsonb, index, uniqueIndex, bigserial, integer,
} from 'drizzle-orm/pg-core';
import type { TargetKind, TargetSettings } from '../providers/types';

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
}, (t) => [index('audit_ts_idx').on(t.ts), index('audit_subject_idx').on(t.subjectType, t.subjectId)]);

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
  secret: text().notNull(),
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
  credentialId: uuid().notNull().references(() => credentials.id, { onDelete: 'restrict' }),
  sshCredentialId: uuid().references(() => credentials.id, { onDelete: 'restrict' }),
  settings: jsonb().$type<TargetSettings>().notNull().default({}),
  status: text().$type<TargetStatus>().notNull().default('unknown'),
  statusMessage: text(),
  facts: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  lastCheckedAt: tz(),
  lastOkAt: tz(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: tz().notNull().defaultNow(),
  updatedAt: tz().notNull().defaultNow(),
}, (t) => [uniqueIndex('targets_name_uq').on(sql`lower(${t.name})`)]);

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
