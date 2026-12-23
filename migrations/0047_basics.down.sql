-- Puts the earlier functions back (0039, 0040) and removes what 0047 added.
CREATE OR REPLACE FUNCTION wf.ws_my_notices(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'at', n.created_at, 'kind', n.kind, 'department', n.department,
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
                   ORDER BY x.id LIMIT 100) n
            LEFT JOIN wf.ws_invites i ON i.token_hash = n.link
           WHERE n.files IS NULL OR n.files > 0);
END $$;

CREATE OR REPLACE FUNCTION wf._ws_new_files(n wf.ws_notices) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT count(DISTINCT f.id) FROM wf.ws_file_changes c JOIN wf.ws_files f ON f.id = c.file_id AND f.company = c.company
   WHERE c.company = (n).company AND c.id >= (n).from_change AND c.who <> (n).user_id
     AND f.department = (n).department AND f.state = 'active' AND c.after->>'department' = (n).department AND wf._ws_file_arrived(c)
$$;

CREATE OR REPLACE FUNCTION wf._ws_parcel_notice(p_user uuid, p_kind text, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_notices n WHERE n.user_id = p_user AND n.kind = p_kind AND n.body = p_body AND n.dismissed_at IS NULL) THEN
    PERFORM wf._ws_notify(p_user, p_kind, p_body);
  END IF;
END $$;

DROP FUNCTION wf._ws_notice_live(wf.ws_notices);
DROP FUNCTION wf.wa_checkin(), wf.ws_sorter_running(text);
DROP TABLE wf.ws_sorter_seen;
