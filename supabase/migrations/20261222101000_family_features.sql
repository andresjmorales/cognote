-- Three opt-in family features: lesson reminder emails, asking to move a
-- lesson from the portal, and a practice log. All are off until the teacher
-- turns them on.

ALTER TABLE studio_policies
  ADD COLUMN IF NOT EXISTS lesson_reminders_enabled   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reschedule_requests_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS practice_log_enabled       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS streak_count_practice_log  boolean NOT NULL DEFAULT true;

-- ── Lesson reminders ─────────────────────────────────────────────────────

-- The start time the family was reminded of. A lesson moved afterwards no
-- longer matches, so its new time gets its own reminder.
ALTER TABLE lessons
  ADD COLUMN IF NOT EXISTS reminder_sent_for timestamptz;

-- Claim lessons before emailing, so two overlapping runs can't both send.
-- Returns only the ids this call claimed.
CREATE OR REPLACE FUNCTION claim_lesson_reminders(p_lesson_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
SET search_path = public, pg_temp
AS $$
  UPDATE lessons
     SET reminder_sent_for = starts_at
   WHERE id = ANY (p_lesson_ids)
     AND reminder_sent_for IS DISTINCT FROM starts_at
  RETURNING id;
$$;

REVOKE ALL ON FUNCTION claim_lesson_reminders(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_lesson_reminders(uuid[]) TO service_role;

-- ── Requests to move a lesson ────────────────────────────────────────────

CREATE TABLE reschedule_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id  uuid NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  lesson_id   uuid NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  guardian_id uuid NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  message     text NOT NULL CHECK (length(message) BETWEEN 1 AND 1000),
  status      text NOT NULL DEFAULT 'open'
              CHECK (status IN ('open', 'moved', 'declined')),
  reply       text NOT NULL DEFAULT '' CHECK (length(reply) <= 1000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE UNIQUE INDEX reschedule_requests_one_open
  ON reschedule_requests (lesson_id) WHERE status = 'open';
CREATE INDEX reschedule_requests_teacher_idx
  ON reschedule_requests (teacher_id, status, created_at DESC);
CREATE INDEX reschedule_requests_lesson_idx
  ON reschedule_requests (lesson_id);
CREATE INDEX reschedule_requests_guardian_idx
  ON reschedule_requests (guardian_id);

ALTER TABLE reschedule_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY reschedule_requests_teacher ON reschedule_requests
  FOR ALL USING (teacher_id = auth.uid())
  WITH CHECK (
    teacher_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM lessons l
       WHERE l.id = lesson_id AND l.teacher_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1 FROM guardians g
       WHERE g.id = guardian_id AND g.teacher_id = auth.uid()
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE reschedule_requests
TO authenticated, service_role;

-- ── Practice log ─────────────────────────────────────────────────────────

CREATE TABLE practice_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id   uuid NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  student_id   uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  practiced_on date NOT NULL,
  minutes      integer NOT NULL CHECK (minutes BETWEEN 1 AND 600),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX practice_logs_student_idx
  ON practice_logs (student_id, practiced_on DESC);
CREATE INDEX practice_logs_teacher_idx
  ON practice_logs (teacher_id);

ALTER TABLE practice_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY practice_logs_teacher ON practice_logs
  FOR ALL USING (teacher_id = auth.uid())
  WITH CHECK (
    teacher_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM students s
       WHERE s.id = student_id AND s.teacher_id = auth.uid()
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE practice_logs
TO authenticated, service_role;

-- ── Bell item for move requests ──────────────────────────────────────────

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'portal_cancel', 'invoice_paid', 'event_rsvp', 'welcome',
    'invoice_drafts_ready', 'family_intake', 'reschedule_request'
  ));
