/**
 * Drizzle mirror of migration 0008 (schedules & appointments). The SQL file is the source of
 * truth: RLS, the exclusion constraints, the seat uniqueness, the guards and the history
 * trigger live there only.
 */
import { boolean, date, integer, pgTable, smallint, text, time, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const scheduleSession = pgTable('schedule_session', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  practitionerUserId: uuid('practitioner_user_id').notNull(),
  /** ISO weekday, 1 = Monday … 7 = Sunday; null for a one-off session. */
  weekday: smallint('weekday'),
  onDate: date('on_date'),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  slotMinutes: smallint('slot_minutes').notNull(),
  capacity: smallint('capacity').notNull().default(1),
  validFrom: date('valid_from').notNull(),
  validTo: date('valid_to'),
  note: text('note'),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type ScheduleSessionRow = typeof scheduleSession.$inferSelect;

export const BLOCK_KINDS = ['leave', 'other'] as const;
export const scheduleBlock = pgTable('schedule_block', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  practitionerUserId: uuid('practitioner_user_id').notNull(),
  startsAt: ts('starts_at').notNull(),
  endsAt: ts('ends_at').notNull(),
  kind: text('kind', { enum: BLOCK_KINDS }).notNull().default('leave'),
  reason: text('reason').notNull(),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type ScheduleBlockRow = typeof scheduleBlock.$inferSelect;

export const APPOINTMENT_STATUSES = ['booked', 'confirmed', 'checked_in', 'cancelled', 'no_show'] as const;
export const APPOINTMENT_CHANNELS = ['desk', 'phone', 'online', 'other'] as const;
export const appointment = pgTable('appointment', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  practitionerUserId: uuid('practitioner_user_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  startsAt: ts('starts_at').notNull(),
  endsAt: ts('ends_at').notNull(),
  seat: smallint('seat').notNull(),
  status: text('status', { enum: APPOINTMENT_STATUSES }).notNull().default('booked'),
  reason: text('reason'),
  channel: text('channel', { enum: APPOINTMENT_CHANNELS }).notNull().default('desk'),
  changeReason: text('change_reason'),
  rescheduleCount: integer('reschedule_count').notNull().default(0),
  confirmedAt: ts('confirmed_at'),
  confirmedBy: uuid('confirmed_by'),
  checkedInAt: ts('checked_in_at'),
  checkedInBy: uuid('checked_in_by'),
  queueTicketId: uuid('queue_ticket_id'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
  noShowAt: ts('no_show_at'),
  noShowBy: uuid('no_show_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  rowVersion: integer('row_version').notNull().default(1),
});
export type AppointmentRow = typeof appointment.$inferSelect;

export const appointmentEvent = pgTable('appointment_event', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  appointmentId: uuid('appointment_id').notNull(),
  kind: text('kind', { enum: ['booked', 'rescheduled', 'reason_changed', 'confirmed', 'checked_in', 'cancelled', 'no_show'] }).notNull(),
  fromStartsAt: ts('from_starts_at'),
  toStartsAt: ts('to_starts_at'),
  fromPractitionerId: uuid('from_practitioner_id'),
  toPractitionerId: uuid('to_practitioner_id'),
  reason: text('reason'),
  actorUserId: uuid('actor_user_id'),
  at: ts('at').notNull().defaultNow(),
});
