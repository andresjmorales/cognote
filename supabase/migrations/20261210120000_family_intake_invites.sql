-- Family intake links: the teacher creates a personal, single-use link and
-- texts/emails it to a new family. The parent fills in their own contact
-- details and students, which creates the family (guardians row) and its
-- students, then lands them on their portal.
--
-- Like portal tokens, intake tokens are resolved through the service-role
-- client in application code; there is no anon policy.

CREATE TABLE family_intake_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id   uuid NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  token        text NOT NULL UNIQUE,
  -- Teacher-facing reminder of who the link is for ("Smith family").
  label        text NOT NULL DEFAULT '' CHECK (length(label) <= 200),
  expires_at   timestamptz NOT NULL,
  -- Set when the family submits; a completed link cannot be reused.
  completed_at timestamptz,
  guardian_id  uuid REFERENCES guardians(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX family_intake_invites_open_idx
  ON family_intake_invites (teacher_id, created_at DESC)
  WHERE completed_at IS NULL;

ALTER TABLE family_intake_invites ENABLE ROW LEVEL SECURITY;

CREATE POLICY family_intake_invites_teacher ON family_intake_invites
  FOR ALL USING (teacher_id = auth.uid())
  WITH CHECK (teacher_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE family_intake_invites
TO authenticated, service_role;

-- Bell item when a family completes the form.
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'portal_cancel', 'invoice_paid', 'event_rsvp', 'welcome',
    'invoice_drafts_ready', 'family_intake'
  ));
