-- Back to 0050: the lines, entries and warnings go; usage records stay.
DROP TRIGGER ws_usage_money ON wf.usage_records;
DELETE FROM wf.ws_notices WHERE kind IN ('ai_limit', 'ai_credit');
CREATE OR REPLACE FUNCTION wf._spend_cap(p_project text) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS
$$ SELECT COALESCE((SELECT c.monthly_cap_usd FROM wf.project_spend_caps c WHERE c.project_id = p_project), wf.default_spend_cap_usd()) $$;
CREATE OR REPLACE FUNCTION wf._wr_missing(p_company text, p_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_runner_setups;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = p_company) THEN RETURN 'no_key'; END IF;
  IF p_kind = 'key_test' THEN RETURN NULL; END IF;
  s := wf._wr_setup(p_company, p_kind);
  IF p_kind <> 'front_desk' AND COALESCE(cardinality(s.file_ids), 0) = 0 THEN RETURN 'no_files'; END IF;
  IF p_kind = 'finance' AND COALESCE(s.sector, '') = '' THEN RETURN 'no_info'; END IF;
  IF p_kind IN ('sales', 'front_desk') AND COALESCE(s.info, '') = '' THEN RETURN 'no_info'; END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION wf._ws_notice_live(n wf.ws_notices) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE
    WHEN (n).security THEN true
    WHEN (n).kind = 'agents_stopped' THEN EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL
      AND (s.project_id IS NULL OR s.project_id = (n).company) AND s.stopped_at <= (n).created_at)
    WHEN (n).kind = 'files_new' THEN true -- its count is of the last 14 days only
    WHEN (n).created_at <= clock_timestamp() - interval '14 days' THEN false
    WHEN (n).kind = 'parcel_new' THEN EXISTS (SELECT 1 FROM wf.ws_parcels p WHERE p.company = (n).company AND p.status = 'new'
      AND (n).body = 'A parcel from ' || wf._ws_department_name(p.company, p.from_department) || ' is waiting in the ' || wf._ws_department_name(p.company, p.to_department) || ' Courier.')
    WHEN (n).body = 'A colleague proposed a new agent. Open Our agents to read it.' THEN
      EXISTS (SELECT 1 FROM wf.ws_agent_requests r WHERE r.company = (n).company AND r.state = 'proposed')
    ELSE true END
$$;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_am_|wr_call|wr_cap_wait$|usage_money$|ws_money|ws_owner_ai_money$)' LOOP
    EXECUTE format('DROP FUNCTION %s CASCADE', f.sig);
  END LOOP;
END $$;
DROP TABLE wf.ws_ai_hold, wf.ws_ai_warned, wf.ws_ai_settings, wf.ws_ai_open, wf.ws_ai_spend;
