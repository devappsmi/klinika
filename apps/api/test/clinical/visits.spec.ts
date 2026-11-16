import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Visit register (PO request, 16 Nov 2026): the visits of all patients, searchable, by period, by status, or for one
 * patient, with a detail of where each visit stands. For people who may read clinical records (`clinical.read`).
 */
describe('visit register', () => {
  let h: Harness;
  let t: Tenant;
  let nurse: TestUser;
  const run = Date.now().toString(36);

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const sqlAsTenant = async (text: string, params: unknown[] = []) => {
    const c = appClient();
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
      const r = await c.query(text, params);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      await c.end();
    }
  };
  const makeUser = async (roleKey: string, name: string): Promise<TestUser> => {
    const email = `${roleKey}-${run}-${Math.random().toString(36).slice(2, 6)}@example.test`;
    const r = await as(t.admin, 'POST', '/v1/users', { email, displayName: name, roleIds: [t.roleIds[roleKey]] });
    expect(r.statusCode, r.body).toBe(201);
    const u: TestUser = { userId: json(r).user.id, email, password: json(r).temporaryPassword, roleKey, cookie: '' };
    u.cookie = await h.login(t, u);
    const pw = `${roleKey}-Passphrase-${run}!`;
    expect((await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: pw })).statusCode).toBe(204);
    u.password = pw;
    return u;
  };
  const newPatient = async (given: string, family: string) => {
    const r = await as(t.staff, 'POST', '/v1/patients', { givenName: given, familyName: family, sex: 'female', dateOfBirth: '1990-02-03', duplicatesReviewed: true });
    expect(r.statusCode, r.body).toBe(201);
    return json(r) as { id: string; mrn: string };
  };
  /** A visit for a patient. `sign` signs it (with a primary diagnosis); otherwise it is left in progress. */
  const visit = async (patientId: string, o: { sign?: boolean; complaint?: string; diagnosis?: string; by?: TestUser } = {}) => {
    const by = o.by ?? t.doctor;
    const e = json(await as(by, 'POST', '/v1/encounters', { patientId }));
    expect(e.id, JSON.stringify(e)).toBeTruthy();
    let rv = e.rowVersion as number;
    if (o.complaint || o.sign) {
      const u = await as(by, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: o.complaint ?? 'Cough', note: { objective: 'Chest clear', plan: 'Fluids' }, rowVersion: rv });
      rv = json(u).rowVersion;
    }
    if (o.diagnosis || o.sign) {
      const d = await as(by, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: o.diagnosis ?? 'Acute bronchitis' });
      expect(d.statusCode, d.body).toBe(201);
      rv = json(d).rowVersion;
    }
    return { id: e.id as string, rowVersion: rv, sign: () => as(by, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: rv }) };
  };
  const signed = async (patientId: string, o: { complaint?: string; diagnosis?: string; by?: TestUser } = {}) => {
    const v = await visit(patientId, { ...o, sign: true });
    const r = await v.sign();
    expect(r.statusCode, r.body).toBe(200);
    return v.id;
  };
  const list = async (query: string, by: TestUser = t.doctor) => {
    const r = await as(by, 'GET', `/v1/visits?${query}`);
    expect(r.statusCode, r.body).toBe(200);
    return json(r) as { total: number; patients: number; page: number; pageSize: number; patient: { id: string; mrn: string; displayName: string } | null; range: { from: string | null; to: string | null } | null; today: string | null; rows: Record<string, any>[] };
  };

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    nurse = await makeUser('nurse', `Nurse ${t.marker}`);
  });
  afterAll(() => h.close());

  it('lists the visits of all patients, newest first, with where each stands, and counts them', async () => {
    const a = await newPatient('Alma', `Zaiter${run}`);
    const b = await newPatient('Budi', `Zaiter${run}`);
    const v1 = await signed(a.id, { complaint: 'Cough for 3 days', diagnosis: 'Acute bronchitis' });
    const v2 = (await visit(a.id, { complaint: 'Follow-up cough' })).id; // still being written
    const v3 = await signed(b.id);

    const all = await list(`q=Zaiter${run}`);
    expect(all.total).toBe(3);
    expect(all.patients).toBe(2);
    expect(all.rows.map((r) => r.id)).toEqual([v3, v2, v1]); // newest first
    expect(all.rows.find((r) => r.id === v1)).toMatchObject({
      status: 'finalized',
      version: 1,
      patientId: a.id,
      mrn: a.mrn,
      patientName: `Alma Zaiter${run}`,
      chiefComplaint: 'Cough for 3 days',
      primaryDiagnosis: 'Acute bronchitis',
      practitionerName: `Dr ${t.marker}`,
      finalizedAt: expect.any(String),
    });
    expect(all.rows.find((r) => r.id === v2)).toMatchObject({ status: 'in_progress', finalizedAt: null, chiefComplaint: 'Follow-up cough' });
    // The default, with no filter at all, is every visit of the clinic: at least these three.
    expect((await list('pageSize=100')).total).toBeGreaterThanOrEqual(3);
  });

  it('searches by patient (name, MRN), practitioner, complaint and diagnosis; text with % or _ is taken literally', async () => {
    const p = await newPatient('Citra', `Wijaya${run}`);
    const v = await signed(p.id, { complaint: `Sore throat ${run}`, diagnosis: `Pharyngitis ${run}` });
    const ids = async (q: string) => (await list(`q=${encodeURIComponent(q)}`)).rows.map((r) => r.id);
    expect(await ids(`wijaya${run}`)).toContain(v); // case-insensitive name
    expect(await ids(p.mrn)).toContain(v); // MRN
    expect(await ids(`sore throat ${run}`)).toEqual([v]); // chief complaint
    expect(await ids(`pharyngitis ${run}`)).toEqual([v]); // diagnosis
    expect(await ids(`Dr ${t.marker}`)).toContain(v); // practitioner
    expect(await ids(`nobody-${run}-xyz`)).toEqual([]);
    // LIKE wildcards in the complaint/diagnosis/practitioner parts are escaped: `_` does not stand for any character.
    expect(await ids(`sore_throat ${run}`)).not.toContain(v);
    expect(await ids(`Sore%${run}`)).not.toContain(v);
  });

  it('text typed in the search box is taken literally (no wildcards), and odd input is refused or harmless, never a server error', async () => {
    const p = await newPatient('Lintang', `Wibowo${run}`);
    const v = await signed(p.id, { complaint: `Pain 100% sure ${run}` });
    const total = async (q: string) => (await list(`q=${encodeURIComponent(q)}`)).total;
    const ids = async (q: string) => (await list(`q=${encodeURIComponent(q)}`)).rows.map((r) => r.id);
    expect(await total('%')).toBe(1); // only the visit whose complaint really has a percent sign, not "everything"
    expect(await total('_')).toBe(0);
    expect(await ids(`Wibowo${run}`)).toContain(v); // (names also match loosely, by spelling: more than one is fine)
    expect(await ids(`100% sure ${run}`)).toContain(v); // a real percent sign is found
    expect(await total('2026-02-30')).toBe(0); // looks like a date but is not one: text, not a failing cast
    expect((await as(t.doctor, 'GET', '/v1/visits?q=%00x')).statusCode).toBe(400);
    expect((await as(t.doctor, 'GET', '/v1/visits?from=0000-01-01')).statusCode).toBe(400);
    expect((await as(t.doctor, 'GET', '/v1/visits?status=draft,draft,draft,draft,draft,draft,draft')).statusCode).toBe(200);
    // The patient search has the same box and the same rules.
    const found = (await as(t.doctor, 'GET', `/v1/patients?q=${encodeURIComponent('%')}`)).json() as unknown[];
    expect(found).toEqual([]);
    expect((await as(t.doctor, 'GET', '/v1/patients?q=2026-02-30')).statusCode).toBe(200);
  });

  it('limits the register to the sites the user works at', async () => {
    const code = `B${run.slice(-5).toUpperCase()}`;
    const mk = await as(t.admin, 'POST', '/v1/sites', { code, name: `Branch ${run}` });
    expect(mk.statusCode, mk.body).toBe(201);
    const branch = json(mk).id as string;
    const mainSite = ((await sqlAsTenant('select id from site where is_default limit 1')).rows[0] as { id: string }).id;
    const siteDoctor = async (siteId: string, label: string): Promise<TestUser> => {
      const email = `${label}-${run}@example.test`;
      const u = await as(t.admin, 'POST', '/v1/users', { email, displayName: `${label} doctor ${run}`, assignments: [{ roleId: t.roleIds.doctor, siteId }] });
      expect(u.statusCode, u.body).toBe(201);
      const d: TestUser = { userId: json(u).user.id, email, password: json(u).temporaryPassword, roleKey: 'doctor', cookie: '' };
      d.cookie = await h.login(t, d);
      const pw = `${label}-Passphrase-${run}!`;
      expect((await as(d, 'POST', '/v1/auth/password/change', { currentPassword: d.password, newPassword: pw })).statusCode).toBe(204);
      d.password = pw;
      return d;
    };
    const branchDoctor = await siteDoctor(branch, 'branch');
    const mainDoctor = await siteDoctor(mainSite, 'main');

    const p = await newPatient('Mawar', `Sari${run}`);
    const atMain = await signed(p.id); // at the default site
    const e = json(await as(branchDoctor, 'POST', '/v1/encounters', { patientId: p.id, siteId: branch }));
    expect(e.id, JSON.stringify(e)).toBeTruthy();
    expect(e.siteId ?? branch).toBe(branch);

    const seen = async (u: TestUser) => (await list(`patientId=${p.id}`, u)).rows.map((r) => r.id).sort();
    expect(await seen(branchDoctor)).toEqual([e.id]); // only the branch's visit
    expect(await seen(mainDoctor)).toEqual([atMain]); // the doctor at the default site does not see the branch's
    expect(await seen(t.admin)).toEqual([atMain, e.id].sort()); // an account for all sites: both
    expect(await seen(t.doctor)).toEqual([atMain, e.id].sort());
    expect((await as(branchDoctor, 'GET', `/v1/visits/${atMain}`)).statusCode).toBe(404);
    expect((await as(mainDoctor, 'GET', `/v1/visits/${e.id}`)).statusCode).toBe(404);
    expect((await as(branchDoctor, 'GET', `/v1/visits/${e.id}`)).statusCode).toBe(200);
    // Asking for a site one does not work at is refused, as elsewhere.
    expect((await as(branchDoctor, 'GET', `/v1/visits?siteId=${mainSite}`)).statusCode).toBe(403);
  });

  it('shows one patient\'s visits, and names the patient; an unknown or foreign patient is not found', async () => {
    const p = await newPatient('Dewi', `Anggraini${run}`);
    const other = await newPatient('Eko', `Anggraini${run}`);
    const v1 = await signed(p.id);
    const v2 = await signed(p.id);
    await signed(other.id);
    const r = await list(`patientId=${p.id}`);
    expect(r.rows.map((x) => x.id)).toEqual([v2, v1]);
    expect(r.total).toBe(2);
    expect(r.patients).toBe(1);
    expect(r.patient).toEqual({ id: p.id, mrn: p.mrn, displayName: `Dewi Anggraini${run}` });
    expect((await as(t.doctor, 'GET', `/v1/visits?patientId=${randomUUID()}`)).statusCode).toBe(404);
    expect((await as(t.doctor, 'GET', `/v1/visits?patientId=${h.tenantB.clinical.patientId}`)).statusCode).toBe(404);
    expect((await as(t.doctor, 'GET', '/v1/visits?patientId=not-a-uuid')).statusCode).toBe(400);
  });

  it('filters by status (one or several); the six statuses are the encounter statuses', async () => {
    const p = await newPatient('Fajar', `Hidayat${run}`);
    const done = await signed(p.id);
    const open = (await visit(p.id)).id;
    const cancelled = (await visit(p.id)).id;
    expect((await as(t.doctor, 'POST', `/v1/encounters/${cancelled}/cancel`, { reason: 'Opened by mistake' })).statusCode).toBe(200);
    const closed = await signed(p.id);
    expect((await as(t.doctor, 'POST', `/v1/encounters/${closed}/close`)).statusCode).toBe(200);

    const by = async (status: string) => (await list(`patientId=${p.id}&status=${status}`)).rows.map((r) => r.id).sort();
    expect(await by('finalized')).toEqual([done]);
    expect(await by('in_progress')).toEqual([open]);
    expect(await by('cancelled')).toEqual([cancelled]);
    expect(await by('closed')).toEqual([closed]);
    expect(await by('finalized,closed')).toEqual([done, closed].sort());
    expect(await by('draft')).toEqual([]);
    expect((await list(`patientId=${p.id}`)).total).toBe(4);
    expect((await as(t.doctor, 'GET', `/v1/visits?status=bogus`)).statusCode).toBe(400);
  });

  it('filters by period in the site\'s calendar days, not the server\'s, and rejects impossible dates', async () => {
    const siteRow = (await sqlAsTenant('select id, timezone as tz from site where is_default limit 1')).rows[0] as { id: string; tz: string | null };
    const { id: siteId, tz } = siteRow;
    // A zone far from the server's, so a UTC-based day would be wrong for part of the day.
    await sqlAsTenant(`update site set timezone = 'Pacific/Kiritimati' where id = $1`, [siteId]);
    try {
      const p = await newPatient('Gita', `Kusuma${run}`);
      const today = (await list('period=today')).today as string;
      expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
      /** An open visit that began at 23:30 local time on the given local day. */
      const at = async (localDay: string) => {
        // started_at never changes once written (the database refuses it), so the visit is born at that time.
        const r = await sqlAsTenant(
          `insert into encounter (organization_id, site_id, patient_id, practitioner_user_id, status, started_at) values ($1, $2, $3, $4, 'in_progress', (($5::date + time '23:30') at time zone 'Pacific/Kiritimati')) returning id`,
          [t.id, siteId, p.id, t.doctor.userId, localDay],
        );
        return r.rows[0].id as string;
      };
      const yesterday = await at(day(-1));
      const lastWeek = await at(day(-6));
      const lastMonth = await at(day(-20));
      const old = await at(day(-60));
      const mine = async (q: string) => (await list(`patientId=${p.id}&${q}`)).rows.map((r) => r.id).sort();

      expect(await mine(`from=${day(-1)}&to=${day(-1)}`)).toEqual([yesterday]); // the local day, whatever the UTC date is
      expect(await mine(`from=${day(0)}&to=${day(0)}`)).toEqual([]);
      expect(await mine(`to=${day(-2)}`)).toEqual([lastWeek, lastMonth, old].sort());
      expect(await mine(`from=${day(-6)}`)).toEqual([yesterday, lastWeek].sort());
      expect(await mine('period=today')).toEqual([]);
      expect(await mine('period=7d')).toEqual([yesterday, lastWeek].sort()); // today and the six days before
      expect(await mine('period=30d')).toEqual([yesterday, lastWeek, lastMonth].sort());
      expect(await mine('period=all')).toEqual([yesterday, lastWeek, lastMonth, old].sort());
      expect(await mine('')).toEqual([yesterday, lastWeek, lastMonth, old].sort());
      const month = await mine('period=month');
      expect(month.includes(yesterday)).toBe(day(-1).slice(0, 7) === today.slice(0, 7));
      // The answer says which days it used.
      expect((await list('period=7d')).range).toEqual({ from: day(-6), to: today });
      expect((await list(`from=${day(-3)}`)).range).toEqual({ from: day(-3), to: null });
      expect((await list('period=all')).range).toBeNull();
      // Dates written out win over a preset.
      expect(await mine(`period=today&from=${day(-1)}&to=${day(-1)}`)).toEqual([yesterday]);

      for (const bad of ['from=2026-02-30', 'to=2026-13-01', 'from=yesterday', `from=${day(0)}&to=${day(-1)}`, 'period=forever']) {
        expect((await as(t.doctor, 'GET', `/v1/visits?${bad}`)).statusCode, bad).toBe(400);
      }
    } finally {
      await sqlAsTenant(`update site set timezone = $2 where id = $1`, [siteId, tz]);
    }
  });

  it('pages the list: stable order, the same total on every page, sizes within 1…100', async () => {
    const p = await newPatient('Hana', `Lestari${run}`);
    const ids = [await signed(p.id), await signed(p.id), await signed(p.id), await signed(p.id), await signed(p.id)];
    const newest = [...ids].reverse();
    const p1 = await list(`patientId=${p.id}&pageSize=2&page=1`);
    const p2 = await list(`patientId=${p.id}&pageSize=2&page=2`);
    const p3 = await list(`patientId=${p.id}&pageSize=2&page=3`);
    expect([p1.total, p2.total, p3.total]).toEqual([5, 5, 5]);
    expect([...p1.rows, ...p2.rows, ...p3.rows].map((r) => r.id)).toEqual(newest);
    expect([p1.rows.length, p2.rows.length, p3.rows.length]).toEqual([2, 2, 1]);
    expect((await list(`patientId=${p.id}&pageSize=2&page=4`)).rows).toEqual([]);
    for (const bad of ['pageSize=0', 'pageSize=101', 'page=0', 'page=abc']) expect((await as(t.doctor, 'GET', `/v1/visits?${bad}`)).statusCode, bad).toBe(400);
  });

  it('is for those who may read clinical records: doctor, nurse, administrator; not registration, cashier, pharmacy', async () => {
    const p = await newPatient('Indra', `Pratama${run}`);
    const v = await signed(p.id);
    for (const u of [t.doctor, nurse, t.admin]) {
      expect((await list(`patientId=${p.id}`, u)).rows.map((r) => r.id)).toEqual([v]);
      expect((await as(u, 'GET', `/v1/visits/${v}`)).statusCode).toBe(200);
    }
    for (const u of [t.staff, t.cashier, t.pharmacist]) {
      expect((await as(u, 'GET', `/v1/visits?patientId=${p.id}`)).statusCode).toBe(403);
      expect((await as(u, 'GET', `/v1/visits/${v}`)).statusCode).toBe(403);
    }
    // Another clinic's visit is simply not there.
    expect((await as(t.doctor, 'GET', `/v1/visits/${h.tenantB.clinical.encounterId}`)).statusCode).toBe(404);
    // And none of this clinic's visits shows in the other's register, however the search is worded.
    const b = await as(h.tenantB.doctor, 'GET', `/v1/visits?q=${encodeURIComponent(t.marker)}&period=all&pageSize=100`);
    expect(b.statusCode).toBe(200);
    expect(JSON.stringify(b.json())).not.toContain(t.marker);
    expect((b.json() as { rows: { id: string }[] }).rows.map((r) => r.id)).not.toContain(v);
  });

  it('reading it is logged without the search text', async () => {
    const p = await newPatient('Joko', `Santoso${run}`);
    const v = await signed(p.id);
    const secret = `Santoso${run}`;
    await list(`q=${secret}&patientId=${p.id}&status=finalized&period=all`);
    expect((await as(t.doctor, 'GET', `/v1/visits/${v}`)).statusCode).toBe(200);
    const events = json(await as(t.admin, 'GET', '/v1/audit-events?category=read&action=visit.list_viewed')) as unknown as { resourceType: string; resourceId: string | null; metadata: Record<string, any> }[];
    const mine = events.find((e) => e.metadata.filters?.query === true && e.metadata.filters?.patient === true);
    expect(mine).toBeTruthy();
    expect(mine).toMatchObject({ resourceType: 'patient', resourceId: p.id }); // one patient's visits: that patient is the resource
    expect(mine!.metadata).toMatchObject({ results: 1, total: 1, filters: { query: true, patient: true, statuses: 1 } });
    expect(JSON.stringify(events)).not.toContain(secret);
    const viewed = json(await as(t.admin, 'GET', `/v1/audit-events?category=read&action=visit.viewed&resourceId=${v}`)) as unknown as { metadata: Record<string, any> }[];
    expect(viewed).toHaveLength(1);
    expect(viewed[0]!.metadata).toMatchObject({ patientId: p.id, status: 'finalized' });
  });

  it('the detail tells where the visit stands: timeline, diagnoses, prescriptions, invoice (only to those who may read invoices)', async () => {
    const p = await newPatient('Kartika', `Dewanti${run}`);
    const ticket = json(await as(t.staff, 'POST', '/v1/queue', { patientId: p.id, practitionerUserId: t.doctor.userId }));
    expect((await as(t.doctor, 'POST', `/v1/queue/${ticket.id}/call`)).statusCode).toBe(200);
    const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id, queueTicketId: ticket.id }));
    expect(e.id, JSON.stringify(e)).toBeTruthy();
    const u = json(await as(t.doctor, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Cough', note: { objective: 'Clear', plan: 'Fluids' }, rowVersion: e.rowVersion }));
    const dx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Acute bronchitis' }));
    const sg = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: dx.rowVersion ?? u.rowVersion });
    expect(sg.statusCode, sg.body).toBe(200);
    // After sign-off: an addendum, a supplementary prescription (signed), an invoice.
    expect((await as(t.doctor, 'POST', `/v1/encounters/${e.id}/addenda`, { text: 'Patient called: better.' })).statusCode).toBe(201);
    const rx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/supplementary-prescriptions`, { reason: 'Forgot a mucolytic; patient called back', items: [{ medicationName: 'Ambroxol', strength: '30 mg', dose: 1, doseUnit: 'tablet', frequency: '3x daily', quantity: 15 }] }));
    expect((await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, overrideReason: 'Allergies not asked at the visit', rowVersion: rx.rowVersion })).statusCode).toBe(200);
    const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id }));
    expect(inv.id, JSON.stringify(inv)).toBeTruthy();

    const r = await as(t.doctor, 'GET', `/v1/visits/${e.id}`);
    expect(r.statusCode, r.body).toBe(200);
    const d = json(r);
    expect(d.visit).toMatchObject({ id: e.id, status: 'finalized', version: 1, practitionerName: `Dr ${t.marker}`, finalizedByName: `Dr ${t.marker}`, chiefComplaint: 'Cough', startedAt: expect.any(String), finalizedAt: expect.any(String), closedAt: null, cancelledAt: null });
    expect(d.patient).toMatchObject({ id: p.id, mrn: p.mrn, displayName: `Kartika Dewanti${run}` });
    expect(d.queue).toMatchObject({ label: ticket.label, arrivedAt: expect.any(String), calledAt: expect.any(String) });
    expect(d.diagnoses).toEqual([expect.objectContaining({ display: 'Acute bronchitis', rank: 'primary' })]);
    expect(d.versions).toEqual([expect.objectContaining({ version: 1, kind: 'final', signedByName: `Dr ${t.marker}` })]);
    expect(d.addenda).toHaveLength(2); // the written one and the one the supplementary prescription announced
    expect(d.addenda.filter((a: { supplementaryPrescriptionId: string | null }) => a.supplementaryPrescriptionId === rx.id)).toHaveLength(1);
    expect(d.prescriptions).toEqual([expect.objectContaining({ id: rx.id, status: 'finalized', supplementary: true, items: 1, dispenseStatus: 'finalized' })]);
    expect(d.invoice).toMatchObject({ id: inv.id, status: 'draft', paidMinor: 0, currency: expect.any(String) });
    expect(d.invoice.balanceMinor).toBe(d.invoice.totalMinor);
    // The text of the record is not in the detail (that is the consultation screen).
    expect(JSON.stringify(d)).not.toContain('Patient called: better.');
    expect(JSON.stringify(d)).not.toContain('Chest clear');

    // The nurse reads clinical records but not invoices: no invoice section.
    expect(json(await as(nurse, 'GET', `/v1/visits/${e.id}`)).invoice).toBeNull();

    // A visit cancelled by mistake says so, with its reason.
    const open = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
    expect((await as(t.doctor, 'POST', `/v1/encounters/${open.id}/cancel`, { reason: 'Opened by mistake' })).statusCode).toBe(200);
    expect(json(await as(t.doctor, 'GET', `/v1/visits/${open.id}`)).visit).toMatchObject({ status: 'cancelled', cancelReason: 'Opened by mistake', cancelledAt: expect.any(String) });
    expect((await as(t.doctor, 'GET', `/v1/visits/${randomUUID()}`)).statusCode).toBe(404);
    expect((await as(t.doctor, 'GET', '/v1/visits/not-a-uuid')).statusCode).toBe(400);
  });
});
