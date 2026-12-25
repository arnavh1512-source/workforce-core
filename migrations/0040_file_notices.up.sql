-- 0040: a notice when a department gets a new file (the owner's decision 15, ADR-0050).
--   * To every active member of that department and every active admin of the
--     company, except the person who put the file there.
--   * New means: added, copied in, accepted from the Courier, or moved in from
--     another department (also by an undo). A file taken out of the bin is not new.
--   * One waiting notice per person and department, however many files. Its number
--     is counted when it is read, so a file removed or moved on is not counted, and
--     at zero the notice is not shown.
--   * It names the department, never the file.
--   * Opening the department ends it (wf.ws_files_seen). Someone who left the
--     department no longer sees it.
-- Rollback: the matching down file.
ALTER TABLE wf.ws_notices ADD COLUMN department text, ADD COLUMN from_change bigint,
  ADD CONSTRAINT ws_notices_files CHECK ((kind = 'files_new') = (department IS NOT NULL AND from_change IS NOT NULL)),
  ADD FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug);
CREATE UNIQUE INDEX ws_notices_files_waiting ON wf.ws_notices (user_id, department) WHERE kind = 'files_new' AND dismissed_at IS NULL;
CREATE INDEX ws_file_changes_newest ON wf.ws_file_changes (company, id);

-- Did this change bring a file into the department it names?
CREATE FUNCTION wf._ws_file_arrived(c wf.ws_file_changes) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((c).after ? 'department' AND ((c).action IN ('added', 'duplicated', 'received') OR (c).after->>'department' IS DISTINCT FROM (c).before->>'department'), false)
$$;

CREATE FUNCTION wf.workspace_file_notice() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF wf._ws_file_arrived(NEW) THEN
    INSERT INTO wf.ws_notices (company, user_id, kind, body, department, from_change)
    SELECT NEW.company, u.id, 'files_new', 'New files in ' || d.name, d.slug, NEW.id
      FROM wf.ws_users u JOIN wf.ws_departments d ON d.company = u.company AND d.slug = NEW.after->>'department'
     WHERE u.company = NEW.company AND u.status = 'active' AND u.id <> NEW.who AND wf._ws_in_department(u, d.slug)
    ON CONFLICT (user_id, department) WHERE kind = 'files_new' AND dismissed_at IS NULL DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_file_notice AFTER INSERT ON wf.ws_file_changes FOR EACH ROW EXECUTE FUNCTION wf.workspace_file_notice();

-- How many files that arrived since then, by others, are still there.
CREATE FUNCTION wf._ws_new_files(n wf.ws_notices) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT count(DISTINCT f.id) FROM wf.ws_file_changes c JOIN wf.ws_files f ON f.id = c.file_id AND f.company = c.company
   WHERE c.company = (n).company AND c.id >= (n).from_change AND c.who <> (n).user_id
     AND f.department = (n).department AND f.state = 'active' AND c.after->>'department' = (n).department AND wf._ws_file_arrived(c)
$$;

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

-- I opened the department: its new files are not news to me any more.
CREATE FUNCTION wf.ws_files_seen(p_token_hash text, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp()
   WHERE user_id = me.id AND kind = 'files_new' AND department = d.slug AND dismissed_at IS NULL;
END $$;

REVOKE ALL ON FUNCTION wf._ws_file_arrived(wf.ws_file_changes), wf.workspace_file_notice(), wf._ws_new_files(wf.ws_notices), wf.ws_files_seen(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_files_seen(text, text) TO wf_member;
