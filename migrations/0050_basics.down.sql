-- Puts the earlier functions back (0039, 0040, 0047_outcome) and removes what 0050 added.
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
                     AND (x.kind <> 'result_restricted' OR me.is_admin)
                   ORDER BY x.id LIMIT 100) n
            LEFT JOIN wf.ws_invites i ON i.token_hash = n.link
           WHERE n.files IS NULL OR n.files > 0);
END $$;

-- Outcome's notice about a result, as 0047_outcome left it.
CREATE OR REPLACE FUNCTION wf._rs_notice(p_user uuid, p_department text, p_kind text, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p_user;
  IF u.id IS NULL OR u.status = 'disabled' OR NOT wf._ws_in_department(u, p_department) THEN RETURN; END IF;
  INSERT INTO wf.ws_notices (company, user_id, kind, body, department)
  SELECT u.company, u.id, p_kind, p_body, p_department
   WHERE NOT EXISTS (SELECT 1 FROM wf.ws_notices n WHERE n.user_id = u.id AND n.kind = p_kind AND n.department = p_department AND n.body = p_body AND n.dismissed_at IS NULL);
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

CREATE OR REPLACE FUNCTION wf._ws_parcel_send(me wf.ws_users, p_from text, p_to text, p_file wf.ws_files, p_title text, p_note text) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_parcels; v_note text; u record;
BEGIN
  PERFORM wf._ws_require_department(me, p_from);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = p_to) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF p_to = p_from THEN RAISE EXCEPTION 'send it to another department' USING ERRCODE = 'WF153'; END IF;
  v_note := COALESCE(wf._ws_parcel_text(p_note, 2000), '');
  INSERT INTO wf.ws_parcels (company, from_department, to_department, kind, title, note, source_file, blob_id, file_kind, size, sender)
  VALUES (me.company, p_from, p_to, CASE WHEN p_file.id IS NULL THEN 'request' ELSE 'file' END,
          CASE WHEN p_file.id IS NULL THEN wf._ws_parcel_title(p_title) ELSE p_file.name END, v_note,
          p_file.id, p_file.blob_id, p_file.kind, p_file.size, me.id)
  RETURNING * INTO p;
  PERFORM wf._ws_note_admin_view(me, p_from);
  PERFORM wf._ws_parcel_log(me, p, 'sent', NULL, NULL, NULL);
  FOR u IN SELECT x.id FROM wf.ws_memberships m JOIN wf.ws_users x ON x.id = m.user_id
            WHERE m.company = me.company AND m.department = p_to AND x.status <> 'disabled' AND x.id <> me.id LOOP
    PERFORM wf._ws_parcel_notice(u.id, 'parcel_new', 'A parcel from ' || wf._ws_department_name(me.company, p_from)
      || ' is waiting in the ' || wf._ws_department_name(me.company, p_to) || ' Courier.');
  END LOOP;
  RETURN p.id;
END $$;

CREATE OR REPLACE FUNCTION wf._wm_write(me wf.ws_users, p_request uuid, p_state text, p_spec jsonb, p_rights jsonb, p_departments text[], p_outside text[]) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests; v_departments text[] := wf._ws_slugs(me.company, p_departments); v_id uuid;
BEGIN
  PERFORM wf._wm_spec(p_spec);
  IF NOT wf._wm_rights_ok(me.company, p_rights) OR p_outside IS NULL OR NOT p_outside <@ ARRAY['email', 'bank', 'software'] THEN
    RAISE EXCEPTION 'the list of rights is not well formed' USING ERRCODE = 'WF153';
  END IF;
  IF p_request IS NULL THEN
    IF (SELECT count(*) FROM wf.ws_agent_requests x WHERE x.company = me.company AND x.state IN ('proposed', 'draft')) >= 20
       OR (SELECT count(*) FROM wf.ws_agent_requests x WHERE x.company = me.company AND x.created_at > clock_timestamp() - interval '24 hours') >= 50 THEN
      RAISE EXCEPTION 'too many open requests' USING ERRCODE = 'WF219';
    END IF;
    INSERT INTO wf.ws_agent_requests (company, made_by, state, spec, rights, departments, outside)
    VALUES (me.company, me.id, p_state, p_spec, p_rights, v_departments, p_outside) RETURNING id INTO v_id;
    RETURN v_id;
  END IF;
  r := wf._wm_request(me, p_request);
  IF r.state NOT IN ('proposed', 'draft') THEN RAISE EXCEPTION 'a confirmed request cannot be changed' USING ERRCODE = 'WF220'; END IF;
  UPDATE wf.ws_agent_requests SET state = p_state, spec = p_spec, rights = p_rights, departments = v_departments, outside = p_outside WHERE id = r.id;
  RETURN r.id;
END $$;

DROP FUNCTION wf._ws_notice_live(wf.ws_notices);
DROP FUNCTION wf.wa_checkin(), wf.ws_sorter_running(text);
DROP TABLE wf.ws_sorter_seen;
