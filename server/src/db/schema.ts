// Database schema. Column names are camelCase here and snake_case in Postgres
// (drizzle `casing: 'snake_case'`, set in db/index.ts and drizzle.config.ts).
import { sql } from 'drizzle-orm';
import {
  pgTable, uuid, text, timestamp, jsonb, index, uniqueIndex, bigserial,
} from 'drizzle-orm/pg-core';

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
