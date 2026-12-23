-- 0047: the clean-up after the basics check (ADR-0056).
--   * Notices end by themselves; Changes keeps everything.
--   * The File Sorter checks in, so a site can say when none is running.
-- New error codes: WF260 to WF264.
-- Rollback: the matching down file.

-- Is a notice that was not dismissed still news? A warning about the account stays
-- until it is dismissed. A stop notice ends when that stop ends. The rest end after
-- 14 days, or sooner when what they ask for is done. Nothing is written or removed
-- here, and Changes keeps everything.
CREATE FUNCTION wf._ws_notice_live(n wf.ws_notices) RETURNS boolean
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

CREATE OR REPLACE FUNCTION wf._ws_new_files(n wf.ws_notices) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT count(DISTINCT f.id) FROM wf.ws_file_changes c JOIN wf.ws_files f ON f.id = c.file_id AND f.company = c.company
   WHERE c.company = (n).company AND c.id >= (n).from_change AND c.who <> (n).user_id AND c.at > clock_timestamp() - interval '14 days'
     AND f.department = (n).department AND f.state = 'active' AND c.after->>'department' = (n).department AND wf._ws_file_arrived(c)
$$;

CREATE OR REPLACE FUNCTION wf.ws_my_notices(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'at', n.created_at, 'kind', n.kind, 'security', n.security, 'department', n.department,
            'text', CASE WHEN n.kind = 'files_new' THEN
              CASE n.files WHEN 1 THEN '1 new file' ELSE n.files || ' new files' END || ' in ' || (SELECT d.name FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = n.department) || '.'
            ELSE n.body || CASE
              WHEN n.link IS NULL THEN ''
              WHEN i.used_at IS NOT NULL THEN ' The link was used on ' || wf._ws_time(i.used_at) || ' to set a new password.'
              WHEN i.revoked_at IS NOT NULL THEN ' The link was cancelled before anyone used it.'
              WHEN i.expires_at <= clock_timestamp() THEN ' The link expired without being used.'
              ELSE ' The link has not been used. It works until ' || wf._ws_time(i.expires_at) || '.' END END) ORDER BY n.id), '[]')
            FROM (SELECT x.*, CASE WHEN x.kind = 'files_new' THEN wf._ws_new_files(x) END AS files FROM wf.ws_notices x
                   WHERE x.user_id = me.id AND x.dismissed_at IS NULL AND (x.department IS NULL OR wf._ws_in_department(me, x.department))
                     AND wf._ws_notice_live(x)
                   ORDER BY x.security DESC, x.id DESC LIMIT 100) n
            LEFT JOIN wf.ws_invites i ON i.token_hash = n.link
           WHERE n.files IS NULL OR n.files > 0);
END $$;

CREATE OR REPLACE FUNCTION wf._ws_parcel_notice(p_user uuid, p_kind text, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_notices n WHERE n.user_id = p_user AND n.kind = p_kind AND n.body = p_body AND n.dismissed_at IS NULL
                   AND n.created_at > clock_timestamp() - interval '14 days') THEN
    PERFORM wf._ws_notify(p_user, p_kind, p_body);
  END IF;
END $$;

-- ---- is a File Sorter running? ----
-- One row: when a File Sorter program last looked for work, stopped or not.
CREATE TABLE wf.ws_sorter_seen (one boolean PRIMARY KEY DEFAULT true CHECK (one), at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE FUNCTION wf.wa_checkin() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.ws_sorter_seen DEFAULT VALUES ON CONFLICT (one) DO UPDATE SET at = clock_timestamp()
$$;

-- Has one checked in within 10 minutes? If none has and files of my company are waiting
-- for it (and nobody stopped the agents), the owner gets the alert that says so.
CREATE FUNCTION wf.ws_sorter_running(p_token_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  IF EXISTS (SELECT 1 FROM wf.ws_sorter_seen s WHERE s.at > clock_timestamp() - interval '10 minutes') THEN RETURN true; END IF;
  IF NOT wf._stopped(me.company) THEN
    PERFORM wf._wh_alert('agent_stopped', me.company, j.id::text) FROM wf.ws_agent_jobs j WHERE j.company = me.company AND j.state = 'queued' ORDER BY j.created_at, j.id LIMIT 50;
  END IF;
  RETURN false;
END $$;

REVOKE ALL ON FUNCTION wf._ws_notice_live(wf.ws_notices), wf.wa_checkin(), wf.ws_sorter_running(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.wa_checkin() TO wf_agent;
GRANT EXECUTE ON FUNCTION wf.ws_sorter_running(text) TO wf_member;
