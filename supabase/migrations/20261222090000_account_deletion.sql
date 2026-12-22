-- Deleting an account must remove everything the studio owns, including sent
-- and paid invoices, which the billing-integrity triggers otherwise protect.
-- The protection is lifted only inside delete_studio(), only for the studio
-- being deleted, and only until its transaction ends.

CREATE OR REPLACE FUNCTION enforce_invoice_delete_rules()
RETURNS trigger AS $$
BEGIN
  IF current_setting('cognote.deleting_studio', true) = OLD.teacher_id::text THEN
    RETURN OLD;
  END IF;
  IF OLD.status IN ('sent', 'paid') THEN
    RAISE EXCEPTION 'Invoice % is %; only draft or void invoices can be deleted', OLD.id, OLD.status;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION delete_studio(p_teacher_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('cognote.deleting_studio', p_teacher_id::text, true);

  -- These two reference rows the teacher cascade would delete first, so they
  -- go in order: credits used, then invoices (with their items, payments and
  -- credit packages), then everything else through the teacher row.
  DELETE FROM credit_redemptions WHERE teacher_id = p_teacher_id;
  DELETE FROM invoices WHERE teacher_id = p_teacher_id;
  DELETE FROM teachers WHERE id = p_teacher_id;

  PERFORM set_config('cognote.deleting_studio', '', true);
END;
$$;

REVOKE ALL ON FUNCTION delete_studio(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION delete_studio(uuid) TO service_role;
