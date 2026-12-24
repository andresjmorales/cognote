-- Dated rates. Rates used to be read live when an invoice was made, so any
-- change silently repriced every lesson not invoiced yet. Each change is now
-- recorded with the date it starts from, and a lesson bills at the rate in
-- effect on its own date (lib/rate-history.ts).
--
-- Apply BEFORE deploying the app: billing reads lessons.kept_slot_rate_cents.
--
-- Triggers do the recording, so no writer can change a rate without it. A
-- writer picks the start date by setting rates_effective_from in the same
-- UPDATE; the trigger uses it and puts it back to NULL. Unset means today.

CREATE TABLE rate_changes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id     uuid NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  -- Both NULL for a studio-wide setting.
  student_id     uuid REFERENCES students(id) ON DELETE CASCADE,
  slot_id        uuid REFERENCES lesson_slots(id) ON DELETE CASCADE,
  field          text NOT NULL CHECK (field IN (
    'studio_rate', 'length_rates', 'studio_travel_fee', 'rate_basis',
    'student_rate', 'student_travel_fee', 'slot_rate'
  )),
  -- The column's value as JSON; JSON null means "not set".
  old_value      jsonb NOT NULL,
  new_value      jsonb NOT NULL,
  -- First lesson date the new value applies to.
  effective_from date NOT NULL,
  -- clock_timestamp: two changes in one transaction still have an order.
  changed_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    CASE
      WHEN field = 'slot_rate' THEN slot_id IS NOT NULL AND student_id IS NOT NULL
      WHEN field LIKE 'student\_%' THEN student_id IS NOT NULL AND slot_id IS NULL
      ELSE student_id IS NULL AND slot_id IS NULL
    END
  )
);

CREATE INDEX rate_changes_teacher_idx ON rate_changes (teacher_id, changed_at);
CREATE INDEX rate_changes_student_idx ON rate_changes (student_id);
CREATE INDEX rate_changes_slot_idx ON rate_changes (slot_id);

COMMENT ON TABLE rate_changes IS
  'Append-only log of rate changes. On a date, the newest change that started by then wins.';

ALTER TABLE rate_changes ENABLE ROW LEVEL SECURITY;

CREATE POLICY rate_changes_read ON rate_changes
  FOR SELECT USING (teacher_id = auth.uid());
-- INSERT is for the triggers below and for restoring a studio export.
CREATE POLICY rate_changes_add ON rate_changes
  FOR INSERT WITH CHECK (
    teacher_id = auth.uid()
    AND (student_id IS NULL
         OR student_id IN (SELECT id FROM students WHERE teacher_id = auth.uid()))
    AND (slot_id IS NULL
         OR slot_id IN (SELECT id FROM lesson_slots WHERE teacher_id = auth.uid()))
  );

REVOKE ALL ON TABLE rate_changes FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE rate_changes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE rate_changes TO service_role;

ALTER TABLE studio_policies ADD COLUMN rates_effective_from date;
ALTER TABLE students        ADD COLUMN rates_effective_from date;
COMMENT ON COLUMN studio_policies.rates_effective_from IS
  'Write-only: start date for the rate change in the same UPDATE. Always reads NULL.';
COMMENT ON COLUMN students.rates_effective_from IS
  'Write-only: start date for the rate change in the same UPDATE. Always reads NULL.';

ALTER TABLE lessons ADD COLUMN kept_slot_rate_cents int
  CHECK (kept_slot_rate_cents IS NULL OR kept_slot_rate_cents >= 0);
COMMENT ON COLUMN lessons.kept_slot_rate_cents IS
  'The weekly slot''s rate for this lesson, kept when the slot is deleted.';

-- ── Recording ──────────────────────────────────────────────────────────────

-- Today where the studio is. An unusable timezone must not block saving.
CREATE OR REPLACE FUNCTION studio_today(p_teacher uuid)
RETURNS date
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  tz text;
BEGIN
  SELECT timezone INTO tz FROM studio_policies WHERE teacher_id = p_teacher;
  RETURN (now() AT TIME ZONE COALESCE(tz, 'UTC'))::date;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN (now() AT TIME ZONE 'UTC')::date;
END;
$$;

CREATE OR REPLACE FUNCTION record_rate_change(
  p_teacher uuid,
  p_student uuid,
  p_slot uuid,
  p_field text,
  p_old jsonb,
  p_new jsonb,
  p_from date
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  today date;
BEGIN
  IF p_old IS NOT DISTINCT FROM p_new THEN
    RETURN;
  END IF;

  -- First-time setup, before any lesson exists: nothing for the old value to
  -- apply to, so the new one simply holds for every date.
  IF NOT EXISTS (
       SELECT 1 FROM lessons l
        WHERE l.teacher_id = p_teacher
          AND (p_student IS NULL OR l.student_id = p_student)
     )
     AND NOT EXISTS (
       SELECT 1 FROM rate_changes r
        WHERE r.teacher_id = p_teacher
          AND r.field = p_field
          AND r.student_id IS NOT DISTINCT FROM p_student
          AND r.slot_id IS NOT DISTINCT FROM p_slot
     )
  THEN
    RETURN;
  END IF;

  today := studio_today(p_teacher);
  IF p_from > today THEN
    RAISE EXCEPTION 'A rate cannot start in the future';
  END IF;

  INSERT INTO rate_changes
    (teacher_id, student_id, slot_id, field, old_value, new_value, effective_from)
  VALUES
    (p_teacher, p_student, p_slot, p_field, p_old, p_new, COALESCE(p_from, today));
END;
$$;

CREATE OR REPLACE FUNCTION record_studio_rate_changes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM record_rate_change(NEW.teacher_id, NULL, NULL, 'studio_rate',
    COALESCE(to_jsonb(OLD.default_rate_cents), 'null'),
    COALESCE(to_jsonb(NEW.default_rate_cents), 'null'), NEW.rates_effective_from);
  PERFORM record_rate_change(NEW.teacher_id, NULL, NULL, 'length_rates',
    OLD.duration_rate_cents, NEW.duration_rate_cents, NEW.rates_effective_from);
  PERFORM record_rate_change(NEW.teacher_id, NULL, NULL, 'studio_travel_fee',
    COALESCE(to_jsonb(OLD.travel_fee_cents), 'null'),
    COALESCE(to_jsonb(NEW.travel_fee_cents), 'null'), NEW.rates_effective_from);
  PERFORM record_rate_change(NEW.teacher_id, NULL, NULL, 'rate_basis',
    to_jsonb(OLD.rate_basis), to_jsonb(NEW.rate_basis), NEW.rates_effective_from);
  NEW.rates_effective_from := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER studio_policies_rate_history
  BEFORE UPDATE ON studio_policies
  FOR EACH ROW EXECUTE FUNCTION record_studio_rate_changes();

CREATE OR REPLACE FUNCTION record_student_rate_changes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM record_rate_change(NEW.teacher_id, NEW.id, NULL, 'student_rate',
    COALESCE(to_jsonb(OLD.default_rate_cents), 'null'),
    COALESCE(to_jsonb(NEW.default_rate_cents), 'null'), NEW.rates_effective_from);
  PERFORM record_rate_change(NEW.teacher_id, NEW.id, NULL, 'student_travel_fee',
    COALESCE(to_jsonb(OLD.travel_fee_cents), 'null'),
    COALESCE(to_jsonb(NEW.travel_fee_cents), 'null'), NEW.rates_effective_from);
  NEW.rates_effective_from := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER students_rate_history
  BEFORE UPDATE ON students
  FOR EACH ROW EXECUTE FUNCTION record_student_rate_changes();

-- Weekly slot edits always apply from today on, like the rest of the slot.
CREATE OR REPLACE FUNCTION record_slot_rate_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM record_rate_change(NEW.teacher_id, NEW.student_id, NEW.id, 'slot_rate',
    COALESCE(to_jsonb(OLD.rate_cents), 'null'),
    COALESCE(to_jsonb(NEW.rate_cents), 'null'), NULL);
  RETURN NEW;
END;
$$;

CREATE TRIGGER lesson_slots_rate_history
  BEFORE UPDATE ON lesson_slots
  FOR EACH ROW EXECUTE FUNCTION record_slot_rate_change();

-- An INSERT must not leave the write-only column set either: a later UPDATE
-- would take it for its own. AFTER, not BEFORE: an upsert runs BEFORE INSERT
-- triggers even when it ends up updating, which would lose the date.
CREATE OR REPLACE FUNCTION clear_studio_rate_start()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE studio_policies SET rates_effective_from = NULL
   WHERE teacher_id = NEW.teacher_id;
  RETURN NULL;
END;
$$;

CREATE TRIGGER studio_policies_clear_rate_start
  AFTER INSERT ON studio_policies
  FOR EACH ROW WHEN (NEW.rates_effective_from IS NOT NULL)
  EXECUTE FUNCTION clear_studio_rate_start();

CREATE OR REPLACE FUNCTION clear_student_rate_start()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE students SET rates_effective_from = NULL WHERE id = NEW.id;
  RETURN NULL;
END;
$$;

CREATE TRIGGER students_clear_rate_start
  AFTER INSERT ON students
  FOR EACH ROW WHEN (NEW.rates_effective_from IS NOT NULL)
  EXECUTE FUNCTION clear_student_rate_start();

-- ── A deleted slot's rate stays with its past lessons ──────────────────────

-- Same rule as valueOn() in lib/rate-history.ts.
CREATE OR REPLACE FUNCTION slot_rate_on(p_slot uuid, p_live int, p_date date)
RETURNS int
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM rate_changes WHERE slot_id = p_slot) THEN p_live
    ELSE (
      SELECT (COALESCE(
        (SELECT new_value FROM rate_changes
          WHERE slot_id = p_slot AND effective_from <= p_date
          ORDER BY changed_at DESC LIMIT 1),
        (SELECT old_value FROM rate_changes
          WHERE slot_id = p_slot
          ORDER BY changed_at LIMIT 1)
      ) #>> '{}')::int
    )
  END;
$$;

CREATE OR REPLACE FUNCTION keep_deleted_slot_rate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- When the student or the whole account is being deleted, the lessons are
  -- going too; touching them mid-cascade would fail their foreign keys.
  IF EXISTS (SELECT 1 FROM students WHERE id = OLD.student_id)
     AND EXISTS (SELECT 1 FROM teachers WHERE id = OLD.teacher_id) THEN
    UPDATE lessons
       SET kept_slot_rate_cents = slot_rate_on(OLD.id, OLD.rate_cents, lesson_date)
     WHERE slot_id = OLD.id;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER lesson_slots_keep_rate
  BEFORE DELETE ON lesson_slots
  FOR EACH ROW EXECUTE FUNCTION keep_deleted_slot_rate();

-- A lesson detached from a slot that still exists. (When the slot is being
-- deleted it is already gone here, and the trigger above did the work.)
CREATE OR REPLACE FUNCTION keep_detached_slot_rate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  live int;
BEGIN
  SELECT rate_cents INTO live FROM lesson_slots WHERE id = OLD.slot_id;
  IF FOUND THEN
    NEW.kept_slot_rate_cents := slot_rate_on(OLD.slot_id, live, NEW.lesson_date);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER lessons_keep_slot_rate
  BEFORE UPDATE OF slot_id ON lessons
  FOR EACH ROW
  WHEN (OLD.slot_id IS NOT NULL AND NEW.slot_id IS NULL)
  EXECUTE FUNCTION keep_detached_slot_rate();

-- Trigger helpers, not an API. Signed-in teachers need them because the
-- triggers run as whoever saves the row.
REVOKE ALL ON FUNCTION
  studio_today(uuid),
  record_rate_change(uuid, uuid, uuid, text, jsonb, jsonb, date),
  slot_rate_on(uuid, int, date)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  studio_today(uuid),
  record_rate_change(uuid, uuid, uuid, text, jsonb, jsonb, date),
  slot_rate_on(uuid, int, date)
TO authenticated, service_role;
