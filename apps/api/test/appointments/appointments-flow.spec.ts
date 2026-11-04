import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { addDays } from '../../src/appointments/scheduling-common.js';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Doctor schedules and appointments — UC-02 end to end over HTTP, plus what the database alone
 * refuses. FR-APT-001…004, 006, 010, 013 · BR-005, BR-006 · UAT-004 · EX-002.
 */
describe('appointments (schedule → book → reschedule → check-in)', () => {
  let h: Harness;
  let t: Tenant;
  let today = '';
  let tz = '';
  const run = Date.now().toString(36);
  let seq = 0;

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
  const makeUser = async (roleKey: string): Promise<TestUser> => {
    const email = `${roleKey}-${run}-${++seq}@appt.test`;
    const r = await as(t.admin, 'POST', '/v1/users', { email, displayName: `${roleKey} ${seq} ${t.marker}`, roleIds: [t.roleIds[roleKey]] });
    const u: TestUser = { userId: json(r).user.id, email, password: json(r).temporaryPassword, roleKey, cookie: '' };
    u.cookie = await h.login(t, u);
    expect((await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: `${roleKey}-Passphrase-${run}!` })).statusCode).toBe(204);
    return u;
  };
  const newPatient = async () => json(await as(t.staff, 'POST', '/v1/patients', { givenName: 'Ann', familyName: `Booker ${Math.random().toString(36).slice(2, 7)}`, sex: 'female', dateOfBirth: '1990-02-02', duplicatesReviewed: true })) as { id: string };
  /** A fresh practitioner with one weekly session per given weekday (or every day). */
  const doctorWith = async (session: Record<string, unknown>, weekdays = [1, 2, 3, 4, 5, 6, 7]) => {
    const d = await makeUser('doctor');
    for (const weekday of weekdays) {
      const r = await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, weekday, ...session });
      expect(r.statusCode, r.body).toBe(201);
    }
    return d;
  };
  const slots = async (d: TestUser, date: string, days = 1) => json(await as(t.staff, 'GET', `/v1/appointments/slots?practitionerUserId=${d.userId}&date=${date}&days=${days}`)).slots as { startsAt: string; endsAt: string; capacity: number; booked: number; available: number; blocked: boolean; busy: boolean; past: boolean; beyondHorizon: boolean; bookable: boolean; sessionId: string }[];
  const book = (d: TestUser, patientId: string, startsAt: string, extra: Record<string, unknown> = {}, by: TestUser = t.staff) => as(by, 'POST', '/v1/appointments', { patientId, practitionerUserId: d.userId, startsAt, ...extra });
  const setConfig = async (k: string, value: unknown) => {
    const r = await as(t.admin, 'PUT', `/v1/config/${k}`, { value });
    if (r.statusCode === 409 && json(r).code === 'CONFIG_UNCHANGED') return;
    expect(r.statusCode, r.body).toBeLessThan(300);
  };

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    const s = json(await as(t.staff, 'GET', '/v1/appointments/slots'));
    today = s.today;
    tz = s.timezone;
  });
  afterAll(() => h.close());

  // ============================================================================================
  describe('schedules (FR-APT-001)', () => {
    it('weekly and one-off sessions become slots in the site time zone; overlaps are refused', async () => {
      const d = await doctorWith({ startTime: '09:00', endTime: '10:00', slotMinutes: 15 }, [1, 2, 3, 4, 5, 6, 7]);
      const day = addDays(today, 2);
      const s = await slots(d, day);
      expect(s).toHaveLength(4);
      expect(s.every((x) => x.capacity === 1 && x.available === 1 && !x.blocked && !x.past)).toBe(true);
      // 09:00 in the site's zone, whatever the server's.
      const local = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(s[0]!.startsAt));
      expect(local).toBe('09:00');
      const overlap = await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, weekday: 3, startTime: '09:45', endTime: '11:00', slotMinutes: 15 });
      expect(json(overlap).code).toBe('SESSION_OVERLAP');
      const oneOffClash = await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, onDate: day, startTime: '09:30', endTime: '10:30', slotMinutes: 30 });
      expect(json(oneOffClash).code).toBe('SESSION_OVERLAP');
      const evening = await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, onDate: day, startTime: '18:00', endTime: '19:00', slotMinutes: 30, capacity: 3 });
      expect(evening.statusCode, evening.body).toBe(201);
      const s2 = await slots(d, day);
      expect(s2).toHaveLength(6);
      expect(s2.at(-1)).toMatchObject({ capacity: 3, available: 3 });
      expect(json(await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, onDate: addDays(today, -1), startTime: '09:00', endTime: '10:00', slotMinutes: 15 })).code).toBe('SESSION_PAST');
      expect(json(await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: t.staff.userId, weekday: 1, startTime: '09:00', endTime: '10:00', slotMinutes: 15 })).code).toBe('PRACTITIONER_INVALID');
    });

    it('the days and hours of a session never change; capacity and end may; nothing is deleted', async () => {
      const d = await doctorWith({ startTime: '13:00', endTime: '14:00', slotMinutes: 30 }, [2]);
      const list = json(await as(t.admin, 'GET', `/v1/schedules?practitionerUserId=${d.userId}`));
      const sess = list.sessions[0];
      expect(sess).toMatchObject({ weekday: 2, startTime: '13:00:00', slotMinutes: 30, ended: false });
      await expect(sqlAsTenant(`update schedule_session set start_time = '12:00' where id = $1`, [sess.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('SESSION_LOCKED') });
      await expect(sqlAsTenant(`delete from schedule_session where id = $1`, [sess.id])).rejects.toMatchObject({ code: '42501' });
      const up = await as(t.admin, 'PATCH', `/v1/schedules/sessions/${sess.id}`, { capacity: 2, validTo: addDays(today, 30) });
      expect(up.statusCode, up.body).toBe(200);
      expect(json(up)).toMatchObject({ capacity: 2, validTo: addDays(today, 30), affectedAppointments: [] });
      expect(json(await as(t.admin, 'PATCH', `/v1/schedules/sessions/${sess.id}`, { validTo: addDays(today, -5) })).code).toBe('SESSION_PAST');
    });

    it('a practitioner manages only their own schedule; the front desk records leave but not sessions', async () => {
      const d = await makeUser('doctor');
      const other = await makeUser('doctor');
      const own = await as(d, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, weekday: 4, startTime: '08:00', endTime: '09:00', slotMinutes: 20 });
      expect(own.statusCode, own.body).toBe(201);
      expect((await as(d, 'POST', '/v1/schedules/sessions', { practitionerUserId: other.userId, weekday: 4, startTime: '08:00', endTime: '09:00', slotMinutes: 20 })).statusCode).toBe(403);
      expect((await as(t.staff, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, weekday: 5, startTime: '08:00', endTime: '09:00', slotMinutes: 20 })).statusCode).toBe(403);
      const leave = await as(t.staff, 'POST', '/v1/schedules/blocks', { practitionerUserId: d.userId, fromDate: addDays(today, 10), toDate: addDays(today, 11), reason: 'Sick leave' });
      expect(leave.statusCode, leave.body).toBe(201);
      expect((await as(t.cashier, 'POST', '/v1/schedules/blocks', { practitionerUserId: d.userId, fromDate: addDays(today, 12), toDate: addDays(today, 12), reason: 'x' })).statusCode).toBe(403);
    });
  });

  // ============================================================================================
  describe('booking (FR-APT-002/003; UAT-004; EX-002)', () => {
    it('two users booking the same slot at once: exactly one wins, the other gets alternatives', async () => {
      const d = await doctorWith({ startTime: '10:00', endTime: '11:00', slotMinutes: 15 });
      const day = addDays(today, 3);
      const [first] = await slots(d, day);
      const patients = await Promise.all(Array.from({ length: 5 }, () => newPatient()));
      const res = await Promise.all(patients.map((p) => book(d, p.id, first!.startsAt)));
      const codes = res.map((r) => r.statusCode).sort();
      expect(codes).toEqual([201, 409, 409, 409, 409]);
      const lost = res.find((r) => r.statusCode === 409)!;
      expect(json(lost)).toMatchObject({ code: 'SLOT_TAKEN' });
      expect(json(lost).alternatives.length).toBeGreaterThan(0);
      expect(json(lost).alternatives[0].startsAt).not.toBe(first!.startsAt);
      expect((await slots(d, day))[0]).toMatchObject({ booked: 1, available: 0 });
      const won = json(res.find((r) => r.statusCode === 201)!);
      expect(won).toMatchObject({ status: 'booked', seat: 1, startsAt: first!.startsAt, rowVersion: 1 });
      // The database alone: a second live row in the same seat, or a seat beyond the capacity.
      await expect(sqlAsTenant(`insert into appointment (organization_id, site_id, patient_id, practitioner_user_id, session_id, starts_at, ends_at, seat) select organization_id, site_id, $2, practitioner_user_id, session_id, starts_at, ends_at, seat from appointment where id = $1`, [won.id, patients[1]!.id])).rejects.toMatchObject({ code: '23505' });
      await expect(sqlAsTenant(`insert into appointment (organization_id, site_id, patient_id, practitioner_user_id, session_id, starts_at, ends_at, seat) select organization_id, site_id, $2, practitioner_user_id, session_id, starts_at, ends_at, 2 from appointment where id = $1`, [won.id, patients[1]!.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('SLOT_UNAVAILABLE') });
    });

    it('a slot with capacity 3 takes three bookings, then refuses', async () => {
      const d = await doctorWith({ startTime: '08:00', endTime: '12:00', slotMinutes: 240, capacity: 3 }, [1, 2, 3, 4, 5, 6, 7]);
      const [slot] = await slots(d, addDays(today, 4));
      const ps = await Promise.all([newPatient(), newPatient(), newPatient(), newPatient()]);
      const seats = [];
      for (const p of ps.slice(0, 3)) seats.push(json(await book(d, p.id, slot!.startsAt)).seat);
      expect(seats.sort()).toEqual([1, 2, 3]);
      expect(json(await book(d, ps[3]!.id, slot!.startsAt)).code).toBe('SLOT_TAKEN');
    });

    it('only real, future, in-horizon slots of an active practitioner, for a patient not booked elsewhere at that time', async () => {
      const d = await doctorWith({ startTime: '14:00', endTime: '15:00', slotMinutes: 30 });
      const d2 = await doctorWith({ startTime: '14:00', endTime: '15:00', slotMinutes: 30 });
      const p = await newPatient();
      const day = addDays(today, 5);
      const [s1] = await slots(d, day);
      // Not on the slot grid.
      const off = new Date(new Date(s1!.startsAt).getTime() + 10 * 60_000).toISOString();
      expect(json(await book(d, p.id, off)).code).toBe('SLOT_UNAVAILABLE');
      // In the past.
      expect(json(await book(d, p.id, new Date(Date.now() - 86_400_000).toISOString())).code).toBe('SLOT_PAST');
      // Beyond the booking horizon.
      await setConfig('appointments.booking_horizon_days', 2);
      try {
        expect(json(await book(d, p.id, s1!.startsAt))).toMatchObject({ code: 'BEYOND_HORIZON', horizonDays: 2 });
      } finally {
        await setConfig('appointments.booking_horizon_days', 90);
      }
      expect((await book(d, p.id, s1!.startsAt)).statusCode).toBe(201);
      // The same patient with another doctor at the same time.
      const [o1] = await slots(d2, day);
      expect(json(await book(d2, p.id, o1!.startsAt)).code).toBe('PATIENT_BUSY');
      // Not a practitioner.
      expect(json(await as(t.staff, 'POST', '/v1/appointments', { patientId: p.id, practitionerUserId: t.staff.userId, startsAt: s1!.startsAt })).code).toBe('PRACTITIONER_INVALID');
    });

    it('leave blocks slots and names the appointments it hits; cancelling the leave frees them again', async () => {
      const d = await doctorWith({ startTime: '15:00', endTime: '16:00', slotMinutes: 30 });
      const day = addDays(today, 6);
      const [a1, a2] = await slots(d, day);
      const p = await newPatient();
      const appt = json(await book(d, p.id, a1!.startsAt));
      const block = json(await as(t.staff, 'POST', '/v1/schedules/blocks', { practitionerUserId: d.userId, fromDate: day, toDate: day, reason: 'Seminar' }));
      expect(block.affectedAppointments.map((x: { id: string }) => x.id)).toEqual([appt.id]);
      expect((await slots(d, day)).every((s) => s.blocked)).toBe(true);
      const p2 = await newPatient();
      const refused = json(await book(d, p2.id, a2!.startsAt));
      expect(refused.code).toBe('PRACTITIONER_UNAVAILABLE');
      const list = json(await as(t.staff, 'GET', `/v1/appointments?date=${day}&practitionerUserId=${d.userId}`));
      expect(list.appointments[0]).toMatchObject({ id: appt.id, onLeave: true });
      expect((await as(t.staff, 'POST', `/v1/schedules/blocks/${block.id}/cancel`)).statusCode).toBe(200);
      expect((await book(d, p2.id, a2!.startsAt)).statusCode).toBe(201);
      expect(json(await as(t.staff, 'POST', `/v1/schedules/blocks/${block.id}/cancel`)).code).toBe('BLOCK_LOCKED');
      await expect(sqlAsTenant(`update schedule_block set reason = 'edited' where id = $1`, [block.id])).rejects.toMatchObject({ code: 'UC001' });
    });
  });

  // ============================================================================================
  describe('changes (FR-APT-004, 010)', () => {
    it('reschedule = a recorded change with its reason; the old seat is free again; history written by the database', async () => {
      const d = await doctorWith({ startTime: '11:00', endTime: '12:00', slotMinutes: 15 });
      const day = addDays(today, 7);
      const [s1, s2] = await slots(d, day);
      const p = await newPatient();
      const a = json(await book(d, p.id, s1!.startsAt, { reason: 'Follow-up' }));
      expect((await as(t.staff, 'POST', `/v1/appointments/${a.id}/reschedule`, { startsAt: s2!.startsAt, rowVersion: a.rowVersion })).statusCode).toBe(400); // no reason
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/reschedule`, { startsAt: s1!.startsAt, reason: 'Same', rowVersion: a.rowVersion })).code).toBe('RESCHEDULE_SAME');
      const moved = json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/reschedule`, { startsAt: s2!.startsAt, reason: 'Patient asked for later', rowVersion: a.rowVersion }));
      expect(moved).toMatchObject({ startsAt: s2!.startsAt, rescheduleCount: 1, changeReason: 'Patient asked for later', rowVersion: 2 });
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/reschedule`, { startsAt: s1!.startsAt, reason: 'Stale', rowVersion: 1 })).code).toBe('STALE_RECORD');
      const p2 = await newPatient();
      expect((await book(d, p2.id, s1!.startsAt)).statusCode).toBe(201); // old slot free
      const view = json(await as(t.staff, 'GET', `/v1/appointments/${a.id}`));
      expect(view.events.map((e: { kind: string }) => e.kind)).toEqual(['booked', 'rescheduled']);
      expect(view.events[1]).toMatchObject({ fromStartsAt: s1!.startsAt, toStartsAt: s2!.startsAt, reason: 'Patient asked for later', actorName: expect.any(String) });
      // The database alone: no silent move, no edited history, nothing deleted.
      await expect(sqlAsTenant(`update appointment set starts_at = starts_at + interval '15 minutes', ends_at = ends_at + interval '15 minutes' where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update appointment_event set reason = 'edited' where appointment_id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`delete from appointment where id = $1`, [a.id])).rejects.toMatchObject({ code: '42501' });
    });

    it('confirm once; cancel needs a reason, frees the seat and is final', async () => {
      const d = await doctorWith({ startTime: '16:00', endTime: '17:00', slotMinutes: 30 });
      const [s1] = await slots(d, addDays(today, 8));
      const p = await newPatient();
      const a = json(await book(d, p.id, s1!.startsAt, { channel: 'phone' }));
      const c = json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/confirm`, { rowVersion: a.rowVersion }));
      expect(c).toMatchObject({ status: 'confirmed', confirmedBy: t.staff.userId });
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/confirm`, { rowVersion: c.rowVersion })).code).toBe('APPOINTMENT_STATE');
      expect((await as(t.staff, 'POST', `/v1/appointments/${a.id}/cancel`, { rowVersion: c.rowVersion })).statusCode).toBe(400);
      const x = json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/cancel`, { reason: 'Patient recovered', rowVersion: c.rowVersion }));
      expect(x).toMatchObject({ status: 'cancelled', cancelReason: 'Patient recovered' });
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/check-in`, { rowVersion: x.rowVersion })).code).toBe('APPOINTMENT_STATE');
      expect((await book(d, (await newPatient()).id, s1!.startsAt)).statusCode).toBe(201);
      await expect(sqlAsTenant(`update appointment set status = 'booked', cancelled_at = null, cancelled_by = null, cancel_reason = null where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      const ev = json(await as(t.staff, 'GET', `/v1/appointments/${a.id}`)).events.map((e: { kind: string }) => e.kind);
      expect(ev).toEqual(['booked', 'confirmed', 'cancelled']);
    });

    it('a no-show is recorded only after the start (+ the clinic\'s grace), releases the seat, deletes nothing', async () => {
      const d = await doctorWith({ startTime: '00:00', endTime: '23:45', slotMinutes: 15 });
      const p = await newPatient();
      const [future] = (await slots(d, addDays(today, 1)));
      const f = json(await book(d, p.id, future!.startsAt));
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${f.id}/no-show`, { rowVersion: f.rowVersion })).code).toBe('NO_SHOW_TOO_EARLY');
      await expect(sqlAsTenant(`update appointment set status = 'no_show', no_show_at = now(), no_show_by = $2, row_version = row_version + 1 where id = $1`, [f.id, t.staff.userId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('NO_SHOW_TOO_EARLY') });
      // An appointment that started an hour ago (written directly: the API never books the past).
      const p2 = await newPatient();
      const r = await sqlAsTenant(
        `insert into appointment (organization_id, site_id, patient_id, practitioner_user_id, session_id, starts_at, ends_at, seat, created_by)
         select organization_id, site_id, $2, practitioner_user_id, id, date_trunc('hour', now()) - interval '1 hour', date_trunc('hour', now()) - interval '45 minutes', 1, $3
           from schedule_session where practitioner_user_id = $1 limit 1 returning id`,
        [d.userId, p2.id, t.staff.userId],
      );
      const pastId = r.rows[0].id as string;
      const ns = json(await as(t.staff, 'POST', `/v1/appointments/${pastId}/no-show`, { rowVersion: 1 }));
      expect(ns).toMatchObject({ status: 'no_show', noShowBy: t.staff.userId });
      expect(json(await as(t.staff, 'GET', `/v1/appointments/${pastId}`)).events.map((e: { kind: string }) => e.kind)).toEqual(['booked', 'no_show']);
    });
  });

  // ============================================================================================
  describe('check-in (FR-APT-006; BR-006)', () => {
    it('on its day the appointment joins the queue once; the encounter follows the ticket; another day is refused', async () => {
      const d = await doctorWith({ startTime: '00:00', endTime: '23:45', slotMinutes: 15 });
      const p = await newPatient();
      await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' });
      // Today's appointment, written for "now" (the slot grid may have no future slot left today).
      const r = await sqlAsTenant(
        `insert into appointment (organization_id, site_id, patient_id, practitioner_user_id, session_id, starts_at, ends_at, seat, reason, created_by)
         select organization_id, site_id, $2, practitioner_user_id, id, now(), now() + interval '15 minutes', 1, 'Blood pressure check', $3
           from schedule_session where practitioner_user_id = $1 limit 1 returning id`,
        [d.userId, p.id, t.staff.userId],
      );
      const id = r.rows[0].id as string;
      const ci = await as(t.staff, 'POST', `/v1/appointments/${id}/check-in`, { rowVersion: 1 });
      expect(ci.statusCode, ci.body).toBe(200);
      const { appointment, ticket } = json(ci);
      expect(appointment).toMatchObject({ status: 'checked_in', queueTicketId: ticket.id, checkedInBy: t.staff.userId });
      expect(ticket).toMatchObject({ kind: 'appointment', practitionerUserId: d.userId, reason: 'Blood pressure check', status: 'waiting', serviceDate: today });
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${id}/check-in`, { rowVersion: appointment.rowVersion })).code).toBe('APPOINTMENT_STATE');
      await expect(sqlAsTenant(`update appointment set checked_in_at = now() where id = $1`, [id])).rejects.toMatchObject({ code: 'UC001' });
      const board = json(await as(t.staff, 'GET', '/v1/queue'));
      expect(board.tickets.find((x: { id: string }) => x.id === ticket.id)).toMatchObject({ kind: 'appointment', appointment: { id } });
      // The doctor starts the encounter from the ticket: the appointment reads "in consultation".
      const e = await as(d, 'POST', '/v1/encounters', { patientId: p.id, queueTicketId: ticket.id });
      expect(e.statusCode, e.body).toBe(201);
      const day = json(await as(t.staff, 'GET', `/v1/appointments?date=${today}&practitionerUserId=${d.userId}`));
      expect(day.appointments.find((x: { id: string }) => x.id === id)).toMatchObject({ status: 'checked_in', displayStatus: 'in_consultation', ticket: { label: ticket.label } });
      // Tomorrow's appointment is not checked in today.
      const [tomorrow] = await slots(d, addDays(today, 1));
      const p2 = await newPatient();
      const f = json(await book(d, p2.id, tomorrow!.startsAt));
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${f.id}/check-in`, { rowVersion: f.rowVersion })).code).toBe('CHECK_IN_NOT_TODAY');
    });

    it('a patient already waiting as a walk-in is not queued twice', async () => {
      const d = await doctorWith({ startTime: '00:00', endTime: '23:45', slotMinutes: 15 });
      const p = await newPatient();
      expect((await as(t.staff, 'POST', '/v1/queue', { patientId: p.id })).statusCode).toBe(201);
      const r = await sqlAsTenant(
        `insert into appointment (organization_id, site_id, patient_id, practitioner_user_id, session_id, starts_at, ends_at, seat, created_by)
         select organization_id, site_id, $2, practitioner_user_id, id, now(), now() + interval '15 minutes', 1, $3 from schedule_session where practitioner_user_id = $1 limit 1 returning id`,
        [d.userId, p.id, t.staff.userId],
      );
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${r.rows[0].id}/check-in`, { rowVersion: 1 })).code).toBe('ALREADY_IN_QUEUE');
    });
  });

  // ============================================================================================
  describe('review hardening', () => {
    const weekdayOf = (day: string) => ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

    it('the history names who did each step, even when two people act on one appointment', async () => {
      const d = await doctorWith({ startTime: '09:00', endTime: '10:00', slotMinutes: 30 });
      const [s1] = await slots(d, addDays(today, 11));
      const a = json(await book(d, (await newPatient()).id, s1!.startsAt));
      const c = json(await as(t.admin, 'POST', `/v1/appointments/${a.id}/confirm`, { rowVersion: a.rowVersion }));
      expect((await as(t.staff, 'POST', `/v1/appointments/${a.id}/cancel`, { reason: 'Patient called to cancel', rowVersion: c.rowVersion })).statusCode).toBe(200);
      const ev = json(await as(t.staff, 'GET', `/v1/appointments/${a.id}`)).events as { kind: string; actorUserId: string }[];
      expect(ev.map((e) => [e.kind, e.actorUserId])).toEqual([['booked', t.staff.userId], ['confirmed', t.admin.userId], ['cancelled', t.staff.userId]]);
    });

    it('capacity never drops below what is booked in a slot, and a full slot stays full', async () => {
      const d = await makeUser('doctor');
      const day = addDays(today, 12);
      const sess = json(await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, onDate: day, startTime: '08:00', endTime: '09:00', slotMinutes: 60, capacity: 3 }));
      const [slot] = await slots(d, day);
      const booked: Record<string, any>[] = [];
      for (let i = 0; i < 3; i++) booked.push(json(await book(d, (await newPatient()).id, slot!.startsAt)));
      expect(json(await as(t.admin, 'PATCH', `/v1/schedules/sessions/${sess.id}`, { capacity: 1 }))).toMatchObject({ code: 'CAPACITY_IN_USE', booked: 3 });
      await as(t.staff, 'POST', `/v1/appointments/${booked[0]!.id}/cancel`, { reason: 'No longer needed', rowVersion: booked[0]!.rowVersion });
      expect((await as(t.admin, 'PATCH', `/v1/schedules/sessions/${sess.id}`, { capacity: 2 })).statusCode).toBe(200);
      expect(json(await book(d, (await newPatient()).id, slot!.startsAt)).code).toBe('SLOT_TAKEN');
    });

    it('extending or reactivating a session cannot make it overlap another one', async () => {
      const d = await makeUser('doctor');
      const day = addDays(today, 14);
      const weekly = json(await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, weekday: weekdayOf(day), startTime: '09:00', endTime: '10:00', slotMinutes: 15, validTo: addDays(day, -1) }));
      expect(weekly.id).toBeDefined();
      const once = json(await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, onDate: day, startTime: '09:30', endTime: '10:30', slotMinutes: 30 }));
      expect(once.id).toBeDefined();
      expect(json(await as(t.admin, 'PATCH', `/v1/schedules/sessions/${weekly.id}`, { validTo: null })).code).toBe('SESSION_OVERLAP');
      expect((await as(t.admin, 'PATCH', `/v1/schedules/sessions/${once.id}`, { active: false })).statusCode).toBe(200);
      expect((await as(t.admin, 'PATCH', `/v1/schedules/sessions/${weekly.id}`, { validTo: null })).statusCode).toBe(200);
      expect(json(await as(t.admin, 'PATCH', `/v1/schedules/sessions/${once.id}`, { active: true })).code).toBe('SESSION_OVERLAP');
    });

    it('a successor session with another slot length cannot double-book the practitioner', async () => {
      const d = await makeUser('doctor');
      const day = addDays(today, 15);
      const old = json(await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, weekday: weekdayOf(day), startTime: '09:00', endTime: '10:00', slotMinutes: 15 }));
      const s15 = await slots(d, day);
      const kept = json(await book(d, (await newPatient()).id, s15[1]!.startsAt)); // 09:15–09:30
      const ended = json(await as(t.admin, 'PATCH', `/v1/schedules/sessions/${old.id}`, { validTo: addDays(day, -1) }));
      expect(ended.affectedAppointments.map((x: { id: string }) => x.id)).toEqual([kept.id]);
      expect((await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, weekday: weekdayOf(day), startTime: '09:00', endTime: '10:00', slotMinutes: 20, validFrom: day })).statusCode).toBe(201);
      const s20 = await slots(d, day);
      expect(s20[0]).toMatchObject({ busy: true, bookable: false }); // 09:00–09:20 overlaps the kept 09:15
      expect(json(await book(d, (await newPatient()).id, s20[0]!.startsAt)).code).toBe('PRACTITIONER_BUSY');
      expect((await book(d, (await newPatient()).id, s20[2]!.startsAt)).statusCode).toBe(201); // 09:40 is free
    });

    it('a booking waiting on a new leave sees it (no booking slips into a leave unreported)', async () => {
      const d = await doctorWith({ startTime: '10:00', endTime: '11:00', slotMinutes: 30 });
      const day = addDays(today, 16);
      const [s1] = await slots(d, day);
      const c = appClient();
      await c.connect();
      try {
        await c.query('BEGIN');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
        await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`schedule:${d.userId}`]);
        await c.query(`insert into schedule_block (organization_id, practitioner_user_id, starts_at, ends_at, reason) values ($1, $2, $3::timestamptz - interval '1 hour', $3::timestamptz + interval '2 hours', 'Emergency leave')`, [t.id, d.userId, s1!.startsAt]);
        const pending = book(d, (await newPatient()).id, s1!.startsAt);
        await new Promise((r) => setTimeout(r, 400));
        await c.query('COMMIT');
        expect(json(await pending).code).toBe('PRACTITIONER_UNAVAILABLE');
      } finally {
        await c.end();
      }
    });

    it('impossible dates, endless leave and instants without an offset are 400, never 500', async () => {
      const d = await doctorWith({ startTime: '11:00', endTime: '12:00', slotMinutes: 30 });
      for (const url of ['/v1/appointments/slots?date=2027-02-30', '/v1/appointments?date=2027-02-30', '/v1/queue?date=2027-02-30', '/v1/appointments/slots?date=9999-12-31&days=14', '/v1/billing/worklist?date=2027-13-01']) {
        const r = await as(url.includes('worklist') ? t.cashier : t.staff, 'GET', url);
        expect(r.statusCode, `${url}: ${r.body}`).toBe(400);
      }
      expect((await as(t.admin, 'POST', '/v1/schedules/sessions', { practitionerUserId: d.userId, onDate: '2027-02-30', startTime: '09:00', endTime: '10:00', slotMinutes: 15 })).statusCode).toBe(400);
      expect((await as(t.staff, 'POST', '/v1/schedules/blocks', { practitionerUserId: d.userId, fromDate: '2027-02-30', toDate: '2027-03-01', reason: 'x' })).statusCode).toBe(400);
      expect(json(await as(t.staff, 'POST', '/v1/schedules/blocks', { practitionerUserId: d.userId, fromDate: addDays(today, 1), toDate: addDays(today, 400), reason: 'Sabbatical' })).code).toBe('BLOCK_TOO_LONG');
      const [s1] = await slots(d, addDays(today, 17));
      const local = s1!.startsAt.replace(/Z$|[+-]\d{2}:\d{2}$/, '').replace(/\.\d{3}$/, '');
      expect((await book(d, (await newPatient()).id, local)).statusCode).toBe(400);
    });

    it('slots beyond the booking horizon are shown as not bookable', async () => {
      const d = await doctorWith({ startTime: '12:00', endTime: '13:00', slotMinutes: 30 });
      await setConfig('appointments.booking_horizon_days', 2);
      try {
        const far = await slots(d, addDays(today, 5));
        expect(far.every((x) => x.beyondHorizon === true && x.bookable === false && x.available === 1)).toBe(true);
      } finally {
        await setConfig('appointments.booking_horizon_days', 90);
      }
    });

    it('roles without patient access see no visit or cancellation reasons', async () => {
      const d = await doctorWith({ startTime: '13:00', endTime: '14:00', slotMinutes: 30 });
      const day = addDays(today, 18);
      const [s1] = await slots(d, day);
      const a = json(await book(d, (await newPatient()).id, s1!.startsAt, { reason: 'Sensitive follow-up' }));
      const manager = await makeUser('manager');
      const one = json(await as(manager, 'GET', `/v1/appointments/${a.id}`));
      expect(one).toMatchObject({ reason: null, patient: null });
      expect(one.events.every((e: { reason: string | null }) => e.reason === null)).toBe(true);
      const day1 = json(await as(manager, 'GET', `/v1/appointments?date=${day}&practitionerUserId=${d.userId}`));
      expect(day1.appointments[0]).toMatchObject({ reason: null, patient: null });
      expect((await as(manager, 'GET', '/v1/queue')).statusCode).toBe(403);
    });

    it('a checked-in patient is not double-booked; a cancelled ticket shows; a deceased patient is not rescheduled', async () => {
      const d = await doctorWith({ startTime: '00:00', endTime: '23:45', slotMinutes: 15 });
      const d2 = await doctorWith({ startTime: '00:00', endTime: '23:45', slotMinutes: 15 });
      const p = await newPatient();
      const r = await sqlAsTenant(
        `insert into appointment (organization_id, site_id, patient_id, practitioner_user_id, session_id, starts_at, ends_at, seat, created_by)
         select organization_id, site_id, $2, practitioner_user_id, id, now(), now() + interval '15 minutes', 1, $3 from schedule_session where practitioner_user_id = $1 limit 1 returning id`,
        [d.userId, p.id, t.staff.userId],
      );
      const id = r.rows[0].id as string;
      const ci = json(await as(t.staff, 'POST', `/v1/appointments/${id}/check-in`, { rowVersion: 1 }));
      await expect(sqlAsTenant(
        `insert into appointment (organization_id, site_id, patient_id, practitioner_user_id, session_id, starts_at, ends_at, seat, created_by)
         select organization_id, site_id, $2, practitioner_user_id, id, now() + interval '5 minutes', now() + interval '20 minutes', 1, $3 from schedule_session where practitioner_user_id = $1 limit 1`,
        [d2.userId, p.id, t.staff.userId],
      )).rejects.toMatchObject({ code: '23P01' });
      expect((await as(t.staff, 'POST', `/v1/queue/${ci.ticket.id}/cancel`, { reason: 'Left before being seen' })).statusCode).toBe(200);
      const list = json(await as(t.staff, 'GET', `/v1/appointments?date=${today}&practitionerUserId=${d.userId}`));
      expect(list.appointments.find((x: { id: string }) => x.id === id)).toMatchObject({ status: 'checked_in', displayStatus: 'cancelled' });
      // Deceased.
      const q = await newPatient();
      const [s1, s2] = await slots(d2, addDays(today, 19));
      const a = json(await book(d2, q.id, s1!.startsAt));
      const pv = json(await as(t.staff, 'GET', `/v1/patients/${q.id}`));
      expect((await as(t.staff, 'PATCH', `/v1/patients/${q.id}`, { status: 'deceased', rowVersion: pv.rowVersion })).statusCode).toBe(200);
      expect(json(await as(t.staff, 'POST', `/v1/appointments/${a.id}/reschedule`, { startsAt: s2!.startsAt, reason: 'Moved', rowVersion: a.rowVersion })).code).toBe('PATIENT_NOT_ACTIVE');
    });

    it('the database refuses forged history, rewound versions, borrowed tickets and off-length slots', async () => {
      const d = await doctorWith({ startTime: '00:00', endTime: '23:45', slotMinutes: 15 });
      const [s1] = await slots(d, addDays(today, 20));
      const a = json(await book(d, (await newPatient()).id, s1!.startsAt));
      await expect(sqlAsTenant(`insert into appointment_event (organization_id, appointment_id, kind, reason) values ($1, $2, 'cancelled', 'forged')`, [t.id, a.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('HISTORY_LOCKED') });
      await expect(sqlAsTenant(`update appointment set reason = 'x', row_version = 1 where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update appointment set ends_at = ends_at + interval '1 hour', change_reason = 'longer', reschedule_count = 1, row_version = 2 where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('SLOT_UNAVAILABLE') });
      const other = await newPatient();
      const tk = json(await as(t.staff, 'POST', '/v1/queue', { patientId: other.id }));
      await expect(sqlAsTenant(`update appointment set status = 'checked_in', checked_in_at = now(), checked_in_by = $2, queue_ticket_id = $3, row_version = 2 where id = $1`, [a.id, t.staff.userId, tk.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('queue ticket') });
    });
  });

  // ============================================================================================
  describe('reading and who may do what (RBAC §3.1, G-6)', () => {
    it('the day list names patients for those who may see them, logs the read, and hides names from others', async () => {
      const d = await doctorWith({ startTime: '12:00', endTime: '13:00', slotMinutes: 30 });
      const day = addDays(today, 9);
      const [s1] = await slots(d, day);
      const p = await newPatient();
      const a = json(await book(d, p.id, s1!.startsAt, { reason: 'Vaccination' }));
      const list = json(await as(t.staff, 'GET', `/v1/appointments?date=${day}&practitionerUserId=${d.userId}`));
      expect(list.appointments).toHaveLength(1);
      expect(list.appointments[0]).toMatchObject({ id: a.id, displayStatus: 'booked', patient: { id: p.id, displayName: expect.stringContaining('Booker') }, practitionerName: expect.any(String), onLeave: false });
      const byPatient = json(await as(t.staff, 'GET', `/v1/appointments?patientId=${p.id}`));
      expect(byPatient.appointments.map((x: { id: string }) => x.id)).toEqual([a.id]);
      const logged = json(await as(t.admin, 'GET', '/v1/audit-events?action=appointment.list_viewed&category=read')) as unknown as unknown[];
      expect(logged.length).toBeGreaterThan(0);
      const manager = await makeUser('manager');
      const m = json(await as(manager, 'GET', `/v1/appointments?date=${day}&practitionerUserId=${d.userId}`));
      expect(m.appointments[0].patient).toBeNull();
      expect((await as(manager, 'GET', `/v1/appointments?patientId=${p.id}`)).statusCode).toBe(400);
    });

    it('doctors read but do not book; the cashier sees no appointments', async () => {
      const d = await doctorWith({ startTime: '17:00', endTime: '18:00', slotMinutes: 30 });
      const [s1] = await slots(d, addDays(today, 10));
      const p = await newPatient();
      expect((await book(d, p.id, s1!.startsAt, {}, t.doctor)).statusCode).toBe(403);
      expect((await as(t.doctor, 'GET', `/v1/appointments?date=${today}`)).statusCode).toBe(200);
      expect((await as(t.cashier, 'GET', `/v1/appointments?date=${today}`)).statusCode).toBe(403);
      expect((await as(t.cashier, 'GET', '/v1/appointments/slots')).statusCode).toBe(403);
    });
  });
});
