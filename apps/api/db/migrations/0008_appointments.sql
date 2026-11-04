-- ============================================================================
-- 0008 — Doctor schedules and appointments (BRD §4.3, UC-02; FR-APT-001…004, 006, 010, 013;
-- BR-005, BR-006, BR-012, BR-013; UAT-004, EX-002)
--
-- A practitioner's schedule is a set of sessions — weekly (every Monday 08:00–12:00) or one-off
-- (Saturday 2 Nov 09:00–11:00) — cut into slots of a fixed length, each with a capacity (1 =
-- timed appointments; more = a quota per slot). Leave and other unavailability are blocks.
-- Times of day are the SITE's local time; instants are stored in UTC (BR-013).
--
-- An appointment is not an encounter (BR-006): checking it in creates a queue ticket, and the
-- existing queue → encounter flow takes over. The database refuses what must never happen:
--   · two bookings in the same seat of the same practitioner's slot, whatever runs concurrently
--     (unique seat per slot) — and a seat beyond the session's capacity (UAT-004, FR-APT-003);
--   · one patient in two overlapping live appointments;
--   · status changes outside the workflow; check-in recorded more than once (FR-APT-006);
--     a no-show before the appointment even started; a cancellation without a reason;
--   · rescheduling without a reason — and every change leaves an event the database writes
--     itself, so the history is complete whatever the service does (FR-APT-004).
-- Nothing here is ever deleted: sessions end or are deactivated, blocks are cancelled,
-- appointments are cancelled.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Schedule sessions (FR-APT-001)
-- ----------------------------------------------------------------------------
CREATE TABLE schedule_session (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id               uuid NOT NULL,
  practitioner_user_id  uuid NOT NULL,
  weekday               smallint CHECK (weekday BETWEEN 1 AND 7),   -- ISO 8601: 1 = Monday … 7 = Sunday
  on_date               date,                                      -- a one-off extra session
  start_time            time NOT NULL,                             -- site local time
  end_time              time NOT NULL,                             -- up to 24:00
  -- The ISO weekday the session runs on, for both kinds (one exclusion covers both).
  dow                   smallint GENERATED ALWAYS AS (coalesce(weekday, extract(isodow FROM on_date)::smallint)) STORED,
  slot_minutes          smallint NOT NULL CHECK (slot_minutes BETWEEN 5 AND 720),
  capacity              smallint NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 200),
  valid_from            date NOT NULL,
  valid_to              date,
  note                  text CHECK (note IS NULL OR length(note) <= 200),
  active                boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  CONSTRAINT schedule_session_kind CHECK ((weekday IS NULL) <> (on_date IS NULL)),
  CONSTRAINT schedule_session_one_off CHECK (on_date IS NULL OR (valid_from = on_date AND valid_to = on_date)),
  CONSTRAINT schedule_session_validity CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT schedule_session_times CHECK (end_time > start_time AND extract(epoch FROM (end_time - start_time)) >= slot_minutes * 60),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, practitioner_user_id) REFERENCES app_user (organization_id, id)
);

-- Minutes since midnight, for overlap checks on times of day.
CREATE OR REPLACE FUNCTION app.minute_of_day(t time) RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (extract(hour FROM t) * 60 + extract(minute FROM t))::integer
$$;

-- A practitioner is never in two active sessions at once — weekly or one-off, created, extended
-- or reactivated (a one-off is a session valid on its one date). Times of day are compared in
-- local time: one practitioner's sessions live in one time zone (single-site Free Core); the
-- appointment-level exclusion below compares instants whatever the zones.
ALTER TABLE schedule_session ADD CONSTRAINT schedule_session_overlap EXCLUDE USING gist (
  organization_id WITH =,
  practitioner_user_id WITH =,
  dow WITH =,
  daterange(valid_from, valid_to, '[]') WITH &&,
  int4range(app.minute_of_day(start_time), app.minute_of_day(end_time)) WITH &&
) WHERE (active);
CREATE INDEX schedule_session_lookup ON schedule_session (organization_id, practitioner_user_id, active);
CREATE TRIGGER schedule_session_touch BEFORE UPDATE ON schedule_session FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The shape of a session is fixed once created (appointments hang on its slots): to change the
-- hours, end it and start a new one. Its capacity, end date, note and active flag may change.
CREATE OR REPLACE FUNCTION app.schedule_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- (`dow` is generated from frozen columns, and not yet computed in a BEFORE trigger.)
  IF (to_jsonb(NEW) - ARRAY['capacity', 'valid_to', 'note', 'active', 'updated_at', 'updated_by', 'dow'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['capacity', 'valid_to', 'note', 'active', 'updated_at', 'updated_by', 'dow']) THEN
    RAISE EXCEPTION 'SESSION_LOCKED: the days and hours of a session never change; end it and add a new one' USING ERRCODE = 'UC001';
  END IF;
  IF OLD.on_date IS NOT NULL AND NEW.valid_to IS DISTINCT FROM OLD.valid_to THEN
    RAISE EXCEPTION 'SESSION_LOCKED: a one-off session is deactivated, not ended' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER schedule_session_guard BEFORE UPDATE ON schedule_session FOR EACH ROW EXECUTE FUNCTION app.schedule_session_guard();
SELECT app.enable_tenant_rls('schedule_session');

-- ----------------------------------------------------------------------------
-- Leave and other unavailability (FR-APT-001: breaks, leave and exceptions)
-- ----------------------------------------------------------------------------
CREATE TABLE schedule_block (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  practitioner_user_id  uuid NOT NULL,
  starts_at             timestamptz NOT NULL,
  ends_at               timestamptz NOT NULL,
  kind                  text NOT NULL DEFAULT 'leave' CHECK (kind IN ('leave', 'other')),
  reason                text NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  cancelled_at          timestamptz,
  cancelled_by          uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  CONSTRAINT schedule_block_range CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '366 days'),
  CONSTRAINT schedule_block_cancel CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, practitioner_user_id) REFERENCES app_user (organization_id, id)
);
CREATE INDEX schedule_block_lookup ON schedule_block (organization_id, practitioner_user_id, starts_at) WHERE cancelled_at IS NULL;
CREATE OR REPLACE FUNCTION app.schedule_block_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['cancelled_at', 'cancelled_by']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['cancelled_at', 'cancelled_by']) THEN
    RAISE EXCEPTION 'BLOCK_LOCKED: a block is only ever cancelled, once' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER schedule_block_guard BEFORE UPDATE ON schedule_block FOR EACH ROW EXECUTE FUNCTION app.schedule_block_guard();
SELECT app.enable_tenant_rls('schedule_block');

-- ----------------------------------------------------------------------------
-- Appointments (FR-APT-002…004, 006, 010). States: booked → confirmed → checked_in, or
-- cancelled / no_show. "In consultation" and "completed" are read from the queue ticket and
-- the encounter the check-in started — one truth, not two (BR-006).
-- ----------------------------------------------------------------------------
CREATE TABLE appointment (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id               uuid NOT NULL,
  patient_id            uuid NOT NULL,
  practitioner_user_id  uuid NOT NULL,
  session_id            uuid NOT NULL,
  starts_at             timestamptz NOT NULL,
  ends_at               timestamptz NOT NULL,
  seat                  smallint NOT NULL CHECK (seat >= 1),
  status                text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'confirmed', 'checked_in', 'cancelled', 'no_show')),
  reason                text CHECK (reason IS NULL OR length(reason) <= 500),
  channel               text NOT NULL DEFAULT 'desk' CHECK (channel IN ('desk', 'phone', 'online', 'other')),
  -- Why the last reschedule happened (required by the guard on every reschedule).
  change_reason         text CHECK (change_reason IS NULL OR length(change_reason) BETWEEN 3 AND 500),
  reschedule_count      integer NOT NULL DEFAULT 0 CHECK (reschedule_count >= 0),
  confirmed_at          timestamptz,
  confirmed_by          uuid,
  checked_in_at         timestamptz,
  checked_in_by         uuid,
  queue_ticket_id       uuid,
  cancelled_at          timestamptz,
  cancelled_by          uuid,
  cancel_reason         text CHECK (cancel_reason IS NULL OR length(cancel_reason) BETWEEN 3 AND 500),
  no_show_at            timestamptz,
  no_show_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  row_version           integer NOT NULL DEFAULT 1,
  CONSTRAINT appointment_time CHECK (ends_at > starts_at),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, practitioner_user_id) REFERENCES app_user (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES schedule_session (organization_id, id),
  FOREIGN KEY (organization_id, queue_ticket_id) REFERENCES queue_ticket (organization_id, id)
);
-- FR-APT-003 / UAT-004: one booking per seat of a slot, whatever runs concurrently. A seat is
-- released by cancellation or no-show; a checked-in patient keeps it.
CREATE UNIQUE INDEX appointment_seat_uq ON appointment (organization_id, practitioner_user_id, starts_at, seat) WHERE status IN ('booked', 'confirmed', 'checked_in');
CREATE UNIQUE INDEX appointment_ticket_uq ON appointment (organization_id, queue_ticket_id) WHERE queue_ticket_id IS NOT NULL;
-- A patient is never in two overlapping live appointments.
ALTER TABLE appointment ADD CONSTRAINT appointment_patient_overlap EXCLUDE USING gist (
  organization_id WITH =,
  patient_id WITH =,
  tstzrange(starts_at, ends_at, '[)') WITH &&
) WHERE (status IN ('booked', 'confirmed', 'checked_in'));
-- A practitioner is never in two overlapping live appointments of different sessions — whatever
-- the slot lengths, the sites or their time zones (seats of one slot share its time on purpose).
ALTER TABLE appointment ADD CONSTRAINT appointment_practitioner_overlap EXCLUDE USING gist (
  organization_id WITH =,
  practitioner_user_id WITH =,
  session_id WITH <>,
  tstzrange(starts_at, ends_at, '[)') WITH &&
) WHERE (status IN ('booked', 'confirmed', 'checked_in'));
CREATE INDEX appointment_day_idx ON appointment (organization_id, site_id, starts_at);
CREATE INDEX appointment_practitioner_idx ON appointment (organization_id, practitioner_user_id, starts_at);
CREATE INDEX appointment_patient_idx ON appointment (organization_id, patient_id, starts_at DESC);
CREATE TRIGGER appointment_touch BEFORE UPDATE ON appointment FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE OR REPLACE FUNCTION app.appointment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_session record;
  v_ticket  record;
  changed   text[];
  moved     boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'booked' OR NEW.reschedule_count <> 0 OR NEW.change_reason IS NOT NULL
       OR NEW.confirmed_at IS NOT NULL OR NEW.confirmed_by IS NOT NULL
       OR NEW.checked_in_at IS NOT NULL OR NEW.checked_in_by IS NOT NULL OR NEW.queue_ticket_id IS NOT NULL
       OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by IS NOT NULL OR NEW.cancel_reason IS NOT NULL
       OR NEW.no_show_at IS NOT NULL OR NEW.no_show_by IS NOT NULL THEN
      RAISE EXCEPTION 'APPOINTMENT_INVALID: an appointment starts as booked' USING ERRCODE = 'UC001';
    END IF;
  ELSE
    SELECT coalesce(array_agg(o.key), '{}') INTO changed
      FROM jsonb_each(to_jsonb(OLD)) o JOIN jsonb_each(to_jsonb(NEW)) n USING (key)
     WHERE o.value IS DISTINCT FROM n.value AND o.key NOT IN ('updated_at', 'updated_by', 'row_version');
    IF changed && ARRAY['id', 'organization_id', 'patient_id', 'channel', 'created_at', 'created_by'] THEN
      RAISE EXCEPTION 'APPOINTMENT_LOCKED: the patient of an appointment never changes' USING ERRCODE = 'UC001';
    END IF;
    -- Optimistic locking is a counter that only moves forward, one step per change (EX-014).
    IF NEW.row_version IS DISTINCT FROM OLD.row_version + 1 THEN
      RAISE EXCEPTION 'APPOINTMENT_INVALID: every change moves the row version by one' USING ERRCODE = 'UC001';
    END IF;
    IF OLD.status NOT IN ('booked', 'confirmed') THEN
      RAISE EXCEPTION 'APPOINTMENT_LOCKED: a % appointment is never changed', OLD.status USING ERRCODE = 'UC001';
    END IF;

    IF NEW.status = OLD.status THEN
      -- Reschedule (a recorded change, not a state) and/or a corrected reason for the visit.
      IF NOT (changed <@ ARRAY['starts_at', 'ends_at', 'session_id', 'seat', 'practitioner_user_id', 'site_id', 'reason', 'change_reason', 'reschedule_count']) THEN
        RAISE EXCEPTION 'APPOINTMENT_LOCKED: only the time, the practitioner and the reason may change' USING ERRCODE = 'UC001';
      END IF;
      moved := changed && ARRAY['starts_at', 'ends_at', 'session_id', 'seat', 'practitioner_user_id', 'site_id'];
      IF moved AND (NEW.change_reason IS NULL OR NEW.reschedule_count <> OLD.reschedule_count + 1) THEN
        RAISE EXCEPTION 'APPOINTMENT_INVALID: a reschedule records why, and counts' USING ERRCODE = 'UC001';
      END IF;
      IF NOT moved AND (changed && ARRAY['change_reason', 'reschedule_count']) THEN
        RAISE EXCEPTION 'APPOINTMENT_INVALID: reschedule fields change only with a reschedule' USING ERRCODE = 'UC001';
      END IF;
    ELSIF OLD.status = 'booked' AND NEW.status = 'confirmed' THEN
      IF NOT (changed <@ ARRAY['status', 'confirmed_at', 'confirmed_by']) OR NEW.confirmed_at IS NULL OR NEW.confirmed_by IS NULL THEN
        RAISE EXCEPTION 'APPOINTMENT_INVALID: confirming records who and when' USING ERRCODE = 'UC001';
      END IF;
    ELSIF NEW.status = 'checked_in' THEN
      IF NOT (changed <@ ARRAY['status', 'checked_in_at', 'checked_in_by', 'queue_ticket_id'])
         OR NEW.checked_in_at IS NULL OR NEW.checked_in_by IS NULL OR NEW.queue_ticket_id IS NULL THEN
        RAISE EXCEPTION 'APPOINTMENT_INVALID: check-in records who, when and the queue ticket — once' USING ERRCODE = 'UC001';
      END IF;
      SELECT patient_id, site_id INTO v_ticket FROM queue_ticket WHERE id = NEW.queue_ticket_id;
      IF v_ticket.patient_id IS DISTINCT FROM NEW.patient_id OR v_ticket.site_id IS DISTINCT FROM NEW.site_id THEN
        RAISE EXCEPTION 'APPOINTMENT_INVALID: the queue ticket is this patient''s, at this site' USING ERRCODE = 'UC001';
      END IF;
    ELSIF NEW.status = 'cancelled' THEN
      IF NOT (changed <@ ARRAY['status', 'cancelled_at', 'cancelled_by', 'cancel_reason'])
         OR NEW.cancelled_at IS NULL OR NEW.cancelled_by IS NULL OR NEW.cancel_reason IS NULL THEN
        RAISE EXCEPTION 'APPOINTMENT_INVALID: cancelling records who, when and why' USING ERRCODE = 'UC001';
      END IF;
    ELSIF NEW.status = 'no_show' THEN
      IF NOT (changed <@ ARRAY['status', 'no_show_at', 'no_show_by']) OR NEW.no_show_at IS NULL OR NEW.no_show_by IS NULL THEN
        RAISE EXCEPTION 'APPOINTMENT_INVALID: a no-show records who and when' USING ERRCODE = 'UC001';
      END IF;
      IF now() < OLD.starts_at THEN
        RAISE EXCEPTION 'NO_SHOW_TOO_EARLY: the appointment has not started yet' USING ERRCODE = 'UC001';
      END IF;
    ELSE
      RAISE EXCEPTION 'APPOINTMENT_STATE: a % appointment cannot become %', OLD.status, NEW.status USING ERRCODE = 'UC001';
    END IF;
  END IF;

  -- Where it sits: a seat of a slot of the practitioner's own active session, at the session's
  -- site, as long as one of its slots.
  IF TG_OP = 'INSERT' OR NEW.session_id IS DISTINCT FROM OLD.session_id OR NEW.seat IS DISTINCT FROM OLD.seat
     OR NEW.practitioner_user_id IS DISTINCT FROM OLD.practitioner_user_id OR NEW.site_id IS DISTINCT FROM OLD.site_id
     OR NEW.starts_at IS DISTINCT FROM OLD.starts_at OR NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN
    SELECT practitioner_user_id, site_id, capacity, active, slot_minutes INTO v_session FROM schedule_session WHERE id = NEW.session_id;
    IF v_session.practitioner_user_id IS DISTINCT FROM NEW.practitioner_user_id OR v_session.site_id IS DISTINCT FROM NEW.site_id
       OR NOT coalesce(v_session.active, false) OR NEW.seat > v_session.capacity
       OR NEW.ends_at - NEW.starts_at <> make_interval(mins => v_session.slot_minutes) THEN
      RAISE EXCEPTION 'SLOT_UNAVAILABLE: the slot is not in this practitioner''s schedule' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER appointment_guard BEFORE INSERT OR UPDATE ON appointment FOR EACH ROW EXECUTE FUNCTION app.appointment_guard();
SELECT app.enable_tenant_rls('appointment');

-- ----------------------------------------------------------------------------
-- History (FR-APT-004: "reason and history are retained") — written by the database itself.
-- ----------------------------------------------------------------------------
CREATE TABLE appointment_event (
  id                     uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id        uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  appointment_id         uuid NOT NULL,
  kind                   text NOT NULL CHECK (kind IN ('booked', 'rescheduled', 'reason_changed', 'confirmed', 'checked_in', 'cancelled', 'no_show')),
  from_starts_at         timestamptz,
  to_starts_at           timestamptz,
  from_practitioner_id   uuid,
  to_practitioner_id     uuid,
  reason                 text,
  actor_user_id          uuid,
  at                     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, appointment_id) REFERENCES appointment (organization_id, id)
);
CREATE INDEX appointment_event_idx ON appointment_event (organization_id, appointment_id, at);
CREATE TRIGGER appointment_event_append_only BEFORE UPDATE OR DELETE ON appointment_event FOR EACH ROW EXECUTE FUNCTION app.append_only();
-- The history is written only by the appointment's own trigger (nested trigger depth), never
-- directly: a forged event is refused.
CREATE OR REPLACE FUNCTION app.appointment_event_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'HISTORY_LOCKED: the history of an appointment is written by the database' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER appointment_event_origin BEFORE INSERT ON appointment_event FOR EACH ROW EXECUTE FUNCTION app.appointment_event_origin();
SELECT app.enable_tenant_rls('appointment_event');

CREATE OR REPLACE FUNCTION app.appointment_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO appointment_event (organization_id, appointment_id, kind, to_starts_at, to_practitioner_id, reason, actor_user_id)
    VALUES (NEW.organization_id, NEW.id, 'booked', NEW.starts_at, NEW.practitioner_user_id, NEW.reason, NEW.created_by);
    RETURN NULL;
  END IF;
  IF NEW.status <> OLD.status THEN
    v_kind := NEW.status;
    INSERT INTO appointment_event (organization_id, appointment_id, kind, from_starts_at, reason, actor_user_id)
    VALUES (NEW.organization_id, NEW.id, v_kind, OLD.starts_at,
            CASE WHEN NEW.status = 'cancelled' THEN NEW.cancel_reason END,
            coalesce(CASE NEW.status WHEN 'confirmed' THEN NEW.confirmed_by WHEN 'checked_in' THEN NEW.checked_in_by
                                     WHEN 'cancelled' THEN NEW.cancelled_by WHEN 'no_show' THEN NEW.no_show_by END, NEW.updated_by));
  ELSIF NEW.reschedule_count <> OLD.reschedule_count THEN
    INSERT INTO appointment_event (organization_id, appointment_id, kind, from_starts_at, to_starts_at, from_practitioner_id, to_practitioner_id, reason, actor_user_id)
    VALUES (NEW.organization_id, NEW.id, 'rescheduled', OLD.starts_at, NEW.starts_at, OLD.practitioner_user_id, NEW.practitioner_user_id, NEW.change_reason, NEW.updated_by);
  ELSIF NEW.reason IS DISTINCT FROM OLD.reason THEN
    INSERT INTO appointment_event (organization_id, appointment_id, kind, reason, actor_user_id)
    VALUES (NEW.organization_id, NEW.id, 'reason_changed', NEW.reason, NEW.updated_by);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER appointment_history AFTER INSERT OR UPDATE ON appointment FOR EACH ROW EXECUTE FUNCTION app.appointment_history();

-- Scheduling records are never removed: sessions end, blocks and appointments are cancelled.
REVOKE DELETE ON schedule_session, schedule_block, appointment, appointment_event FROM ucms_app;
