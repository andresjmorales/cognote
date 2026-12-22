-- Errors the app hit, one row per distinct error with a count. Written by the
-- server only; there is no policy, so no signed-in user can read it.

CREATE TABLE error_reports (
  fingerprint text PRIMARY KEY,
  source      text NOT NULL CHECK (source IN ('server', 'browser')),
  route       text NOT NULL,
  message     text NOT NULL,
  detail      text NOT NULL DEFAULT '',
  occurrences integer NOT NULL DEFAULT 1,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  alerted_at  timestamptz
);

CREATE INDEX error_reports_last_seen_idx ON error_reports (last_seen DESC);

ALTER TABLE error_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE error_reports FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE error_reports TO service_role;

-- Count an error. Returns true when it deserves an email: it is new, or it is
-- still happening a day after the last one. At most p_max_alerts in an hour,
-- so a bad deploy can't flood the inbox. Rows unseen for 30 days are dropped.
CREATE OR REPLACE FUNCTION record_error(
  p_fingerprint text,
  p_source text,
  p_route text,
  p_message text,
  p_detail text,
  p_max_alerts integer DEFAULT 5
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  recent integer;
  claimed text;
BEGIN
  DELETE FROM error_reports WHERE last_seen < now() - interval '30 days';

  INSERT INTO error_reports AS e (fingerprint, source, route, message, detail)
  VALUES (p_fingerprint, p_source, p_route, p_message, p_detail)
  ON CONFLICT (fingerprint) DO UPDATE
    SET occurrences = e.occurrences + 1,
        last_seen   = now(),
        detail      = EXCLUDED.detail;

  SELECT count(*) INTO recent
    FROM error_reports WHERE alerted_at > now() - interval '1 hour';
  IF recent >= p_max_alerts THEN
    RETURN false;
  END IF;

  UPDATE error_reports
     SET alerted_at = now()
   WHERE fingerprint = p_fingerprint
     AND (alerted_at IS NULL OR alerted_at < now() - interval '1 day')
  RETURNING fingerprint INTO claimed;
  RETURN claimed IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION record_error(text, text, text, text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_error(text, text, text, text, text, integer)
  TO service_role;
