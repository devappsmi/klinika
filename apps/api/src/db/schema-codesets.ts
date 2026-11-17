/**
 * Code sets bundled with UCMS (migration 0014, OD-05): shared reference data, the same for
 * every clinic — no organization_id, no RLS, read-only for the application role. Loaded by
 * src/db/codesets.ts from db/codesets/.
 */
import { boolean, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const systemCodeSystem = pgTable('system_code_system', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind', { enum: ['diagnosis', 'procedure', 'lab_order'] }).notNull(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  version: text('version').notNull(),
  publisher: text('publisher').notNull(),
  licence: text('licence').notNull(),
  current: boolean('current').notNull(),
  codeCount: integer('code_count').notNull(),
  sourceSha256: text('source_sha256').notNull(),
  loadedAt: ts('loaded_at').notNull().defaultNow(),
});

export const systemCode = pgTable('system_code', {
  id: uuid('id').primaryKey().defaultRandom(),
  systemId: uuid('system_id').notNull(),
  code: text('code').notNull(),
  display: text('display').notNull(),
  leaf: boolean('leaf').notNull(),
  search: text('search'),
});

export const systemCodeFavourite = pgTable('system_code_favourite', {
  organizationId: uuid('organization_id').notNull(),
  userId: uuid('user_id').notNull(),
  systemCodeId: uuid('system_code_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
