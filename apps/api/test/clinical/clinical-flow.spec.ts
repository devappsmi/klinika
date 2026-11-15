import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Phase 2 MVP slice — core clinical flow, end to end over HTTP, plus the rules the
 * database itself enforces (checked with raw SQL as the app role).
 *   Patients FR-PAT-001…007, 011, 012 · Queue FR-APT-005…007, 012 · Encounter FR-CLN-001…016
 *   Prescriptions FR-RX-001…009 · BR-004, BR-007, BR-008, BR-016, BR-022 · read log (G-6)
 */
describe('core clinical flow (Phase 2 MVP slice)', () => {
  let h: Harness;
  let t: Tenant;
  let nurse: TestUser;
  let doctor2: TestUser;
  const run = Date.now().toString(36);

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const setConfig = async (key: string, value: unknown) => {
    const r = await as(t.admin, 'PUT', `/v1/config/${key}`, { value });
    expect(r.statusCode, r.body).toBeLessThan(300);
  };
  /** Raw SQL as the APP role inside the tenant's context — what the database alone allows. */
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
  const newPatient = async (extra: Record<string, unknown> = {}) => {
    const r = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Test', familyName: `Person ${Math.random().toString(36).slice(2, 8)}`, sex: 'male', dateOfBirth: '1975-03-04', duplicatesReviewed: true, ...extra });
    expect(r.statusCode, r.body).toBe(201);
    return json(r);
  };
  /** Ready-to-sign encounter for a patient (chief complaint, findings, diagnosis, plan). */
  const readyEncounter = async (patientId: string, by: TestUser = t.doctor) => {
    const e = json(await as(by, 'POST', '/v1/encounters', { patientId }));
    const u = json(await as(by, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Headache', note: { objective: 'Alert, afebrile', plan: 'Rest, fluids' }, rowVersion: e.rowVersion }));
    const dx = await as(by, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Tension headache' });
    expect(dx.statusCode).toBe(201);
    expect(json(dx).rowVersion).toBe(u.rowVersion + 1);
    return { id: e.id as string, rowVersion: json(dx).rowVersion as number };
  };
  /** The encounter's current row version, as a screen would hold it after reloading. */
  const rowVersionOf = async (id: string) => json(await as(t.doctor, 'GET', `/v1/encounters/${id}`)).encounter.rowVersion as number;

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    nurse = await makeUser('nurse', `Nurse ${t.marker}`);
    doctor2 = await makeUser('doctor', `Dr Two ${t.marker}`);
  });
  afterAll(() => h.close());

  // ============================================================================================
  describe('patients', () => {
    it('registration gets an immutable, unique medical record number', async () => {
      const a = await newPatient();
      const b = await newPatient();
      expect(a.mrn).toMatch(/^MRN-\d{6}$/);
      expect(b.mrn).not.toBe(a.mrn);
      await expect(sqlAsTenant(`update patient set mrn = 'MRN-999999' where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      expect(json(await as(t.staff, 'GET', `/v1/patients/${a.id}`)).mrn).toBe(a.mrn);
    });

    it('the clinic\'s required fields apply, except for a minimal-data (unidentified) registration', async () => {
      const r = await as(t.staff, 'POST', '/v1/patients', { givenName: 'No', familyName: 'Birthdate', sex: 'female', duplicatesReviewed: true });
      expect(r.statusCode).toBe(400);
      expect(json(r)).toMatchObject({ code: 'PATIENT_INVALID', missing: ['date_of_birth'] });
      const urgent = await as(t.staff, 'POST', '/v1/patients', { identityIncomplete: true });
      expect(urgent.statusCode, urgent.body).toBe(201);
      expect(json(urgent)).toMatchObject({ identityIncomplete: true, displayName: expect.stringMatching(/^Unidentified \(MRN-\d{6}\)$/) });
    });

    it('identifier rules from configuration: format, required, and unique after normalization', async () => {
      await setConfig('identifiers.patient_types', [
        { key: 'national_id', label: 'National ID', pattern: '\\d{6}', required: false, unique: true, active: true },
        { key: 'passport', label: 'Passport', pattern: null, required: false, unique: true, active: true },
      ]);
      const bad = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Fmt', sex: 'male', dateOfBirth: '1970-01-01', identifiers: [{ type: 'national_id', value: '12AB56' }], duplicatesReviewed: true });
      expect(json(bad)).toMatchObject({ code: 'PATIENT_INVALID', problems: [{ field: 'identifiers.national_id', code: 'IDENTIFIER_FORMAT' }] });
      const unknown = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Fmt', sex: 'male', dateOfBirth: '1970-01-01', identifiers: [{ type: 'tax_number', value: '1' }], duplicatesReviewed: true });
      expect(json(unknown).problems).toEqual([{ field: 'identifiers.tax_number', code: 'IDENTIFIER_TYPE_UNKNOWN' }]);
      await newPatient({ identifiers: [{ type: 'passport', value: 'X 12-34.56' }] });
      const taken = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Other', sex: 'male', dateOfBirth: '1960-01-01', identifiers: [{ type: 'passport', value: 'x123456' }], duplicatesReviewed: true });
      expect(taken.statusCode).toBe(409);
      expect(json(taken).code).toBe('IDENTIFIER_TAKEN');
      await setConfig('identifiers.patient_types', [
        { key: 'national_id', label: 'National ID', pattern: null, required: true, unique: true, active: true },
      ]);
      const missing = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Req', sex: 'male', dateOfBirth: '1970-01-01', duplicatesReviewed: true });
      expect(json(missing).problems).toEqual([{ field: 'identifiers.national_id', code: 'IDENTIFIER_REQUIRED' }]);
      await setConfig('identifiers.patient_types', [{ key: 'national_id', label: 'National ID', pattern: null, required: false, unique: true, active: true }, { key: 'passport', label: 'Passport', pattern: null, required: false, unique: true, active: true }]);
    });

    it('the registration form learns the identifier types and required fields without config access', async () => {
      const r = json(await as(t.staff, 'GET', '/v1/patients/rules'));
      expect(r.requiredFields).toEqual(['given_name', 'date_of_birth', 'sex']);
      expect(r.identifierTypes.map((x: { key: string }) => x.key)).toEqual(['national_id', 'passport']);
    });

    it('BR-004: a likely duplicate is shown before a second record is created', async () => {
      const first = await newPatient({ givenName: 'Siti', familyName: `Rahma${run}`, dateOfBirth: '1988-08-08', phone: '+62 812-3456-7890' });
      const dup = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Siti', familyName: `Rahmah${run}`, sex: 'female', dateOfBirth: '1988-08-08' });
      expect(dup.statusCode).toBe(409);
      expect(json(dup)).toMatchObject({ code: 'POSSIBLE_DUPLICATE' });
      expect(json(dup).candidates[0]).toMatchObject({ id: first.id, reasons: expect.arrayContaining(['name_and_birth_date']) });
      const byPhone = json(await as(t.staff, 'POST', '/v1/patients/duplicates', { phone: '0812 3456 7890'.replace(/^0/, '62') }));
      expect(byPhone.map((c: { id: string }) => c.id)).toContain(first.id);
      const confirmed = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Siti', familyName: `Rahmah${run}`, sex: 'female', dateOfBirth: '1988-08-08', duplicatesReviewed: true });
      expect(confirmed.statusCode).toBe(201);
    });

    it('one search box: MRN, identifier, phone, name fragment, date of birth', async () => {
      const p = await newPatient({ givenName: 'Kartika', familyName: `Search${run}`, dateOfBirth: '1991-02-03', phone: '+62 21 777 1234', identifiers: [{ type: 'national_id', value: `77-${run}` }] });
      const find = async (q: string) => (json(await as(t.staff, 'GET', `/v1/patients?q=${encodeURIComponent(q)}`)) as unknown as { id: string }[]).map((x) => x.id);
      expect(await find(p.mrn)).toContain(p.id);
      expect(await find(`77${run}`)).toContain(p.id);
      expect(await find('217771234')).toContain(p.id);
      expect(await find(`search${run}`)).toContain(p.id);
      expect(await find('1991-02-03')).toContain(p.id);
    });

    it('edits are version-checked (EX-014) and audited with old and new values', async () => {
      const p = await newPatient();
      const ok = await as(t.staff, 'PATCH', `/v1/patients/${p.id}`, { phone: '+1 555 0100', rowVersion: p.rowVersion });
      expect(ok.statusCode, ok.body).toBe(200);
      const stale = await as(t.staff, 'PATCH', `/v1/patients/${p.id}`, { phone: '+1 555 0199', rowVersion: p.rowVersion });
      expect(stale.statusCode).toBe(409);
      expect(json(stale).code).toBe('STALE_RECORD');
      const audit = json(await as(t.admin, 'GET', `/v1/audit-events?action=patient.updated&resourceId=${p.id}`)) as unknown as { oldValue: unknown; newValue: unknown }[];
      expect(audit[0]).toMatchObject({ oldValue: { phone: null }, newValue: { phone: '+1 555 0100' } });
    });

    it('RBAC §3.1: registration sees demographics but no clinical content; the doctor sees allergies', async () => {
      const asStaff = json(await as(t.staff, 'GET', `/v1/patients/${t.clinical.patientId}`));
      expect(asStaff).not.toHaveProperty('allergies');
      expect(asStaff).not.toHaveProperty('allergyStatus');
      expect((await as(t.staff, 'GET', `/v1/patients/${t.clinical.patientId}/allergies`)).statusCode).toBe(403);
      const asDoctor = json(await as(t.doctor, 'GET', `/v1/patients/${t.clinical.patientId}`));
      expect(asDoctor.allergies.map((a: { substance: string }) => a.substance)).toContain('Penicillin');
    });

    it('allergies: "none known" is an answer distinct from "never asked"; entries are never deleted', async () => {
      const p = await newPatient();
      expect(json(await as(t.doctor, 'GET', `/v1/patients/${p.id}/allergies`)).allergyStatus).toBe('unknown');
      expect(json(await as(nurse, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' })).allergyStatus).toBe('no_known');
      const a = json(await as(nurse, 'POST', `/v1/patients/${p.id}/allergies`, { category: 'food', substance: 'Shellfish', severity: 'moderate' }));
      expect(json(await as(t.doctor, 'GET', `/v1/patients/${p.id}/allergies`)).allergyStatus).toBe('recorded');
      expect((await as(nurse, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' })).statusCode).toBe(409);
      expect((await as(t.doctor, 'PATCH', `/v1/patients/${p.id}/allergies/${a.id}`, { status: 'entered_in_error' })).statusCode).toBe(200);
      expect(json(await as(t.doctor, 'PATCH', `/v1/patients/${p.id}/allergies/${a.id}`, { status: 'active' })).code).toBe('ALLERGY_ENTERED_IN_ERROR');
      await expect(sqlAsTenant('delete from allergy where id = $1', [a.id])).rejects.toMatchObject({ code: '42501' });
      expect((json(await as(t.doctor, 'GET', `/v1/patients/${p.id}/allergies?all=true`)).allergies as unknown[]).length).toBe(1);
    });

    it('RBAC §3.1: the audit trail never shows clinical values to a reader without clinical access', async () => {
      const p = await newPatient();
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      await as(t.doctor, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Confidential complaint', rowVersion: e.rowVersion });
      await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergies`, { category: 'medication', substance: 'Secret-substance', severity: 'mild' });
      // The reader without clinical access is the clinic manager (audit.read, no clinical.read): the administrator holds every
      // permission since 15 Nov 2026 and therefore reads clinical values, like a doctor does.
      const reader = await makeUser('manager', `Audit reader ${t.marker}`);
      const rows = json(await as(reader, 'GET', `/v1/audit-events?resourceId=${e.id}&action=encounter.updated`)) as unknown as { newValue: unknown }[];
      expect(rows[0]!.newValue).toEqual({ redacted: true, fields: ['chiefComplaint'] });
      const all = await as(reader, 'GET', '/v1/audit-events?limit=500');
      expect(all.body).not.toContain('Confidential complaint');
      expect(all.body).not.toContain('Secret-substance');
      const csv = await as(reader, 'GET', '/v1/audit-events/export');
      expect(csv.body).not.toContain('Confidential complaint');
      expect(csv.body).not.toContain('Secret-substance');
      // … and the administrator, who holds clinical.read, sees the values (that read of the audit trail is itself audited).
      const adminRows = json(await as(t.admin, 'GET', `/v1/audit-events?resourceId=${e.id}&action=encounter.updated`)) as unknown as { newValue: { chiefComplaint?: string } }[];
      expect(JSON.stringify(adminRows)).toContain('Confidential complaint');
    });

    it('G-6: the queue board and the worklist are logged reads too', async () => {
      await as(t.staff, 'GET', '/v1/queue');
      await as(t.doctor, 'GET', '/v1/encounters');
      const q = json(await as(t.admin, 'GET', `/v1/audit-events?category=read&action=queue.viewed&actorUserId=${t.staff.userId}`)) as unknown as unknown[];
      const w = json(await as(t.admin, 'GET', `/v1/audit-events?category=read&action=encounter.worklist_viewed&actorUserId=${t.doctor.userId}`)) as unknown as unknown[];
      expect(q.length).toBeGreaterThan(0);
      expect(w.length).toBeGreaterThan(0);
    });

    it('G-6: opening a record is logged as a read, with who and which record', async () => {
      await as(t.doctor, 'GET', `/v1/patients/${t.clinical.patientId}`);
      const rows = json(await as(t.admin, 'GET', `/v1/audit-events?category=read&action=patient.viewed&resourceId=${t.clinical.patientId}`)) as unknown as { actorUserId: string; category: string }[];
      expect(rows.some((r) => r.actorUserId === t.doctor.userId && r.category === 'read')).toBe(true);
    });
  });

  // ============================================================================================
  describe('walk-in queue', () => {
    it('numbers per day, one active ticket per patient, check-in recorded once', async () => {
      const p1 = await newPatient();
      const p2 = await newPatient();
      const a = json(await as(t.staff, 'POST', '/v1/queue', { patientId: p1.id }));
      const b = json(await as(t.staff, 'POST', '/v1/queue', { patientId: p2.id, priority: 'urgent' }));
      expect(b.number).toBe(a.number + 1);
      expect(a.label).toBe(String(a.number).padStart(3, '0'));
      const again = await as(t.staff, 'POST', '/v1/queue', { patientId: p1.id });
      expect(json(again).code).toBe('ALREADY_IN_QUEUE');
      await expect(sqlAsTenant(`update queue_ticket set arrived_at = now() - interval '1 hour' where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      const board = json(await as(t.staff, 'GET', '/v1/queue?status=waiting,called'));
      const order = (board.tickets as { id: string }[]).map((x) => x.id);
      expect(order.indexOf(b.id)).toBeLessThan(order.indexOf(a.id)); // urgent first
      expect(json(await as(t.staff, 'POST', `/v1/queue/${a.id}/call`)).status).toBe('called');
      expect((await as(t.staff, 'POST', `/v1/queue/${b.id}/cancel`, {})).statusCode).toBe(400);
      expect(json(await as(t.staff, 'POST', `/v1/queue/${b.id}/cancel`, { reason: 'Left before being seen' })).status).toBe('cancelled');
    });
  });

  // ============================================================================================
  describe('encounter', () => {
    it('a nurse opens a triage draft (own sections + vitals); the doctor takes it over and signs', async () => {
      const p = await newPatient();
      const ticket = json(await as(t.staff, 'POST', '/v1/queue', { patientId: p.id, practitionerUserId: t.doctor.userId }));
      const draft = json(await as(nurse, 'POST', '/v1/encounters', { patientId: p.id, queueTicketId: ticket.id }));
      expect(draft).toMatchObject({ status: 'draft' });
      const u = await as(nurse, 'PATCH', `/v1/encounters/${draft.id}`, { chiefComplaint: 'Fever for 2 days', note: { subjective: 'Chills at night' }, rowVersion: draft.rowVersion });
      expect(u.statusCode, u.body).toBe(200);
      const plan = await as(nurse, 'PATCH', `/v1/encounters/${draft.id}`, { note: { plan: 'Antibiotics' }, rowVersion: json(u).rowVersion });
      expect(json(plan)).toMatchObject({ code: 'SECTION_FORBIDDEN', sections: ['plan'] });
      expect((await as(nurse, 'POST', `/v1/encounters/${draft.id}/vitals`, { readings: [{ kind: 'temperature', value: 101.3, unit: '[degF]' }, { kind: 'weight', value: 154, unit: '[lb_av]' }] })).statusCode).toBe(201);
      expect((await as(nurse, 'POST', `/v1/encounters/${draft.id}/finalize`, { rowVersion: 3 })).statusCode).toBe(403);
      const taken = json(await as(t.doctor, 'POST', `/v1/encounters/${draft.id}/take-over`));
      expect(taken.status).toBe('in_progress');
      const view = json(await as(t.doctor, 'GET', `/v1/encounters/${draft.id}`));
      expect(view.vitals.find((v: { kind: string }) => v.kind === 'temperature')).toMatchObject({ value: 38.5, unit: 'Cel' });
      expect(view.vitals.find((v: { kind: string }) => v.kind === 'weight')).toMatchObject({ value: 69.853, unit: 'kg' });
      expect(view.missing).toEqual(['diagnosis', 'plan']);
      expect(json(await as(t.staff, 'GET', '/v1/queue')).tickets.find((x: { id: string }) => x.id === ticket.id).status).toBe('in_consultation');
      // The practitioner completes and signs; the ticket is done.
      const dx = json(await as(t.doctor, 'POST', `/v1/encounters/${draft.id}/diagnoses`, { display: 'Viral fever' }));
      const plan2 = json(await as(t.doctor, 'PATCH', `/v1/encounters/${draft.id}`, { note: { plan: 'Paracetamol, fluids' }, rowVersion: dx.rowVersion }));
      const signed = await as(t.doctor, 'POST', `/v1/encounters/${draft.id}/finalize`, { rowVersion: plan2.rowVersion });
      expect(signed.statusCode, signed.body).toBe(200);
      expect(json(await as(t.staff, 'GET', '/v1/queue')).tickets.find((x: { id: string }) => x.id === ticket.id).status).toBe('completed');
    });

    it('a nurse writes triage fields only, and cannot acknowledge allergies for the practitioner', async () => {
      const p = await newPatient();
      const draft = json(await as(nurse, 'POST', '/v1/encounters', { patientId: p.id, practitionerUserId: t.doctor.userId }));
      const ok = await as(nurse, 'PATCH', `/v1/encounters/${draft.id}`, { chiefComplaint: 'Cough', reasonForVisit: 'Cough for a week', note: { subjective: 'Dry cough' }, rowVersion: draft.rowVersion });
      expect(ok.statusCode, ok.body).toBe(200);
      for (const body of [{ note: { assessment: 'Bronchitis' } }, { note: { objective: 'Wheeze' } }]) {
        const r = await as(nurse, 'PATCH', `/v1/encounters/${draft.id}`, { ...body, rowVersion: json(ok).rowVersion });
        expect(r.statusCode).toBe(403);
        expect(json(r).code).toBe('SECTION_FORBIDDEN');
      }
      expect((await as(nurse, 'POST', `/v1/encounters/${draft.id}/allergies-reviewed`)).statusCode).toBe(403);
      expect((await as(t.doctor, 'POST', `/v1/encounters/${draft.id}/allergies-reviewed`)).statusCode).toBe(200);
    });

    it('the responsible practitioner must be someone who can sign — never a 500 for a bad id', async () => {
      const p = await newPatient();
      // The cashier cannot sign. (The administrator can, since 15 Nov 2026: test/authz/admin-all-permissions.spec.ts.)
      for (const who of [t.staff.userId, t.cashier.userId, '00000000-0000-4000-8000-000000000000', h.tenantB.doctor.userId]) {
        const r = await as(nurse, 'POST', '/v1/encounters', { patientId: p.id, practitionerUserId: who });
        expect(r.statusCode, `${who}: ${r.body}`).toBe(400);
        expect(json(r).code).toBe('PRACTITIONER_INVALID');
        const q = await as(t.staff, 'POST', '/v1/queue', { patientId: p.id, practitionerUserId: who });
        expect(q.statusCode, `${who}: ${q.body}`).toBe(400);
      }
    });

    it('EX-014: any change to the encounter (a colleague adds a diagnosis) makes an older version unsignable', async () => {
      const p = await newPatient();
      const e = await readyEncounter(p.id);
      const seen = e.rowVersion;
      const dx = json(await as(doctor2, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Added by a colleague' }));
      expect(dx.rowVersion).toBe(seen + 1);
      const stale = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: seen });
      expect(stale.statusCode).toBe(409);
      expect(json(stale).code).toBe('STALE_RECORD');
      for (const step of [
        () => as(t.doctor, 'POST', `/v1/encounters/${e.id}/vitals`, { readings: [{ kind: 'heart_rate', value: 72 }] }),
        () => as(t.doctor, 'POST', `/v1/encounters/${e.id}/procedures`, { display: 'Dressing' }),
        () => as(t.doctor, 'POST', `/v1/encounters/${e.id}/allergies-reviewed`),
        () => as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [] }),
      ]) {
        const before = await rowVersionOf(e.id);
        expect((await step()).statusCode).toBeLessThan(300);
        expect(await rowVersionOf(e.id)).toBe(before + 1);
      }
    });

    it('vital signs are refused when implausible, and a blood pressure is a pair', async () => {
      const p = await newPatient();
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      const problems = async (readings: unknown[]) => {
        const r = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/vitals`, { readings });
        expect(r.statusCode).toBe(400);
        expect(json(r).code).toBe('VITALS_INVALID');
        return json(r).problems;
      };
      expect(await problems([{ kind: 'temperature', value: 98.6 }])).toEqual([{ kind: 'temperature', code: 'VITAL_OUT_OF_RANGE' }]); // °F typed into °C
      expect(await problems([{ kind: 'weight', value: 70, unit: 'stone' }])).toEqual([{ kind: 'weight', code: 'VITAL_UNIT' }]);
      expect(await problems([{ kind: 'bp_systolic', value: 120 }])).toEqual([{ kind: 'blood_pressure', code: 'VITAL_BP_PAIR' }]);
      expect(await problems([{ kind: 'bp_systolic', value: 80 }, { kind: 'bp_diastolic', value: 120 }])).toEqual([{ kind: 'blood_pressure', code: 'VITAL_BP_ORDER' }]);
      const ok = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/vitals`, { readings: [{ kind: 'bp_systolic', value: 150 }, { kind: 'bp_diastolic', value: 95 }] });
      expect(ok.statusCode, ok.body).toBe(201);
      const series = json(await as(t.doctor, 'GET', `/v1/patients/${p.id}/vitals?kind=bp_systolic`)) as unknown as { value: number; unit: string }[];
      expect(series).toEqual([expect.objectContaining({ value: 150, unit: 'mm[Hg]' })]);
      // Entered in error: kept, but out of the series.
      expect((await as(t.doctor, 'POST', `/v1/encounters/${e.id}/vitals/${json(ok).panelId}/entered-in-error`)).statusCode).toBe(200);
      expect(json(await as(t.doctor, 'GET', `/v1/patients/${p.id}/vitals?kind=bp_systolic`))).toEqual([]);
      expect((await sqlAsTenant(`select status from vital_sign where panel_id = $1`, [json(ok).panelId])).rows.map((r) => r.status)).toEqual(['entered_in_error', 'entered_in_error']);
    });

    it('FR-CLN-016: sign-off names what is missing; a draft prescription blocks it too', async () => {
      const p = await newPatient();
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      const r = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: e.rowVersion });
      expect(r.statusCode).toBe(400);
      expect(json(r)).toMatchObject({ code: 'ENCOUNTER_INCOMPLETE', missing: ['findings', 'diagnosis', 'plan'] });
      const ready = await readyEncounter(p.id);
      const rx = json(await as(t.doctor, 'POST', `/v1/encounters/${ready.id}/prescriptions`, { items: [] }));
      expect(json(await as(t.doctor, 'POST', `/v1/encounters/${ready.id}/finalize`, { rowVersion: await rowVersionOf(ready.id) })).missing).toEqual(['unsigned_prescriptions']);
      expect((await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/cancel`, { reason: 'Not needed' })).statusCode).toBe(200);
      const done = await as(t.doctor, 'POST', `/v1/encounters/${ready.id}/finalize`, { rowVersion: await rowVersionOf(ready.id) });
      expect(done.statusCode, done.body).toBe(200);
      expect(json(done)).toMatchObject({ status: 'finalized', version: 1 });
    });

    it('BR-007: a signed encounter cannot be changed — not by the API, not by SQL', async () => {
      const p = await newPatient();
      const e = await readyEncounter(p.id);
      await as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: e.rowVersion });
      expect(json(await as(t.doctor, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Edited later', rowVersion: e.rowVersion + 1 })).code).toBe('ENCOUNTER_LOCKED');
      expect(json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Late addition' })).code).toBe('ENCOUNTER_LOCKED');
      await expect(sqlAsTenant(`update encounter set note = '{"plan":"silently changed"}' where id = $1`, [e.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`insert into encounter_diagnosis (organization_id, encounter_id, display) values ($1, $2, 'sneaky')`, [t.id, e.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update encounter set status = 'in_progress' where id = $1`, [e.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant('delete from encounter where id = $1', [e.id])).rejects.toMatchObject({ code: '42501' });
      await expect(sqlAsTenant(`update encounter_version set content = '{}' where encounter_id = $1`, [e.id])).rejects.toMatchObject({ code: '42501' });
      // No forged "latest version" for the summary to pick up.
      await expect(sqlAsTenant(`insert into encounter_version (organization_id, encounter_id, version, kind, content, signed_by) values ($1, $2, 99, 'correction', '{"encounter":{"note":{"plan":"FORGED"}}}', $3)`, [t.id, e.id, t.doctor.userId])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`insert into encounter_version (organization_id, encounter_id, version, kind, content, signed_by) values ($1, $2, 1, 'final', '{}', $3)`, [t.id, e.id, t.doctor.userId])).rejects.toMatchObject({ code: '23505' });
      // Side columns of a signed record are locked too (deny by default).
      await expect(sqlAsTenant(`update encounter set allergies_reviewed_at = now() where id = $1`, [e.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update encounter set queue_ticket_id = null, started_at = now() - interval '1 day' where id = $1`, [e.id])).rejects.toMatchObject({ code: 'UC001' });
      // Prescriptions follow their encounter: none written into a signed one.
      await expect(sqlAsTenant(`insert into prescription (organization_id, site_id, patient_id, encounter_id, prescriber_user_id, number) values ($1, $2, $3, $4, $5, 'RX-FORGED')`, [t.id, t.siteId, p.id, e.id, t.doctor.userId])).rejects.toMatchObject({ code: 'UC001' });
      expect(json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [] })).code).toBe('ENCOUNTER_LOCKED');
      expect(json(await as(t.doctor, 'GET', `/v1/encounters/${e.id}`)).encounter.note.plan).toBe('Rest, fluids');
      expect(json(await as(t.doctor, 'GET', `/v1/encounters/${e.id}/summary`)).content.encounter.note.plan).toBe('Rest, fluids');
    });

    it('the database allows only the encounter transitions the workflow has', async () => {
      const p = await newPatient();
      const open = await readyEncounter(p.id);
      await expect(sqlAsTenant(`update encounter set status = 'closed', closed_at = now() where id = $1`, [open.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update encounter set status = 'finalized' where id = $1`, [open.id])).rejects.toMatchObject({ code: 'UC001' }); // no version, no signer
      await expect(sqlAsTenant(`update encounter set version = 3 where id = $1`, [open.id])).rejects.toMatchObject({ code: 'UC001' });
      // A cancelled encounter stays cancelled, even inside a correction.
      const c = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: (await newPatient()).id }));
      await as(t.doctor, 'POST', `/v1/encounters/${c.id}/cancel`, { reason: 'Opened by mistake' });
      const c2 = appClient();
      await c2.connect();
      try {
        await c2.query('BEGIN');
        await c2.query(`select set_config('app.tenant_id', $1, true), set_config('app.encounter_correction', $2, true)`, [t.id, c.id]);
        await expect(c2.query(`update encounter set status = 'in_progress', chief_complaint = 'revived' where id = $1`, [c.id])).rejects.toMatchObject({ code: 'UC001' });
      } finally {
        await c2.query('ROLLBACK').catch(() => undefined);
        await c2.end();
      }
    });

    it('FR-CLN-009: no correction window → addendum only; within the window → a new version, the old one readable', async () => {
      const p = await newPatient();
      const e = await readyEncounter(p.id);
      const signed = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: e.rowVersion }));
      const closed = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/corrections`, { reason: 'Typo in plan', rowVersion: signed.rowVersion, changes: { note: { plan: 'Rest, fluids, paracetamol' } } });
      expect(json(closed).code).toBe('CORRECTION_WINDOW_CLOSED');
      expect((await as(t.doctor, 'POST', `/v1/encounters/${e.id}/addenda`, { text: 'Patient called: headache resolved.' })).statusCode).toBe(201);

      await setConfig('regulatory.correction_window_hours', 24);
      const removesDx = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/corrections`, { reason: 'Wrong patient diagnosis', rowVersion: signed.rowVersion, changes: {}, diagnoses: [] });
      expect(json(removesDx)).toMatchObject({ code: 'ENCOUNTER_INCOMPLETE', missing: ['diagnosis'] });
      const fixed = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/corrections`, { reason: 'Typo in plan', rowVersion: signed.rowVersion, changes: { note: { plan: 'Rest, fluids, paracetamol' } } });
      expect(fixed.statusCode, fixed.body).toBe(200);
      expect(json(fixed)).toMatchObject({ status: 'amended', version: 2 });
      const view = json(await as(t.doctor, 'GET', `/v1/encounters/${e.id}`));
      expect(view.versions.map((v: { version: number; kind: string }) => [v.version, v.kind])).toEqual([[1, 'final'], [2, 'correction']]);
      expect(view.addenda).toHaveLength(1);
      const v1 = (await sqlAsTenant('select content from encounter_version where encounter_id = $1 and version = 1', [e.id])).rows[0].content;
      expect(v1.encounter.note.plan).toBe('Rest, fluids');
      const summary = json(await as(t.doctor, 'GET', `/v1/encounters/${e.id}/summary`));
      expect(summary).toMatchObject({ version: 2, kind: 'correction', clinic: { name: expect.any(String) } });
      expect(summary.content.encounter.note.plan).toBe('Rest, fluids, paracetamol');
      await setConfig('regulatory.correction_window_hours', 0);
    });

    it('the practitioner list includes anyone who can sign, licensed or not yet', async () => {
      const list = json(await as(t.staff, 'GET', '/v1/practitioners')) as unknown as { userId: string; canSign: boolean; licenseNumber: string | null }[];
      expect(list.find((x) => x.userId === t.doctor.userId)).toMatchObject({ canSign: true, licenseNumber: `LIC-${t.marker}` });
      expect(list.find((x) => x.userId === nurse.userId)).toBeUndefined();
      expect(list.find((x) => x.userId === t.cashier.userId)).toBeUndefined();
      // The administrator can sign too (every permission, 15 Nov 2026): listed, unlicensed until registered under Practitioners.
      expect(list.find((x) => x.userId === t.admin.userId)).toMatchObject({ canSign: true });
    });

    it('BR-022: with licence enforcement on, an unlicensed or expired practitioner cannot sign', async () => {
      const p = await newPatient();
      const e = await readyEncounter(p.id, doctor2);
      await setConfig('regulatory.practitioner_license_enforcement', 'block');
      try {
        expect(json(await as(doctor2, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: e.rowVersion })).code).toBe('PRACTITIONER_UNLICENSED');
        await as(t.admin, 'PUT', `/v1/practitioners/${doctor2.userId}`, { profession: 'physician', licenseNumber: 'L-1', licenseExpiresOn: '2020-01-01' });
        expect(json(await as(doctor2, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: e.rowVersion })).code).toBe('PRACTITIONER_LICENSE_EXPIRED');
        await as(t.admin, 'PUT', `/v1/practitioners/${doctor2.userId}`, { profession: 'physician', licenseNumber: 'L-1', licenseExpiresOn: '2099-01-01' });
        expect((await as(doctor2, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: e.rowVersion })).statusCode).toBe(200);
      } finally {
        await setConfig('regulatory.practitioner_license_enforcement', 'off');
      }
    });

    it('cancelling the visit never cancels a colleague\'s draft prescription; one\'s own drafts are cancelled and audited', async () => {
      const p = await newPatient();
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      const colleagues = json(await as(doctor2, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [] }));
      const r = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/cancel`, { reason: 'Wrong patient' });
      expect(r.statusCode).toBe(409);
      expect(json(r).code).toBe('ENCOUNTER_HAS_OTHERS_PRESCRIPTIONS');
      await as(doctor2, 'POST', `/v1/prescriptions/${colleagues.id}/cancel`, { reason: 'Not needed' });
      const mine = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [] }));
      expect((await as(t.doctor, 'POST', `/v1/encounters/${e.id}/cancel`, { reason: 'Wrong patient' })).statusCode).toBe(200);
      expect(json(await as(t.doctor, 'GET', `/v1/prescriptions/${mine.id}`))).toMatchObject({ status: 'cancelled', cancelReason: 'Encounter cancelled' });
      const audit = json(await as(t.admin, 'GET', `/v1/audit-events?action=prescription.cancelled&resourceId=${mine.id}`)) as unknown as unknown[];
      expect(audit).toHaveLength(1);
    });

    it('cancelling an encounter opened by mistake keeps its content and puts the patient back in the queue', async () => {
      const p = await newPatient();
      const ticket = json(await as(t.staff, 'POST', '/v1/queue', { patientId: p.id }));
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id, queueTicketId: ticket.id }));
      await as(t.doctor, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Wrong patient opened', rowVersion: e.rowVersion });
      expect(json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/cancel`, { reason: 'Opened for the wrong patient' })).status).toBe('cancelled');
      expect(json(await as(t.doctor, 'GET', `/v1/encounters/${e.id}`)).encounter.chiefComplaint).toBe('Wrong patient opened');
      expect(json(await as(t.staff, 'GET', '/v1/queue')).tickets.find((x: { id: string }) => x.id === ticket.id).status).toBe('waiting');
    });
  });

  // ============================================================================================
  describe('prescriptions', () => {
    const rxFor = async (patientId: string, items: Record<string, unknown>[]) => {
      const e = await readyEncounter(patientId);
      const rx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items }));
      return { e, rx };
    };
    const line = (extra: Record<string, unknown> = {}) => ({ medicationName: 'Ibuprofen', strength: '400 mg', dose: 400, doseUnit: 'mg', frequency: '3x daily', route: 'oral', duration: 5, durationUnit: 'day', quantity: 15, ...extra });

    it('FR-RX-005: an allergy that matches is a hard warning; continuing needs a reason, which is kept', async () => {
      const p = await newPatient();
      await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergies`, { category: 'medication', substance: 'Penicillin', severity: 'severe' });
      const { rx } = await rxFor(p.id, [line({ medicationName: 'Penicillin V' })]);
      const check = json(await as(t.doctor, 'GET', `/v1/prescriptions/${rx.id}/allergy-check`));
      expect(check).toMatchObject({ overrideRequired: true, matches: [{ substance: 'Penicillin', item: 'Penicillin V' }] });
      const stop = await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion });
      expect(stop.statusCode).toBe(409);
      expect(json(stop)).toMatchObject({ code: 'ALLERGY_WARNING', matches: [{ substance: 'Penicillin' }] });
      expect((await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { rowVersion: rx.rowVersion })).statusCode).toBe(400);
      const go = await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, overrideReason: 'Tolerated before; specialist advice', rowVersion: rx.rowVersion });
      expect(go.statusCode, go.body).toBe(200);
      expect(json(go)).toMatchObject({ status: 'finalized', allergyReview: { overrideReason: 'Tolerated before; specialist advice', matches: [{ substance: 'Penicillin' }] } });
    });

    it('the database refuses a signature without the allergy review, and a renumbered prescription', async () => {
      const p = await newPatient();
      const { rx } = await rxFor(p.id, [line()]);
      await expect(sqlAsTenant(`update prescription set status = 'finalized', finalized_at = now(), finalized_by = prescriber_user_id where id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update prescription set number = 'RX-999999' where id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`insert into prescription (organization_id, site_id, patient_id, encounter_id, prescriber_user_id, number, status, allergy_review, finalized_at, finalized_by) select organization_id, site_id, patient_id, encounter_id, prescriber_user_id, 'RX-DIRECT', 'finalized', '{}', now(), prescriber_user_id from prescription where id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
    });

    it('allergy check reads are logged; a reactivated allergy flips "none known" back to recorded', async () => {
      const p = await newPatient();
      const a = json(await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergies`, { category: 'medication', substance: 'Sulfa drugs', severity: 'moderate' }));
      await as(t.doctor, 'PATCH', `/v1/patients/${p.id}/allergies/${a.id}`, { status: 'inactive' });
      expect(json(await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' })).allergyStatus).toBe('no_known');
      await as(t.doctor, 'PATCH', `/v1/patients/${p.id}/allergies/${a.id}`, { status: 'active' });
      expect(json(await as(t.doctor, 'GET', `/v1/patients/${p.id}/allergies`)).allergyStatus).toBe('recorded');
      const { rx } = await rxFor(p.id, [line({ medicationName: 'Sulfamethoxazole' })]);
      expect(json(await as(t.doctor, 'GET', `/v1/prescriptions/${rx.id}/allergy-check`)).matches).toEqual([expect.objectContaining({ substance: 'Sulfa drugs' })]);
      const logged = json(await as(t.admin, 'GET', `/v1/audit-events?category=read&action=prescription.allergy_checked&resourceId=${rx.id}`)) as unknown as unknown[];
      expect(logged).toHaveLength(1);
    });

    it('allergy text matching works for any script', async () => {
      const p = await newPatient();
      await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergies`, { category: 'medication', substance: 'пенициллин', severity: 'severe' });
      const { rx } = await rxFor(p.id, [line({ medicationName: 'Пенициллин G' })]);
      expect(json(await as(t.doctor, 'GET', `/v1/prescriptions/${rx.id}/allergy-check`))).toMatchObject({ overrideRequired: true });
    });

    it('unknown allergy status also needs a reason; "none known" does not', async () => {
      const unknown = await newPatient();
      const a = await rxFor(unknown.id, [line()]);
      expect(json(await as(t.doctor, 'POST', `/v1/prescriptions/${a.rx.id}/finalize`, { allergiesReviewed: true, rowVersion: a.rx.rowVersion })).code).toBe('ALLERGY_WARNING');
      const nka = await newPatient();
      await as(nurse, 'POST', `/v1/patients/${nka.id}/allergy-status`, { status: 'no_known' });
      const b = await rxFor(nka.id, [line()]);
      expect((await as(t.doctor, 'POST', `/v1/prescriptions/${b.rx.id}/finalize`, { allergiesReviewed: true, rowVersion: b.rx.rowVersion })).statusCode).toBe(200);
    });

    it('FR-RX-009: a finalized prescription is never edited — cancel and prescribe again', async () => {
      const p = await newPatient();
      await as(nurse, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' });
      const { e, rx } = await rxFor(p.id, [line({ medicationId: t.clinical.medicationId, medicationName: null })]);
      expect(rx.items[0]).toMatchObject({ medicationName: `Amoxicillin ${t.marker}`, form: 'capsule', quantityUnit: 'capsule', route: 'oral' });
      const fin = json(await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion }));
      expect(json(await as(t.doctor, 'PUT', `/v1/prescriptions/${rx.id}/items`, { items: [line()], rowVersion: fin.rowVersion })).code).toBe('PRESCRIPTION_LOCKED');
      await expect(sqlAsTenant(`update prescription_item set quantity = 99 where prescription_id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update prescription set note = 'changed' where id = $1`, [rx.id])).rejects.toMatchObject({ code: 'UC001' });
      // Nor can its lines be moved onto an open draft.
      const draft = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [line()] }));
      await expect(sqlAsTenant(`update prescription_item set prescription_id = $1 where prescription_id = $2`, [draft.id, rx.id])).rejects.toMatchObject({ code: 'UC001' });
      await as(t.doctor, 'POST', `/v1/prescriptions/${draft.id}/cancel`, { reason: 'test draft' });
      expect(json(await as(doctor2, 'POST', `/v1/prescriptions/${rx.id}/cancel`, { reason: 'x' })).code).toBe('NOT_PRESCRIBER');
      expect(json(await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/cancel`, { reason: 'Wrong strength' })).status).toBe('cancelled');
      const again = await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [line({ strength: '250 mg' })] });
      expect(again.statusCode).toBe(201);
      const history = json(await as(t.doctor, 'GET', `/v1/patients/${p.id}/prescriptions`)) as unknown as { status: string }[];
      expect(history.map((x) => x.status).sort()).toEqual(['cancelled', 'cancelled', 'draft']);
    });

    it('lines need enough detail to dispense; only finalized prescriptions print, with the clinic identity', async () => {
      const p = await newPatient();
      await as(nurse, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' });
      const { rx } = await rxFor(p.id, [{ medicationName: 'Cetirizine' }]);
      expect(json(await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion })).missing).toEqual([{ item: 1, field: 'quantity' }, { item: 1, field: 'dose_or_instructions' }]);
      expect(json(await as(t.doctor, 'GET', `/v1/prescriptions/${rx.id}/print`)).code).toBe('PRESCRIPTION_NOT_FINAL');
      const upd = json(await as(t.doctor, 'PUT', `/v1/prescriptions/${rx.id}/items`, { items: [{ medicationName: 'Cetirizine', instructions: 'One tablet at night', quantity: 7 }], rowVersion: rx.rowVersion }));
      expect((await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: upd.rowVersion })).statusCode).toBe(200);
      const print = json(await as(t.doctor, 'GET', `/v1/prescriptions/${rx.id}/print`));
      expect(print).toMatchObject({ number: rx.number, clinic: { name: expect.stringContaining(t.marker) }, prescriber: `Dr ${t.marker}`, items: [{ medicationName: 'Cetirizine', instructions: 'One tablet at night' }] });
    });
  });

  // ============================================================================================
  describe('catalogs', () => {
    it('code sets import with an error report, re-import updates text, exact code ranks first, inactive sets drop out', async () => {
      const sys = json(await as(t.admin, 'POST', '/v1/code-systems', { kind: 'diagnosis', key: `icd-${run}`, name: 'ICD sample', version: '10' }));
      const r = json(await as(t.admin, 'POST', `/v1/code-systems/${sys.id}/codes`, { rows: [{ code: 'A09', display: 'Gastroenteritis' }, { code: '', display: 'No code' }, { code: 'A09', display: 'Twice' }, { code: 'A090', display: 'Infectious gastroenteritis' }] }));
      expect(r).toMatchObject({ imported: 2, rejected: 2, total: 2 });
      expect(r.errors.map((e: { row: number }) => e.row)).toEqual([2, 3]);
      await as(t.admin, 'POST', `/v1/code-systems/${sys.id}/codes`, { rows: [{ code: 'A09', display: 'Diarrhoea and gastroenteritis' }] });
      const hits = json(await as(t.doctor, 'GET', '/v1/codes?kind=diagnosis&q=A09')) as unknown as { code: string; display: string; source: string }[];
      // The clinic's own code first; the bundled ICD-10 A09 right after it.
      expect(hits[0]).toMatchObject({ code: 'A09', display: 'Diarrhoea and gastroenteritis', source: 'clinic' });
      expect(hits[1]).toMatchObject({ code: 'A09', source: 'bundled' });
      const a09 = hits[0] as unknown as { id: string };
      await as(t.admin, 'PATCH', `/v1/code-systems/${sys.id}`, { active: false });
      expect((json(await as(t.doctor, 'GET', '/v1/codes?kind=diagnosis&q=A090')) as unknown as { source: string }[]).filter((x) => x.source === 'clinic')).toEqual([]);
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: (await newPatient()).id }));
      expect((await as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, { codeId: a09.id })).statusCode).toBe(404);
    });

    it('a coded diagnosis keeps a snapshot of code and catalog version; favourites are per practitioner', async () => {
      const p = await newPatient();
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      const dx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, { codeId: t.clinical.diagnosisCodeId }));
      expect(dx).toMatchObject({ code: 'J06.9', codeSystem: 'icd-test@2026', rank: 'primary' });
      const second = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Fatigue', rank: 'primary' }));
      const view = json(await as(t.doctor, 'GET', `/v1/encounters/${e.id}`));
      expect(view.diagnoses.map((d: { id: string; rank: string }) => [d.id, d.rank])).toEqual([[second.id, 'primary'], [dx.id, 'secondary']]);
      await as(t.doctor, 'PUT', `/v1/codes/favourites/${t.clinical.diagnosisCodeId}`);
      expect((json(await as(t.doctor, 'GET', '/v1/codes/favourites?kind=diagnosis')) as unknown as { id: string }[]).map((f) => f.id)).toEqual([t.clinical.diagnosisCodeId]);
      expect(json(await as(doctor2, 'GET', '/v1/codes/favourites?kind=diagnosis'))).toEqual([]);
    });

    it('the medication catalog refuses a second identical entry', async () => {
      const r = await as(t.admin, 'POST', '/v1/medications', { name: `amoxicillin ${t.marker}`, form: 'Capsule', strength: '500 MG' });
      expect(r.statusCode).toBe(409);
      expect(json(r).code).toBe('MEDICATION_EXISTS');
    });
  });
});
