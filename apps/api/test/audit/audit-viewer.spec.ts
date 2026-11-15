import { QueryBuilder } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditSearchSchema, buildAuditSearch } from '../../src/audit/audit-search.js';
import { csvCell } from '../../src/common/csv.js';
import type { Tx } from '../../src/db/tenant-db.js';
import { appClient } from '../support/db.js';
import { getHarness, type Harness } from '../support/app.js';
import { ENDPOINTS } from '../tenant-isolation/registry.js';

/** Audit log viewer (FR-ADM-014, ticket hpf) — the question: "who did what to which object, when?" */
describe('audit log viewer (WS-4, hpf)', () => {
  let h: Harness;
  let db: pg.Client;
  beforeAll(async () => {
    h = await getHarness();
    db = appClient();
    await db.connect();
    // Some recognisable activity in tenant A.
    await h.as(h.tenantA.admin, { method: 'PATCH', url: '/v1/organization', payload: { phone: '+62 21 111' } });
    await h.as(h.tenantA.admin, { method: 'PATCH', url: '/v1/organization', payload: { phone: '+62 21 222' } });
    await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/sites', payload: { code: 'AUD1', name: 'Audit site' } });
  });
  afterAll(async () => {
    await db.end();
    await h.close();
  });

  const get = (url: string) => h.as(h.tenantA.admin, { method: 'GET', url });

  it('filters combine: person + category + action prefix + object type', async () => {
    const r = await get(`/v1/audit-events?actorEmail=${encodeURIComponent(h.tenantA.admin.email)}&category=change&action=site.*&resourceType=site`);
    expect(r.statusCode).toBe(200);
    const rows = r.json() as { action: string; category: string; resourceType: string; actorEmail: string; actorName: string }[];
    expect(rows.length).toBeGreaterThanOrEqual(2); // BR2 from the harness + AUD1
    for (const row of rows) {
      expect(row).toMatchObject({ category: 'change', resourceType: 'site', actorEmail: h.tenantA.admin.email });
      expect(row.action.startsWith('site.')).toBe(true);
      expect(row.actorName).toContain('Admin');
    }
    // A specific object by id.
    const org = await get(`/v1/audit-events?resourceType=organization&resourceId=${h.tenantA.id}&action=organization.updated`);
    expect((org.json() as unknown[]).length).toBeGreaterThanOrEqual(2);
  });

  it('a change carries old AND new values (for the side-by-side diff)', async () => {
    const [latest] = (await get('/v1/audit-events?action=organization.updated&limit=1')).json() as { oldValue: { phone: string }; newValue: { phone: string } }[];
    expect(latest!.oldValue.phone).toBe('+62 21 111');
    expect(latest!.newValue.phone).toBe('+62 21 222');
  });

  it('categories are separate filters (read access and break-glass have their own)', async () => {
    for (const c of ['auth', 'change', 'break_glass', 'read', 'legal']) {
      const rows = (await get(`/v1/audit-events?category=${c}&limit=200`)).json() as { category: string }[];
      expect(rows.every((r) => r.category === c), c).toBe(true);
    }
    expect((await get('/v1/audit-events?category=nonsense')).statusCode).toBe(400);
  });

  it('keyset pagination walks every row exactly once', async () => {
    // Category `change`: the administrator holds clinical.read, so a page that hands out clinical values records a read of its own
    // (category `read`, audit.clinical_viewed). That row would join the very list being walked; the changes are a fixed set.
    const all = (await get('/v1/audit-events?category=change&limit=500')).json() as { id: string }[];
    expect(all.length).toBeGreaterThan(7); // more than one page
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 100; i++) {
      const r = await get(`/v1/audit-events?category=change&limit=7${cursor ? `&before=${cursor}` : ''}`);
      seen.push(...(r.json() as { id: string }[]).map((x) => x.id));
      cursor = r.headers['x-next-cursor'] as string | undefined;
      if (!cursor) break;
    }
    expect(seen).toEqual(all.map((x) => x.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('the time range is always bounded: 30 days by default, at most 366', async () => {
    const r = await get('/v1/audit-events?limit=1');
    const from = Date.parse(r.headers['x-range-from'] as string);
    const to = Date.parse(r.headers['x-range-to'] as string);
    expect(Math.round((to - from) / 86_400_000)).toBe(30);
    expect((await get('/v1/audit-events?from=2024-01-01&to=2026-01-01')).statusCode).toBe(400);
    expect((await get('/v1/audit-events?from=2026-10-10&to=2026-10-01')).statusCode).toBe(400);
  });

  it('search uses partition pruning — a month-wide search touches at most two monthly partitions', async () => {
    const total = Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_inherits WHERE inhparent = 'audit_event'::regclass`)).rows[0]!.n);
    expect(total).toBeGreaterThanOrEqual(12);
    const scanned = async (from: string, to: string) => {
      const f = AuditSearchSchema.parse({ from, to, actorEmail: 'x@y.test', action: 'site.*', category: 'change' });
      const q = buildAuditSearch(new QueryBuilder() as unknown as Pick<Tx, 'select'>, f, 101).toSQL();
      await db.query('BEGIN');
      try {
        await db.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
        const plan = (await db.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (FORMAT JSON) ${q.sql}`, q.params as unknown[])).rows[0]!['QUERY PLAN'];
        const rels = new Set<string>();
        const walk = (n: unknown) => {
          if (Array.isArray(n)) n.forEach(walk);
          else if (n && typeof n === 'object') {
            const o = n as Record<string, unknown>;
            if (typeof o['Relation Name'] === 'string' && (o['Relation Name'] as string).startsWith('audit_event_')) rels.add(o['Relation Name'] as string);
            Object.values(o).forEach(walk);
          }
        };
        walk(plan);
        return [...rels];
      } finally {
        await db.query('ROLLBACK');
      }
    };
    expect(await scanned('2026-11-03T00:00:00Z', '2026-11-20T00:00:00Z')).toEqual(['audit_event_2026_11']);
    expect((await scanned('2026-10-20T00:00:00Z', '2026-11-19T00:00:00Z')).sort()).toEqual(['audit_event_2026_10', 'audit_event_2026_11']);
  });

  it('export: CSV of the same search, capped, and the export itself is audited', async () => {
    const r = await get('/v1/audit-events/export?category=change&resourceType=site');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="audit-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = r.body.trim().split('\r\n');
    expect(lines[0]).toBe('occurredAt,category,action,outcome,actorType,actorEmail,actorName,resourceType,resourceId,oldValue,newValue,metadata,ip,requestId,breakGlassId');
    expect(Number(r.headers['x-export-rows'])).toBe(lines.length - 1);
    expect(r.headers['x-export-truncated']).toBe('false');
    const ev = (await get('/v1/audit-events?action=audit.exported&limit=5')).json() as { metadata: { rows: number } }[];
    expect(ev[0]!.metadata.rows).toBe(lines.length - 1);
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });

  it('read-only: the API exposes no way to change or delete an entry', async () => {
    const auditRoutes = ENDPOINTS.filter((e) => e.url.startsWith('/v1/audit-events'));
    expect(auditRoutes.length).toBeGreaterThan(0);
    expect(auditRoutes.every((e) => e.method === 'GET')).toBe(true);
    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
      const r = await h.as(h.tenantA.admin, { method, url: `/v1/audit-events/${crypto.randomUUID()}`, payload: {} });
      expect(r.statusCode).toBe(404);
    }
  });

  it('a user without audit.read cannot search or export', async () => {
    for (const url of ['/v1/audit-events', '/v1/audit-events/export']) expect((await h.as(h.tenantA.staff, { method: 'GET', url })).statusCode).toBe(403);
  });
});
