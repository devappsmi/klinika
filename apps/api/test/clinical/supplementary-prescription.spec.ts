import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { supplementaryAddendum } from '../../src/clinical/prescriptions/prescriptions.js';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * A prescription written on a SIGNED visit (PO request, 16 Nov 2026, migration 0016): a medicine forgotten
 * at the visit. It carries a reason, is signed like any prescription, and is signed together with an addendum
 * on the visit that names it. Nothing signed is edited. The database refuses every shortcut around that.
 */
describe('supplementary prescription after sign-off', () => {
  let h: Harness;
  let t: Tenant;
  let doctor2: TestUser;
  const run = Date.now().toString(36);

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const setConfig = async (key: string, value: unknown) => {
    const r = await as(t.admin, 'PUT', `/v1/config/${key}`, { value });
    if (r.statusCode === 409 && json(r).code === 'CONFIG_UNCHANGED') return;
    expect(r.statusCode, r.body).toBeLessThan(300);
  };
  /** Raw SQL as the APP role inside tenant A's context — what the database alone allows. */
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
  const makeUser = async (roleId: string, roleKey: string, name: string): Promise<TestUser> => {
    const email = `${roleKey}-${run}-${Math.random().toString(36).slice(2, 6)}@example.test`;
    const r = await as(t.admin, 'POST', '/v1/users', { email, displayName: name, roleIds: [roleId] });
    expect(r.statusCode, r.body).toBe(201);
    const u: TestUser = { userId: json(r).user.id, email, password: json(r).temporaryPassword, roleKey, cookie: '' };
    u.cookie = await h.login(t, u);
    const pw = `${roleKey}-Passphrase-${run}!`;
    expect((await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: pw })).statusCode).toBe(204);
    u.password = pw;
    return u;
  };
  const newPatient = async () => {
    const r = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Supplement', familyName: `Person ${Math.random().toString(36).slice(2, 8)}`, sex: 'female', dateOfBirth: '1981-06-02', duplicatesReviewed: true });
    expect(r.statusCode, r.body).toBe(201);
    return json(r);
  };
  /** A visit signed by the doctor: returns the encounter id and its signed row version. */
  const signedVisit = async (by: TestUser = t.doctor, patientId?: string) => {
    const pid = patientId ?? (await newPatient()).id;
    const e = json(await as(by, 'POST', '/v1/encounters', { patientId: pid }));
    const u = json(await as(by, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Cough', note: { objective: 'Chest clear', plan: 'Fluids' }, rowVersion: e.rowVersion }));
    const dx = json(await as(by, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Acute bronchitis' }));
    const signed = await as(by, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: dx.rowVersion ?? u.rowVersion });
    expect(signed.statusCode, signed.body).toBe(200);
    return { id: e.id as string, patientId: pid as string, rowVersion: json(signed).rowVersion as number };
  };
  const line = (extra: Record<string, unknown> = {}) => ({ medicationName: 'Ambroxol', strength: '30 mg', dose: 1, doseUnit: 'tablet', frequency: '3x daily', route: 'oral', duration: 5, durationUnit: 'day', quantity: 15, ...extra });
  const REASON = 'Forgot to prescribe a mucolytic; patient called back';
  const supplement = (encounterId: string, extra: Record<string, unknown> = {}, by: TestUser = t.doctor) =>
    as(by, 'POST', `/v1/encounters/${encounterId}/supplementary-prescriptions`, { reason: REASON, items: [line()], ...extra });
  const sign = (rx: Record<string, any>, by: TestUser = t.doctor, extra: Record<string, unknown> = {}) =>
    as(by, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion, ...extra });
  const visit = async (id: string) => json(await as(t.doctor, 'GET', `/v1/encounters/${id}`));

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    doctor2 = await makeUser(t.roleIds.doctor!, 'doctor', `Dr Two ${t.marker}`);
  });
  afterAll(() => h.close());

  it('writes, signs and announces the prescription on the signed visit — nothing signed changes', async () => {
    const v = await signedVisit();
    const before = await visit(v.id);

    const made = await supplement(v.id);
    expect(made.statusCode, made.body).toBe(201);
    const rx = json(made);
    expect(rx).toMatchObject({ status: 'draft', supplementary: true, supplementaryReason: REASON, encounterRowVersion: null, number: expect.stringMatching(/^RX-\d{6}$/) });
    expect(rx.items).toHaveLength(1);

    // It is edited like any draft, and the allergy gate is the same one.
    const edited = json(await as(t.doctor, 'PUT', `/v1/prescriptions/${rx.id}/items`, { items: [line(), line({ medicationName: 'Salbutamol', strength: '2 mg' })], rowVersion: rx.rowVersion }));
    expect(edited).toMatchObject({ encounterRowVersion: null });
    expect(edited.items).toHaveLength(2);
    expect(json(await as(t.doctor, 'GET', `/v1/prescriptions/${rx.id}/allergy-check`))).toMatchObject({ overrideRequired: true }); // allergies never asked for this patient
    expect(json(await sign(edited)).code).toBe('ALLERGY_WARNING');
    expect((await visit(v.id)).addenda).toHaveLength(0); // a refused signature leaves no addendum behind

    const fin = await sign(edited, t.doctor, { overrideReason: 'Allergies not asked at the visit; tolerated before' });
    expect(fin.statusCode, fin.body).toBe(200);
    expect(json(fin)).toMatchObject({ status: 'finalized', supplementary: true, encounterRowVersion: null });

    const after = await visit(v.id);
    // The visit itself: same status, version, row version, signed versions; one addendum naming the prescription.
    expect(after.encounter).toMatchObject({ status: 'finalized', version: 1, rowVersion: before.encounter.rowVersion });
    expect(after.versions).toHaveLength(1);
    expect(after.addenda).toHaveLength(1);
    expect(after.addenda[0]).toMatchObject({ prescriptionId: rx.id, authorUserId: t.doctor.userId, text: expect.stringContaining(rx.number) });
    expect(after.addenda[0].text).toContain(REASON);
    expect(after.addenda[0].text).toContain('Ambroxol 30 mg; Salbutamol 2 mg');
    expect(after.prescriptions).toEqual([expect.objectContaining({ id: rx.id, status: 'finalized', supplementary: true, supplementaryReason: REASON })]);

    // The visit summary (built from the signed version) is unchanged, and carries the addendum.
    const summary = json(await as(t.doctor, 'GET', `/v1/encounters/${v.id}/summary`));
    expect(summary.version).toBe(1);
    expect(summary.content.prescriptions).toEqual([]);
    expect(summary.addenda).toEqual([expect.objectContaining({ text: expect.stringContaining(rx.number) })]);

    // The patient's history and the printed prescription show it.
    const hist = json(await as(t.doctor, 'GET', `/v1/patients/${v.patientId}/prescriptions`)) as unknown as { id: string; supplementary: boolean }[];
    expect(hist.find((x) => x.id === rx.id)).toMatchObject({ supplementary: true });
    expect((await as(t.doctor, 'GET', `/v1/prescriptions/${rx.id}/print`)).statusCode).toBe(200);

    // Audited: the creation (reason), the signature and the addendum.
    const events = async (action: string) => json(await as(t.admin, 'GET', `/v1/audit-events?action=${action}&resourceId=${action.startsWith('encounter') ? v.id : rx.id}`)) as unknown as { metadata: Record<string, unknown> }[];
    expect((await events('prescription.created'))[0]!.metadata).toMatchObject({ supplementary: true, encounterId: v.id });
    expect((await events('prescription.finalized'))[0]!.metadata).toMatchObject({ supplementary: true });
    expect((await events('encounter.addendum_added'))[0]!.metadata).toMatchObject({ supplementary: true, prescriptionId: rx.id });

    // The prescriber can still cancel it, with a reason, like any signed prescription.
    expect(json(await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/cancel`, { reason: 'Entered for the wrong patient' }))).toMatchObject({ status: 'cancelled', encounterRowVersion: null });
    expect((await visit(v.id)).encounter.rowVersion).toBe(before.encounter.rowVersion);
  });

  it('a reason of at least 10 characters is required; the visit must be signed (finalized or amended), not open, closed or cancelled', async () => {
    const v = await signedVisit();
    expect((await supplement(v.id, { reason: 'too short' })).statusCode).toBe(400);
    expect((await supplement(v.id, { reason: '   ' })).statusCode).toBe(400);
    expect((await supplement(v.id, { reason: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await supplement(v.id, { reason: '😀😀😀😀😀' })).statusCode).toBe(400); // ten UTF-16 units, five characters
    expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/supplementary-prescriptions`, { items: [] })).statusCode).toBe(400);

    const p = await newPatient();
    const open = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
    expect(json(await supplement(open.id))).toMatchObject({ code: 'ENCOUNTER_OPEN' });
    expect((await as(t.doctor, 'POST', `/v1/encounters/${open.id}/cancel`, { reason: 'Opened by mistake' })).statusCode).toBe(200);
    expect(json(await supplement(open.id))).toMatchObject({ code: 'ENCOUNTER_STATE' });

    const missing = await supplement(randomUUID());
    expect(missing.statusCode).toBe(404);

    // Amended: allowed.
    await setConfig('regulatory.correction_window_hours', 24);
    try {
      const a = await signedVisit();
      const fixed = await as(t.doctor, 'POST', `/v1/encounters/${a.id}/corrections`, { reason: 'Typo in plan', rowVersion: a.rowVersion, changes: { note: { plan: 'Fluids, rest' } } });
      expect(json(fixed).status, fixed.body).toBe('amended');
      const rx = json(await supplement(a.id));
      expect(rx).toMatchObject({ supplementary: true });
      expect((await sign(rx, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(200);
      expect((await visit(a.id)).encounter.status).toBe('amended');
    } finally {
      await setConfig('regulatory.correction_window_hours', 0);
    }

    // Closed: no.
    expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/close`)).statusCode).toBe(200);
    expect(json(await supplement(v.id))).toMatchObject({ code: 'ENCOUNTER_STATE' });
  });

  it('a visit with a draft supplementary prescription cannot be closed: sign or cancel it first', async () => {
    const v = await signedVisit();
    const rx = json(await supplement(v.id));
    expect(json(await as(t.doctor, 'POST', `/v1/encounters/${v.id}/close`))).toMatchObject({ code: 'ENCOUNTER_HAS_DRAFT_PRESCRIPTIONS' });
    expect((await visit(v.id)).encounter.status).toBe('finalized');
    expect(json(await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/cancel`, { reason: 'Not needed after all' })).status).toBe('cancelled');
    expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/close`)).statusCode).toBe(200);
    // Closed for good: nothing new can start, and a cancelled one stays cancelled.
    expect(json(await supplement(v.id))).toMatchObject({ code: 'ENCOUNTER_STATE' });
    expect(json(await as(t.doctor, 'PUT', `/v1/prescriptions/${rx.id}/items`, { items: [line()], rowVersion: rx.rowVersion })).code).toBe('PRESCRIPTION_LOCKED');
    // A signed supplementary prescription does not stop the closing.
    const w = await signedVisit();
    const signedRx = json(await supplement(w.id));
    expect((await sign(signedRx, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(200);
    expect((await as(t.doctor, 'POST', `/v1/encounters/${w.id}/close`)).statusCode).toBe(200);
  });

  it('a correction keeps supplementary prescriptions out of the signed versions: no draft is frozen into the record', async () => {
    await setConfig('regulatory.correction_window_hours', 24);
    try {
      const v = await signedVisit();
      const draft = json(await supplement(v.id));
      const done = json(await supplement(v.id, { reason: 'Second forgotten medicine, called by the patient' }));
      expect((await sign(done, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(200);
      const cur = await visit(v.id);
      const fixed = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/corrections`, { reason: 'Typo in plan', rowVersion: cur.encounter.rowVersion, changes: { note: { plan: 'Fluids, rest' } } });
      expect(fixed.statusCode, fixed.body).toBe(200);
      const versions = (await sqlAsTenant('select version, content from encounter_version where encounter_id = $1 order by version', [v.id])).rows as { version: number; content: { prescriptions: unknown[] } }[];
      expect(versions.map((r) => r.version)).toEqual([1, 2]);
      expect(versions[0]!.content.prescriptions).toEqual([]);
      expect(versions[1]!.content.prescriptions).toEqual([]);
      // The live view still lists both, and the summary of version 2 is built from the version.
      expect((await visit(v.id)).prescriptions.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining([draft.id, done.id]));
      expect(json(await as(t.doctor, 'GET', `/v1/encounters/${v.id}/summary`)).content.prescriptions).toEqual([]);
      // The draft written before the correction can still be signed on the amended visit.
      expect((await sign(draft, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(200);
    } finally {
      await setConfig('regulatory.correction_window_hours', 0);
    }
  });

  it('signing asks for the amend permission again, and signing twice at once writes one addendum', async () => {
    const role = await as(t.admin, 'POST', '/v1/roles', { key: `rx_amend_${run}`, name: 'Prescriber that may amend', permissions: ['prescriptions.create', 'clinical.amend', 'clinical.read', 'organization.read'] });
    expect(role.statusCode, role.body).toBe(201);
    const u = await makeUser(json(role).id, `rx_amend_${run}`, `Rx amend ${t.marker}`);
    const v = await signedVisit();
    const rx = json(await supplement(v.id, {}, u));
    expect(rx.status).toBe('draft');
    // The permission is taken away between starting and signing: the draft cannot be signed any more.
    const revoked = await as(t.admin, 'PATCH', `/v1/roles/${json(role).id}`, { name: 'Prescriber that may no longer amend', permissions: ['prescriptions.create', 'clinical.read', 'organization.read'] });
    expect(revoked.statusCode, revoked.body).toBe(200);
    // Changing a role ends its holders' sessions, so the old cookie is simply refused; signing in again shows the new rights.
    expect((await sign(rx, u, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(401);
    u.cookie = await h.login(t, u);
    const refused = await sign(rx, u, { overrideReason: 'Allergies not asked at the visit' });
    expect(refused.statusCode).toBe(403);
    expect(json(refused)).toMatchObject({ code: 'FORBIDDEN' });
    expect((await visit(v.id)).addenda).toHaveLength(0);

    // Two signatures at the same moment: one wins, the other finds it signed; one addendum.
    const w = await signedVisit();
    const rx2 = json(await supplement(w.id));
    const both = await Promise.all([sign(rx2, t.doctor, { overrideReason: 'Allergies not asked at the visit' }), sign(rx2, t.doctor, { overrideReason: 'Allergies not asked at the visit' })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await visit(w.id)).addenda).toHaveLength(1);
  });

  it('who: a prescriber who may amend signed records; a nurse, registration and a prescriber without that permission may not', async () => {
    const v = await signedVisit();
    expect((await supplement(v.id, {}, t.staff)).statusCode).toBe(403);
    expect((await supplement(v.id, {}, t.cashier)).statusCode).toBe(403);
    expect((await supplement(v.id, {}, t.pharmacist)).statusCode).toBe(403);

    const role = await as(t.admin, 'POST', '/v1/roles', { key: `rx_only_${run}`, name: 'Prescriber without amend', permissions: ['prescriptions.create', 'clinical.read', 'organization.read'] });
    expect(role.statusCode, role.body).toBe(201);
    const rxOnly = await makeUser(json(role).id, `rx_only_${run}`, `Rx only ${t.marker}`);
    const denied = await supplement(v.id, {}, rxOnly);
    expect(denied.statusCode).toBe(403);
    expect(json(denied)).toMatchObject({ code: 'FORBIDDEN' });

    // A colleague with the permission writes their own; the draft stays its prescriber's (BR-008).
    const mine = json(await supplement(v.id));
    const theirs = await supplement(v.id, {}, doctor2);
    expect(theirs.statusCode, theirs.body).toBe(201);
    expect(json(await sign(mine, doctor2)).code).toBe('NOT_PRESCRIBER');
    expect(json(await as(doctor2, 'POST', `/v1/prescriptions/${mine.id}/cancel`, { reason: 'x' })).code).toBe('NOT_PRESCRIBER');
    const clinicAdmin = await supplement(v.id, {}, t.admin); // the administrator holds every permission (PO, 15 Nov 2026)
    expect(clinicAdmin.statusCode, clinicAdmin.body).toBe(201);
  });

  it('the database holds the rule: no shortcut around the reason, the visit state or the addendum', async () => {
    const v = await signedVisit();
    const p = await newPatient();
    const open = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
    const insert = (encounterId: string, patientId: string, supplementary: boolean, reason: string | null, number: string) =>
      sqlAsTenant(
        `insert into prescription (organization_id, site_id, patient_id, encounter_id, prescriber_user_id, number, supplementary, supplementary_reason) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [t.id, t.siteId, patientId, encounterId, t.doctor.userId, number, supplementary, reason],
      );
    const n = () => `RX-SQL-${Math.random().toString(36).slice(2, 8)}`;

    // The reason is part of the flag.
    await expect(insert(v.id, v.patientId, true, null, n())).rejects.toMatchObject({ code: '23514' });
    await expect(insert(v.id, v.patientId, true, 'too short', n())).rejects.toMatchObject({ code: '23514' });
    // (an ordinary prescription with a reason, on an open visit where the trigger lets it through to the constraint)
    await expect(insert(open.id, p.id, false, REASON, n())).rejects.toMatchObject({ code: '23514' });
    // A supplementary prescription belongs on a signed visit; an ordinary one still only on an open visit.
    await expect(insert(open.id, p.id, true, REASON, n())).rejects.toMatchObject({ code: 'UC001' });
    await expect(insert(v.id, v.patientId, false, null, n())).rejects.toMatchObject({ code: 'UC001' });
    // The flag and the reason are fixed at birth.
    const rx = json(await supplement(v.id));
    await expect(sqlAsTenant(`update prescription set supplementary = false, supplementary_reason = null where id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
    await expect(sqlAsTenant(`update prescription set supplementary_reason = 'a different reason than before' where id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
    const ordinary = json(await as(t.doctor, 'POST', `/v1/encounters/${open.id}/prescriptions`, { items: [] }));
    await expect(sqlAsTenant(`update prescription set supplementary = true, supplementary_reason = $2 where id = $1`, [ordinary.id, REASON])).rejects.toMatchObject({ code: 'UC001' });

    // Signing without the addendum is refused, however the signature is dressed up.
    const signSql = `update prescription set status = 'finalized', finalized_at = now(), finalized_by = prescriber_user_id, allergy_review = '{"reviewedAt":"now"}' where id = $1`;
    await expect(sqlAsTenant(signSql, [rx.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('addendum') });
    // An addendum names only a draft supplementary prescription of its own visit.
    const addendum = (encounterId: string, rxId: string) =>
      sqlAsTenant(`insert into encounter_addendum (organization_id, encounter_id, text, author_user_id, prescription_id) values ($1, $2, 'forged', $3, $4)`, [t.id, encounterId, t.doctor.userId, rxId]);
    await expect(addendum(v.id, ordinary.id)).rejects.toMatchObject({ code: 'UC001' }); // not supplementary
    const other = await signedVisit();
    await expect(addendum(other.id, rx.id)).rejects.toMatchObject({ code: 'UC001' }); // another visit's prescription
    await expect(addendum(v.id, randomUUID())).rejects.toMatchObject({ code: 'UC001' }); // nothing there
    // With the addendum the same signature goes through (one transaction), and only once.
    const c = appClient();
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
      await c.query(`insert into encounter_addendum (organization_id, encounter_id, text, author_user_id, prescription_id) values ($1, $2, 'ok', $3, $4)`, [t.id, v.id, t.doctor.userId, rx.id]);
      await expect(c.query(`insert into encounter_addendum (organization_id, encounter_id, text, author_user_id, prescription_id) values ($1, $2, 'twice', $3, $4)`, [t.id, v.id, t.doctor.userId, rx.id])).rejects.toMatchObject({ code: '23505' });
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      await c.end();
    }
    // Signed supplementary prescriptions are as locked as any other, and an addendum cannot name one any more.
    const done = await sign2(rx);
    expect(done.status).toBe('finalized');
    await expect(sqlAsTenant(`update prescription set note = 'changed' where id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
    await expect(sqlAsTenant(`update prescription_item set quantity = 99 where prescription_id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
    await expect(addendum(v.id, rx.id)).rejects.toMatchObject({ code: 'UC001' });
    await expect(sqlAsTenant(`delete from encounter_addendum where encounter_id = $1`, [v.id])).rejects.toMatchObject({ code: '42501' });
  });

  async function sign2(rx: Record<string, any>) {
    return (await sign(rx, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).json() as Record<string, any>;
  }

  it('the Consultations worklist can show visits signed in the last 7 days, where a practitioner finds a visit again', async () => {
    const mine = await signedVisit();
    const theirs = await signedVisit(doctor2);
    const p = await newPatient();
    const open = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
    type Row = { id: string; status: string; finalizedAt: string | null; patientName: string; mrn: string };
    const list = async (u: TestUser, q: string) => (json(await as(u, 'GET', `/v1/encounters?${q}`)) as unknown as Row[]).map((r) => r.id);

    // Default and `open`: unchanged — the visit being written, never a signed one.
    expect(await list(t.doctor, 'mine=true')).toContain(open.id);
    expect(await list(t.doctor, 'mine=true&status=open')).not.toContain(mine.id);
    // Signed: mine by default, newest first, with the signing time; a colleague's only with mine=false.
    const signed = json(await as(t.doctor, 'GET', '/v1/encounters?status=signed')) as unknown as Row[];
    expect(signed.map((r) => r.id)).toContain(mine.id);
    expect(signed.map((r) => r.id)).not.toContain(theirs.id);
    expect(signed.map((r) => r.id)).not.toContain(open.id);
    expect(signed.find((r) => r.id === mine.id)).toMatchObject({ status: 'finalized', finalizedAt: expect.any(String), mrn: expect.stringMatching(/^MRN-/) });
    const times = signed.map((r) => Date.parse(r.finalizedAt!));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(await list(t.doctor, 'mine=false&status=signed')).toEqual(expect.arrayContaining([mine.id, theirs.id]));
    expect(await list(doctor2, 'mine=true&status=signed')).toContain(theirs.id);
    // Closed visits are still found (an addendum can be added to them); cancelled ones never.
    expect((await as(t.doctor, 'POST', `/v1/encounters/${mine.id}/close`)).statusCode).toBe(200);
    expect(await list(t.doctor, 'status=signed')).toContain(mine.id);
    expect(await list(t.doctor, 'mine=false&status=signed')).not.toContain(open.id);
    // The nurse and registration keep their limits: the worklist needs clinical.read.
    expect((await as(t.staff, 'GET', '/v1/encounters?status=signed')).statusCode).toBe(403);
    expect((await as(t.doctor, 'GET', '/v1/encounters?status=weird')).statusCode).toBe(400);
    // Reading it is logged, with the view.
    const reads = json(await as(t.admin, 'GET', '/v1/audit-events?category=read&action=encounter.worklist_viewed')) as unknown as { metadata: Record<string, unknown> }[];
    expect(reads.some((r) => r.metadata.view === 'signed')).toBe(true);
  });

  it('medications charged "as prescribed": a draft invoice picks the supplementary line up on regenerate; a final invoice is not re-opened', async () => {
    await setConfig('billing.prescription_charges', 'prescribed');
    try {
      const med = json(await as(t.admin, 'POST', '/v1/medications', { name: `Mucosolvan ${run}`, genericName: 'ambroxol', form: 'tablet', strength: '30 mg', dispenseUnit: 'tablet' }));
      expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'medication', itemId: med.id, priceMinor: 1500 })).statusCode).toBe(201);
      const rxLine = line({ medicationId: med.id, medicationName: undefined, quantity: 10 });
      const meds = (view: Record<string, any>) => view.lines.filter((l: { source: string }) => l.source === 'prescription');

      // Draft invoice: nothing yet, then the cashier regenerates.
      const v = await signedVisit();
      const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v.id }));
      const rx = json(await supplement(v.id, { items: [rxLine] }));
      expect((await sign(rx, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(200);
      let view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(meds(view)).toHaveLength(0);
      const regen = await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/regenerate`, { rowVersion: view.invoice.rowVersion });
      expect(regen.statusCode, regen.body).toBe(200);
      view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(meds(view)).toEqual([expect.objectContaining({ medicationId: med.id, quantity: 10, unitPriceMinor: 1500, netMinor: 15000 })]);

      // Final invoice: a later supplementary prescription is not charged (documented limit: void and re-issue).
      const w = await signedVisit();
      const inv2 = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: w.id }));
      const v2 = json(await as(t.cashier, 'GET', `/v1/invoices/${inv2.id}`));
      const fin = await as(t.cashier, 'POST', `/v1/invoices/${inv2.id}/finalize`, { rowVersion: v2.invoice.rowVersion });
      expect(fin.statusCode, fin.body).toBe(200);
      const rx2 = json(await supplement(w.id, { items: [rxLine] }));
      expect((await sign(rx2, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(200);
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${inv2.id}/regenerate`, { rowVersion: 1 })).code).toBe('INVOICE_LOCKED');
      expect(meds(json(await as(t.cashier, 'GET', `/v1/invoices/${inv2.id}`)))).toHaveLength(0);
    } finally {
      await setConfig('billing.prescription_charges', 'dispensed');
    }
  });

  it('the text of the addendum names the prescription, the reason and the medicines, and stays within the column limit', () => {
    expect(supplementaryAddendum('RX-000007', 'Forgot the inhaler', [{ medicationName: 'Salbutamol', strength: '100 mcg' }, { medicationName: 'Water', strength: null }])).toBe(
      'Supplementary prescription RX-000007 added after sign-off. Reason: Forgot the inhaler. Medications: Salbutamol 100 mcg; Water.',
    );
    const many = Array.from({ length: 30 }, (_, i) => ({ medicationName: `Medicine ${i} ${'x'.repeat(190)}`, strength: 's'.repeat(60) }));
    const text = supplementaryAddendum('RX-000001', 'r'.repeat(500), many);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toContain('…');
    expect(text.startsWith('Supplementary prescription RX-000001 added after sign-off.')).toBe(true);
  });

  it('the pharmacy and the cashier pick it up: worklist, pending dispense, a line on the draft invoice as dispensed', async () => {
    const med = json(await as(t.admin, 'POST', '/v1/medications', { name: `Ambroxol ${run}`, genericName: 'ambroxol', form: 'tablet', strength: '30 mg', dispenseUnit: 'tablet' }));
    expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'medication', itemId: med.id, priceMinor: 2500 })).statusCode).toBe(201);
    const today = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/alerts')).today as string;
    const rec = await as(t.pharmacist, 'POST', '/v1/pharmacy/receipts', { requestId: randomUUID(), supplierName: `PBF ${run}`, receivedOn: today, lines: [{ medicationId: med.id, batchNo: `SUP-${run}`, expiryDate: '2031-01-31', quantity: 50, totalCostMinor: 1000 }] });
    expect(rec.statusCode, rec.body).toBe(201);
    const batch = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/stock/${med.id}`)).batches.find((b: { batchNo: string }) => b.batchNo === `SUP-${run}`);
    await setConfig('billing.prescription_charges', 'dispensed');

    const v = await signedVisit();
    const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v.id }));
    expect(json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`)).pendingDispense).toBe(0);

    const rx = json(await supplement(v.id, { items: [line({ medicationId: med.id, medicationName: undefined, quantity: 10 })] }));
    expect((await sign(rx, t.doctor, { overrideReason: 'Allergies not asked at the visit' })).statusCode).toBe(200);

    const wl = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/worklist')) as { prescriptions: { id: string; encounterId: string }[] };
    expect(wl.prescriptions.find((x) => x.id === rx.id)).toMatchObject({ encounterId: v.id });
    expect(json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`)).pendingDispense).toBe(1);

    const itemId = (json(await as(t.pharmacist, 'GET', `/v1/pharmacy/prescriptions/${rx.id}`)).items as { id: string }[])[0]!.id;
    const d = await as(t.pharmacist, 'POST', `/v1/pharmacy/prescriptions/${rx.id}/dispense`, { requestId: randomUUID(), allergiesReviewed: true, lines: [{ prescriptionItemId: itemId, batchId: batch.id, quantity: 10 }] });
    expect(d.statusCode, d.body).toBe(201);
    const view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
    expect(view.lines.filter((l: { source: string }) => l.source === 'dispense')).toEqual([expect.objectContaining({ medicationId: med.id, quantity: 10, unitPriceMinor: 2500, netMinor: 25000 })]);
    expect(view.pendingDispense).toBe(0);
    expect(json(await as(t.pharmacist, 'GET', `/v1/prescriptions/${rx.id}`)).dispenseStatus).toBe('dispensed');
  });
});
