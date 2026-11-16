import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../../src/config/env.js';
import { parseCsv, unzip } from '../../src/imports/tabular.js';
import { getHarness, type Harness, type Tenant } from '../support/app.js';

/**
 * Full data export (FR-PLT-015, BR-026): every table of the clinic, one consistent snapshot,
 * documented (schema.json, README.md), verifiable (manifest.json, SHA256SUMS), nothing of
 * another clinic, no credentials; audited; one at a time.
 */
describe('full data export (FR-PLT-015)', () => {
  let h: Harness;
  let a: Tenant;
  let b: Tenant;
  const sha = (x: Buffer) => createHash('sha256').update(x).digest('hex');
  const exportOf = async (t: Tenant, format: 'csv' | 'jsonl') => {
    const r = await h.as(t.admin, { method: 'POST', url: `/v1/data-export?format=${format}` });
    expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(String(r.headers['content-disposition'])).toMatch(new RegExp(`^attachment; filename="ucms-export-${t.slug}-\\d{8}-\\d{6}Z\\.zip"$`));
    return unzip(r.rawPayload);
  };
  const needles = (t: Tenant) => [t.id, t.siteId, t.marker, t.slug, t.admin.userId, t.admin.email, t.doctor.userId, t.clinical.patientId, t.clinical.encounterId, t.billing.invoiceId, t.billing.paymentId, t.pharmacy.dispenseId, ...Object.values(t.payers)].filter(Boolean) as string[];

  beforeAll(async () => {
    h = await getHarness();
    a = h.tenantA;
    b = h.tenantB;
  });

  it('describes what an export holds; only who may export sees it', async () => {
    const o = (await h.as(a.admin, { method: 'GET', url: '/v1/data-export' })).json() as { tables: { name: string }[]; excluded: string[] };
    const names = o.tables.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['organization', 'site', 'patient', 'encounter', 'invoice', 'payment', 'audit_event', 'patient_consent', 'data_import']));
    for (const x of ['auth_token', 'user_session', 'mfa_recovery_code', 'email_outbox', 'organization_directory', 'audit_event_2026_10', 'signup_request']) expect(names).not.toContain(x);
    expect(o.excluded).toEqual(expect.arrayContaining(['auth_token', 'user_session']));
    expect((await h.as(a.cashier, { method: 'GET', url: '/v1/data-export' })).statusCode).toBe(403);
    expect((await h.as(a.doctor, { method: 'POST', url: '/v1/data-export' })).statusCode).toBe(403);
  });

  it('test orders: results and the outside PDF reports are exported (the file as hex), described, and nothing of the other clinic', async () => {
    const files = await exportOf(a, 'csv');
    for (const f of ['diagnostic_test', 'diagnostic_test_analyte', 'partner_lab', 'diagnostic_order', 'diagnostic_result', 'diagnostic_attachment']) expect(files.has(`tables/${f}.csv`), f).toBe(true);
    const att = parseCsv(files.get('tables/diagnostic_attachment.csv')!.toString());
    const head = att[0]!.cells;
    const row = att.find((r) => r.cells[head.indexOf('id')] === a.orders.attachmentId)!;
    expect(row, 'the seeded report').toBeTruthy();
    expect(row.cells[head.indexOf('content_type')]).toBe('application/pdf');
    expect(row.cells[head.indexOf('data')]).toMatch(/^\\x25504446/); // "%PDF" as hex
    const readme = files.get('README.md')!.toString();
    expect(readme).toMatch(/\| `diagnostic_attachment` \| \d+ \| Outside PDF reports/); // described, not a blank cell
    expect(readme).toContain('Binary columns');
    const all = [...files.values()].map((x) => x.toString()).join('\n');
    const theirs = [b.orders.testId, b.orders.orderId, b.orders.resultedOrderId, b.orders.attachmentId, b.orders.labId];
    expect(theirs.filter((n) => all.includes(n))).toEqual([]);
    // JSON Lines carry the file too.
    const lines = (await exportOf(a, 'jsonl')).get('tables/diagnostic_attachment.jsonl')!.toString().trim().split('\n').map((l) => JSON.parse(l) as { id: string; data: string });
    expect(lines.find((l) => l.id === a.orders.attachmentId)!.data).toMatch(/^\\x25504446/);
  });

  it('CSV: one file per table, documented and verifiable, the clinic’s own rows only, no credentials', async () => {
    const files = await exportOf(a, 'csv');
    for (const f of ['tables/patient.csv', 'tables/organization.csv', 'tables/app_user.csv', 'tables/audit_event.csv', 'schema.json', 'README.md', 'manifest.json', 'SHA256SUMS']) expect(files.has(f), f).toBe(true);
    for (const f of files.keys()) expect(f).not.toMatch(/auth_token|user_session|mfa_recovery|email_outbox/);

    // Verifiable: the sums and the row counts are those of the files.
    const sums = files.get('SHA256SUMS')!.toString().trim().split('\n').map((l) => l.split('  ') as [string, string]);
    expect(sums.length).toBe(files.size - 2);
    for (const [hash, path] of sums) expect(sha(files.get(path)!), path).toBe(hash);
    const manifest = JSON.parse(files.get('manifest.json')!.toString()) as { exportedAt: string; files: { path: string; rows: number | null }[]; clinic: { slug: string } };
    expect(manifest.clinic.slug).toBe(a.slug);
    const patients = parseCsv(files.get('tables/patient.csv')!.toString());
    expect(manifest.files.find((f) => f.path === 'tables/patient.csv')!.rows).toBe(patients.filter((r) => r.cells.some(Boolean)).length - 1);

    // The clinic's own data — and nothing of the other clinic, anywhere in the archive.
    const head = patients[0]!.cells;
    const row = patients.find((r) => r.cells[head.indexOf('id')] === a.clinical.patientId)!;
    expect(row.cells[head.indexOf('family_name')]).toBe(`Patient${a.marker}`);
    expect(row.cells[head.indexOf('date_of_birth')]).toBe('1980-05-01');
    expect(row.cells[head.indexOf('created_at')]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?\+00:00$/);
    expect(head).not.toContain('name_search');
    const org = parseCsv(files.get('tables/organization.csv')!.toString());
    expect(org.filter((r) => r.cells.some(Boolean))).toHaveLength(2);
    const all = [...files.values()].map((x) => x.toString()).join('\n');
    expect(needles(b).filter((n) => all.includes(n))).toEqual([]);

    // No credentials: no password hash, no MFA secret.
    expect(parseCsv(files.get('tables/app_user.csv')!.toString())[0]!.cells).not.toEqual(expect.arrayContaining(['password_hash']));
    expect(all).not.toContain('$argon2');

    // Documented: every table with its columns, keys and references.
    const schema = JSON.parse(files.get('schema.json')!.toString()) as { tables: { name: string; primaryKey: string[]; columns: { name: string; type: string; nullable: boolean }[]; foreignKeys: { columns: string[]; references: { table: string } }[]; excludedColumns: string[] }[] };
    const pt = schema.tables.find((x) => x.name === 'patient')!;
    expect(pt.primaryKey).toEqual(['id']);
    expect(pt.columns.find((c) => c.name === 'date_of_birth')).toEqual({ name: 'date_of_birth', type: 'date', nullable: true });
    expect(pt.foreignKeys.map((f) => f.references.table)).toEqual(expect.arrayContaining(['site']));
    expect(schema.tables.find((x) => x.name === 'app_user')!.excludedColumns).toEqual(['password_hash', 'mfa_secret_enc', 'mfa_pending_secret_enc']);
    expect(files.get('README.md')!.toString()).toContain('An **empty cell is NULL**');

    const audit = (await h.as(a.admin, { method: 'GET', url: '/v1/audit-events?action=data.exported&limit=5' })).json() as { metadata: { format: string } }[];
    expect(audit[0]!.metadata.format).toBe('csv');
  });

  it('JSON Lines: one object per row, the same snapshot rules', async () => {
    const files = await exportOf(b, 'jsonl');
    const lines = files.get('tables/patient.jsonl')!.toString().trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.find((p) => p.id === b.clinical.patientId)).toMatchObject({ family_name: `Patient${b.marker}`, date_of_birth: '1980-05-01', organization_id: b.id });
    expect(String(lines[0]!.created_at)).toMatch(/\+00:00$/);
    const all = [...files.values()].map((x) => x.toString()).join('\n');
    expect(needles(a).filter((n) => all.includes(n))).toEqual([]);
  });

  it('one export at a time per clinic', async () => {
    const [r1, r2] = await Promise.all([h.as(a.admin, { method: 'POST', url: '/v1/data-export' }), h.as(a.admin, { method: 'POST', url: '/v1/data-export' })]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    expect([r1, r2].find((r) => r.statusCode === 409)!.json()).toMatchObject({ code: 'EXPORT_RUNNING' });
    // Released afterwards.
    expect((await h.as(a.admin, { method: 'POST', url: '/v1/data-export' })).statusCode).toBe(200);
  });

  it('switched off (DATA_EXPORT=off, the default since 26 Oct): not offered, and the UI is told', async () => {
    process.env.DATA_EXPORT = 'off';
    resetEnvCache();
    try {
      // 404 before anything else: signed in or not, allowed or not, valid query or not.
      for (const r of [
        await h.as(a.admin, { method: 'GET', url: '/v1/data-export' }),
        await h.as(a.admin, { method: 'POST', url: '/v1/data-export' }),
        await h.as(null, { method: 'POST', url: '/v1/data-export' }),
        await h.as(a.cashier, { method: 'GET', url: '/v1/data-export' }),
        await h.as(a.admin, { method: 'POST', url: '/v1/data-export?format=xml' }),
      ]) {
        expect(r.statusCode).toBe(404);
        expect(r.json()).toMatchObject({ code: 'FEATURE_OFF' });
      }
      expect((await h.as(a.admin, { method: 'GET', url: '/v1/auth/me' })).json()).toMatchObject({ features: { dataExport: false } });
    } finally {
      process.env.DATA_EXPORT = 'on';
      resetEnvCache();
    }
    expect((await h.as(a.admin, { method: 'GET', url: '/v1/auth/me' })).json()).toMatchObject({ features: { dataExport: true } });
  });
});
