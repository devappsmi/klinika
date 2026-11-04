import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;

/**
 * Connection pool for the application role (ucms_app).
 *
 * Pooling + RLS: the pool hands out whole connections per transaction, and TenantDb only
 * ever sets context with set_config(..., true) — transaction-local — so a connection
 * returned to the pool carries no tenant state. The same property is what makes an
 * external pooler in *transaction* mode (PgBouncer/pgcat) safe. Session mode is also
 * safe; statement mode is NOT and must never be used (BR-030).
 */
export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'ucms-api',
  });
  pool.on('error', (err) => {
    // Idle-client errors; the pool recovers. Never log query text here (NFR-013).
    console.error('[pg pool] idle client error:', err.message);
  });
  return pool;
}

export function createDb(pool: pg.Pool): Db {
  return drizzle(pool, { schema });
}
