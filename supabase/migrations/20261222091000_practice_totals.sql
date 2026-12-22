-- Practice totals were read, added to and written back by the app, so two
-- answers saved at the same moment could count as one. Add in the database.

CREATE OR REPLACE FUNCTION add_practice_answer(p_session_id uuid, p_correct boolean)
RETURNS void
LANGUAGE sql
SET search_path = public, pg_temp
AS $$
  UPDATE practice_sessions
     SET total_correct   = total_correct   + CASE WHEN p_correct THEN 1 ELSE 0 END,
         total_incorrect = total_incorrect + CASE WHEN p_correct THEN 0 ELSE 1 END,
         total_questions = total_questions + 1
   WHERE id = p_session_id;
$$;

REVOKE ALL ON FUNCTION add_practice_answer(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION add_practice_answer(uuid, boolean) TO service_role;
