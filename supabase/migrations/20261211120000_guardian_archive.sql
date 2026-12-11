-- Archived families: hidden from the teacher's families list and from the
-- family picker when adding a student, but kept with their invoices, RSVPs
-- and portal link. A family with invoices can't be deleted (invoices
-- reference guardians ON DELETE RESTRICT), so archiving is how a teacher
-- puts away a family that has left.

ALTER TABLE guardians
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

COMMENT ON COLUMN guardians.archived_at IS
  'When set, the family is archived: hidden from the families list and new-student family picker. Portal, invoices and history are unchanged.';
