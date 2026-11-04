import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Consent records (FR-PAT-008, migration 0013): versioned forms per kind, append-only patient
 * decisions on the current form, withdrawal, representatives, communication channels, the
 * required-consent flag on the record, the printable form, and what the database refuses.
 */
describe('patient consent (FR-PAT-008)', () => {
  let h: Harness;
  let t: Tenant;
  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const ok = async (p: Promise<LightMyRequestResponse>, code = 200) => {
    const r = await p;
    expect(r.statusCode, r.body).toBe(code);
    return json(r);
  };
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
  const newPatient = async () => (await ok(as(t.staff, 'POST', '/v1/patients', { givenName: 'Cora', familyName: `Consent ${Math.random().toString(36).slice(2, 7)}`, sex: 'female', dateOfBirth: '1991-01-01', duplicatesReviewed: true }), 201)) as { id: string };
  const state = (body: Record<string, any>, kind: string) => (body.states as { kind: string }[]).find((s) => s.kind === kind) as Record<string, any>;

  let treatmentV1 = '';
  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    treatmentV1 = (await ok(as(t.admin, 'POST', '/v1/consent-forms', { kind: 'treatment', title: 'General consent to treatment', body: 'I agree to examination and treatment by the clinic.' }), 201)).id;
  });
  afterAll(async () => {
    await as(t.admin, 'PUT', '/v1/config/patients.required_consents', { value: ['data_processing'] });
  });

  describe('forms', () => {
    it('numbers versions per kind; a form is never edited; the current one is the latest', async () => {
      const v2 = await ok(as(t.admin, 'POST', '/v1/consent-forms', { kind: 'treatment', title: 'General consent to treatment', body: 'Revised text.' }), 201);
      expect(v2.version).toBe(2);
      const forms = await ok(as(t.staff, 'GET', '/v1/consent-forms'));
      const treatment = forms.kinds.find((k: { kind: string }) => k.kind === 'treatment');
      expect(treatment.current).toMatchObject({ id: v2.id, version: 2 });
      expect(treatment.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
      expect(forms.required).toEqual(['data_processing']);
      expect(await ok(as(t.doctor, 'GET', `/v1/consent-forms/${treatmentV1}`))).toMatchObject({ version: 1, body: 'I agree to examination and treatment by the clinic.', current: false });
      await expect(sqlAsTenant(`update consent_form set body = 'changed' where id = $1`, [v2.id])).rejects.toMatchObject({ code: '42501' });
      // Only configuration managers write forms.
      expect((await as(t.staff, 'POST', '/v1/consent-forms', { kind: 'treatment', title: 'x', body: 'y' })).statusCode).toBe(403);
    });

    it('the database gives the version number, whatever is sent', async () => {
      await sqlAsTenant(`insert into consent_form (organization_id, kind, version, title, body, created_by) values ($1, 'communication', 99, 'Contact', 'We may call you.', $2)`, [t.id, t.admin.userId]);
      const r = await sqlAsTenant(`select max(version) as v from consent_form where kind = 'communication'`);
      expect(Number(r.rows[0].v)).toBeLessThan(99);
    });
  });

  describe('decisions', () => {
    it('records a grant on the current form; an older form is refused; a refusal and a withdrawal are new decisions', async () => {
      const pt = await newPatient();
      const forms = await ok(as(t.staff, 'GET', '/v1/consent-forms'));
      const current = forms.kinds.find((k: { kind: string }) => k.kind === 'treatment').current.id;
      expect(json(await as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'treatment', decision: 'granted', formId: treatmentV1, method: 'signed_paper', signedBy: 'patient' }))).toMatchObject({ code: 'CONSENT_FORM_OUTDATED', currentFormId: current });
      const granted = await ok(as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'treatment', decision: 'granted', formId: current, method: 'signed_paper', signedBy: 'patient' }), 201);
      expect(granted).toMatchObject({ kind: 'treatment', status: 'granted', outdated: false, last: { decision: 'granted', formVersion: 2, method: 'signed_paper', recordedByName: expect.any(String) } });
      const withdrawn = await ok(as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'treatment', decision: 'withdrawn', method: 'verbal', signedBy: 'patient', note: 'Asked at the desk' }), 201);
      expect(withdrawn).toMatchObject({ status: 'withdrawn', last: { formVersion: 2, note: 'Asked at the desk' } });
      // Nothing in force any more: nothing to withdraw.
      expect(json(await as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'treatment', decision: 'withdrawn', method: 'verbal', signedBy: 'patient' }))).toMatchObject({ code: 'CONSENT_NOT_GRANTED' });
      const all = await ok(as(t.doctor, 'GET', `/v1/patients/${pt.id}/consents`));
      expect(all.history.map((x: { decision: string }) => x.decision)).toEqual(['withdrawn', 'granted']);
      expect(state(all, 'communication')).toMatchObject({ status: 'none' });
    });

    it('a representative signs with a name and relationship; communication needs its channels', async () => {
      const pt = await newPatient();
      const formId = (await ok(as(t.staff, 'GET', '/v1/consent-forms'))).kinds.find((k: { kind: string }) => k.kind === 'data_processing').current.id;
      expect((await as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'data_processing', decision: 'granted', formId, method: 'signed_paper', signedBy: 'representative' })).statusCode).toBe(400);
      const r = await ok(as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'data_processing', decision: 'granted', formId, method: 'signed_paper', signedBy: 'representative', representativeName: 'Dina Mother', representativeRelationship: 'Mother' }), 201);
      expect(r.last).toMatchObject({ signedBy: 'representative', representativeName: 'Dina Mother', representativeRelationship: 'Mother' });
      const comm = await ok(as(t.admin, 'POST', '/v1/consent-forms', { kind: 'communication', title: 'Contact', body: 'We may contact you.' }), 201);
      expect((await as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'communication', decision: 'granted', formId: comm.id, method: 'verbal', signedBy: 'patient' })).statusCode).toBe(400);
      const c = await ok(as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'communication', decision: 'granted', formId: comm.id, method: 'verbal', signedBy: 'patient', channels: ['sms', 'whatsapp'] }), 201);
      expect(c.last.channels).toEqual(['sms', 'whatsapp']);
      // A refusal carries no channels, whatever is sent.
      const refused = await ok(as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'communication', decision: 'refused', formId: comm.id, method: 'verbal', signedBy: 'patient', channels: ['sms'] }), 201);
      expect(refused.last.channels).toEqual([]);
    });

    it('a decision is never changed or removed; the database stamps when, and refuses a forged withdrawal', async () => {
      const pt = await newPatient();
      const formId = (await ok(as(t.staff, 'GET', '/v1/consent-forms'))).kinds.find((k: { kind: string }) => k.kind === 'data_processing').current.id;
      const g = await ok(as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind: 'data_processing', decision: 'granted', formId, method: 'electronic', signedBy: 'patient' }), 201);
      await expect(sqlAsTenant(`update patient_consent set decision = 'refused' where id = $1`, [g.last.id])).rejects.toMatchObject({ code: '42501' });
      await expect(sqlAsTenant(`delete from patient_consent where id = $1`, [g.last.id])).rejects.toMatchObject({ code: '42501' });
      const other = await newPatient();
      await expect(sqlAsTenant(`insert into patient_consent (organization_id, patient_id, kind, form_id, decision, method, signed_by, recorded_by) values ($1, $2, 'data_processing', $3, 'withdrawn', 'verbal', 'patient', $4)`, [t.id, other.id, formId, t.staff.userId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CONSENT_NOT_GRANTED') });
      // A form of another kind cannot stand for this one.
      await expect(sqlAsTenant(`insert into patient_consent (organization_id, patient_id, kind, form_id, decision, method, signed_by, recorded_by) values ($1, $2, 'treatment', $3, 'granted', 'verbal', 'patient', $4)`, [t.id, other.id, formId, t.staff.userId])).rejects.toMatchObject({ code: '23503' });
      const r = await sqlAsTenant(`insert into patient_consent (organization_id, patient_id, kind, form_id, decision, method, signed_by, recorded_by, recorded_at) values ($1, $2, 'data_processing', $3, 'granted', 'verbal', 'patient', $4, '2001-01-01') returning recorded_at`, [t.id, other.id, formId, t.staff.userId]);
      expect(new Date(r.rows[0].recorded_at).getFullYear()).toBeGreaterThan(2020);
    });
  });

  describe('the record flags what is missing, never blocks', () => {
    it('a required consent not in force — or given to an older form — is flagged on the patient', async () => {
      const set = await as(t.admin, 'PUT', '/v1/config/patients.required_consents', { value: ['data_processing', 'treatment'] });
      expect(set.statusCode, set.body).toBeLessThan(300);
      const pt = await newPatient();
      expect((await ok(as(t.staff, 'GET', `/v1/patients/${pt.id}`))).consentAttention).toEqual(['treatment', 'data_processing']);
      const forms = (await ok(as(t.staff, 'GET', '/v1/consent-forms'))).kinds;
      for (const kind of ['treatment', 'data_processing']) {
        const formId = forms.find((k: { kind: string }) => k.kind === kind).current.id;
        await ok(as(t.staff, 'POST', `/v1/patients/${pt.id}/consents`, { kind, decision: 'granted', formId, method: 'signed_paper', signedBy: 'patient' }), 201);
      }
      expect((await ok(as(t.cashier, 'GET', `/v1/patients/${pt.id}`))).consentAttention).toEqual([]);
      // A new version of the treatment form: the patient agreed to the old text.
      await ok(as(t.admin, 'POST', '/v1/consent-forms', { kind: 'treatment', title: 'General consent to treatment', body: 'Third text.' }), 201);
      const states = await ok(as(t.staff, 'GET', `/v1/patients/${pt.id}/consents`));
      expect(state(states, 'treatment')).toMatchObject({ status: 'granted', outdated: true, attention: true, required: true });
      expect((await ok(as(t.staff, 'GET', `/v1/patients/${pt.id}`))).consentAttention).toEqual(['treatment']);
      // Care goes on: a visit opens for a patient with missing consents.
      expect((await as(t.doctor, 'POST', '/v1/encounters', { patientId: pt.id })).statusCode).toBe(201);
    });

    it('prints the current form with the patient\'s name for signature, and the print is logged', async () => {
      const r = await ok(as(t.staff, 'GET', `/v1/patients/${t.clinical.patientId}/consents/print?kind=data_processing`));
      expect(r).toMatchObject({ patient: { mrn: expect.any(String), displayName: expect.stringContaining(t.marker) }, form: { kind: 'data_processing', version: expect.any(Number), body: expect.any(String) }, clinic: { name: expect.any(String) } });
      expect((await as(t.doctor, 'GET', `/v1/patients/${t.clinical.patientId}/consents/print?kind=data_processing`)).statusCode).toBe(403);
      const audit = (await ok(as(t.admin, 'GET', `/v1/audit-events?action=patient.consent_form_printed&actorUserId=${t.staff.userId}&limit=1`))) as unknown as { resourceId: string }[];
      expect(audit[0]!.resourceId).toBe(t.clinical.patientId);
    });
  });
});
