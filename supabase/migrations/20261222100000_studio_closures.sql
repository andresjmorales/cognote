-- Studio closures: holidays and time off. Weekly slots create no lessons on
-- these dates (see lib/server/scheduling.ts), so they are never on the
-- schedule, the family portal, a calendar feed or an invoice.

CREATE TABLE studio_closures (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id  uuid NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  -- Shown to families, e.g. "Winter break".
  title       text NOT NULL DEFAULT '' CHECK (length(title) <= 120),
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

CREATE INDEX studio_closures_teacher_end_idx
  ON studio_closures (teacher_id, end_date);

ALTER TABLE studio_closures ENABLE ROW LEVEL SECURITY;

CREATE POLICY studio_closures_teacher ON studio_closures
  FOR ALL USING (teacher_id = auth.uid())
  WITH CHECK (teacher_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE studio_closures
TO authenticated, service_role;
