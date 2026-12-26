-- 0078: a company takes its data with it, and is erased (ADR-0099).
--   * Taking the data: one admin, after "Confirm it is you". It is written in Changes and every other admin is told.
--     Files and results are then read one by one, only by that admin and only for two hours.
--   * Erasing: an admin asks (or the owner, for a company that asked in writing). Fourteen days pass, in which any
--     admin can take it back. Then the owner erases from the server's command line, as the database's owner
--     (src/leaving/erase.ts). No role of the site, the console or the agents can erase anything here.
--   * What stays: a line that says it happened (ws_erasures), without content, and the id in wf.removals, so that a
--     restore of an older backup erases it again. An id that was erased is not given out again.
--   * Rollback: the matching down file. What was erased stays erased.

CREATE TABLE wf.ws_leaving (
  company     text PRIMARY KEY REFERENCES wf.ws_companies (project_id),
  asked_by    uuid,                      -- null: the app's owner, for a company that asked in writing
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  asked_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  erase_from  timestamptz NOT NULL,
  CHECK (erase_from >= asked_at),
  FOREIGN KEY (asked_by, company) REFERENCES wf.ws_users (id, company)
);

CREATE TABLE wf.ws_erasures (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL,
  name       text NOT NULL,
  asked_at   timestamptz NOT NULL,
  asked_by   text NOT NULL CHECK (asked_by IN ('admin', 'owner', 'restore')),
  erased_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  erased_by  text NOT NULL,
  counts     jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object') -- how many rows of each table: numbers only
);
CREATE TRIGGER ws_erasures_append_only BEFORE UPDATE OR DELETE ON wf.ws_erasures FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
REVOKE ALL ON wf.ws_leaving, wf.ws_erasures FROM PUBLIC;
REVOKE ALL ON SEQUENCE wf.ws_erasures_id_seq FROM PUBLIC;

ALTER TABLE wf.removals DROP CONSTRAINT removals_kind_check,
  ADD CONSTRAINT removals_kind_check CHECK (kind IN ('lead', 'dnc', 'diag_client', 'diag_retention', 'company'));

-- A restore erases by id, so an erased id must never mean another company.
CREATE FUNCTION wf._lv_new_company() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM wf.removals r WHERE r.kind = 'company' AND r.project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'this id belonged to a company that was erased' USING ERRCODE = 'WF154';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER leaving_id_not_again BEFORE INSERT ON wf.ws_companies FOR EACH ROW EXECUTE FUNCTION wf._lv_new_company();

CREATE FUNCTION wf._lv_name(p_company text, p_user uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT u.display_name FROM wf.ws_users u WHERE u.id = p_user AND u.company = p_company
$$;

-- Every active admin is told, first of all what is on the page (security). `p_not`: the one who did it.
CREATE FUNCTION wf._lv_tell(p_company text, p_kind text, p_body text, p_not uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT wf._ws_notify(u.id, p_kind, p_body, true) FROM wf.ws_users u
   WHERE u.company = p_company AND u.is_admin AND u.status = 'active' AND u.id IS DISTINCT FROM p_not
$$;

CREATE FUNCTION wf._lv_day(p_at timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT to_char(p_at AT TIME ZONE 'Asia/Kolkata', 'FMDD FMMonth YYYY') $$;

-- Everything stored for the company, each thing once: files, the bin, what waits in an Inbox, and what the Courier alone still holds.
CREATE FUNCTION wf._lv_files(p_company text)
RETURNS TABLE (blob uuid, name text, kind text, size integer, department text, place text, added_by uuid, added_at timestamptz)
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT f.blob_id, f.name, f.kind, f.size, f.department, CASE f.state WHEN 'active' THEN 'files' ELSE 'bin' END, f.added_by, f.added_at FROM wf.ws_files f WHERE f.company = p_company
  UNION ALL
  SELECT i.blob_id, i.name, i.kind, i.size, i.department, 'inbox', i.owner, i.added_at FROM wf.ws_inbox_items i
   WHERE i.company = p_company AND i.blob_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM wf.ws_files f WHERE f.company = p_company AND f.blob_id = i.blob_id)
  UNION ALL
  SELECT DISTINCT ON (p.blob_id) p.blob_id, p.title, p.file_kind, p.size, p.to_department, 'courier', p.sender, p.sent_at FROM wf.ws_parcels p
   WHERE p.company = p_company AND p.blob_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM wf.ws_files f WHERE f.company = p_company AND f.blob_id = p.blob_id)
     AND NOT EXISTS (SELECT 1 FROM wf.ws_inbox_items i WHERE i.company = p_company AND i.blob_id = p.blob_id)
$$;

CREATE FUNCTION wf.ws_leave_state(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN jsonb_build_object(
    'files', (SELECT count(*) FROM wf._lv_files(me.company)), 'bytes', (SELECT COALESCE(sum(f.size), 0) FROM wf._lv_files(me.company) f),
    'results', (SELECT count(*) FROM wf.ws_results r WHERE r.company = me.company AND r.removed_at IS NULL),
    'taken', (SELECT jsonb_build_object('at', c.at, 'by', wf._lv_name(me.company, c.who)) FROM wf.ws_changes c WHERE c.company = me.company AND c.action = 'data_taken' ORDER BY c.id DESC LIMIT 1),
    'leaving', (SELECT jsonb_build_object('at', l.asked_at, 'by', wf._lv_name(me.company, l.asked_by), 'from', l.erase_from) FROM wf.ws_leaving l WHERE l.company = me.company));
END $$;

-- ---- taking the data ----
-- The lists, as people read them: names in place of ids. Not in it: passwords, keys, sign-ins, and what each
-- person wrote to the app's owner alone (Get help, Feedback), which an admin never sees either.
CREATE FUNCTION wf.ws_leave_take(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); k text;
BEGIN
  PERFORM wf._ws_admin(me);
  k := me.company;
  PERFORM wf._ws_fresh_strict(p_token_hash, 'take_data', '');
  PERFORM wf._ws_event(k, me.id, NULL, 'data_taken', me.id);
  PERFORM wf._ws_audit('workspace_data_taken', k, jsonb_build_object('by', me.id));
  PERFORM wf._lv_tell(k, 'data_taken', me.display_name || ' downloaded a copy of all the company''s data. If you did not expect this, ask them, and look under Changes.', me.id);
  RETURN jsonb_build_object(
    'company', (SELECT c.name FROM wf.ws_companies c WHERE c.project_id = k),
    'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name, 'on', d.off_at IS NULL) ORDER BY d.position), '[]') FROM wf.ws_departments d WHERE d.company = k),
    'files', (SELECT COALESCE(jsonb_agg(jsonb_build_object('blob', f.blob, 'name', f.name, 'kind', f.kind, 'size', f.size, 'department', f.department, 'place', f.place,
               'by', wf._lv_name(k, f.added_by), 'at', f.added_at) ORDER BY f.place, f.department, f.name, f.added_at), '[]') FROM wf._lv_files(k) f),
    'results', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'department', r.department, 'title', r.title, 'at', r.arrived_at) ORDER BY r.arrived_at), '[]') FROM wf.ws_results r WHERE r.company = k AND r.removed_at IS NULL),
    'people', (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', u.display_name, 'email', u.email, 'admin', u.is_admin, 'status', u.status, 'since', u.created_at,
               'departments', (SELECT COALESCE(string_agg(m.department, ', ' ORDER BY m.department), '') FROM wf.ws_memberships m WHERE m.user_id = u.id)) ORDER BY u.created_at), '[]') FROM wf.ws_users u WHERE u.company = k),
    'changes', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', c.at, 'who', COALESCE(wf._lv_name(k, c.who), CASE WHEN c.operator IS NOT NULL THEN 'The app''s owner' END), 'action', c.action,
               'about', wf._lv_name(k, c.target), 'department', COALESCE(c.after->>'department', c.before->>'department')) ORDER BY c.id), '[]') FROM wf.ws_changes c WHERE c.company = k),
    'fileChanges', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', c.at, 'who', wf._lv_name(k, c.who), 'file', f.name, 'action', c.action, 'before', c.before, 'after', c.after) ORDER BY c.id), '[]')
               FROM wf.ws_file_changes c JOIN wf.ws_files f ON f.id = c.file_id WHERE c.company = k),
    'asks', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', a.created_at, 'who', wf._lv_name(k, a.asked_by), 'department', a.department, 'question', a.question, 'state', a.state, 'practice', a.practice) ORDER BY a.created_at), '[]') FROM wf.ws_asks a WHERE a.company = k),
    'decisions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', c.at, 'who', wf._lv_name(k, c.who), 'department', r.department, 'result', r.title, 'action', c.action, 'note', c.note) ORDER BY c.id), '[]')
               FROM wf.ws_result_changes c JOIN wf.ws_results r ON r.id = c.result_id WHERE c.company = k),
    'goals', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', g.created_at, 'who', wf._lv_name(k, g.created_by), 'goal', g.words, 'due', g.due, 'state', g.state, 'department', p.department, 'task', p.task, 'mark', p.mark, 'note', p.mark_note) ORDER BY g.created_at, p.added_at), '[]')
               FROM wf.ws_goals g LEFT JOIN wf.ws_goal_parts p ON p.goal_id = g.id AND p.company = k WHERE g.company = k),
    'regular', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', s.department, 'question', s.question, 'every', s.every, 'since', s.created_at, 'ended', s.ended_at) ORDER BY s.created_at), '[]') FROM wf.ws_schedules s WHERE s.company = k),
    'told', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', t.at, 'department', t.department, 'question', t.question, 'reply', t.reply, 'who', wf._lv_name(k, t.by_user)) ORDER BY t.at), '[]') FROM wf.ws_company_answers t WHERE t.company = k),
    'howto', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', v.department, 'body', v.body) ORDER BY v.department), '[]') FROM wf.ws_howto h JOIN wf.ws_howto_versions v ON v.company = h.company AND v.department = h.department AND v.version = h.in_use WHERE h.company = k),
    'parcels', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', p.sent_at, 'who', wf._lv_name(k, p.sender), 'from', p.from_department, 'to', p.to_department, 'kind', p.kind, 'title', p.title, 'note', p.note, 'status', p.status, 'reason', p.reason, 'answer', p.answer) ORDER BY p.sent_at), '[]') FROM wf.ws_parcels p WHERE p.company = k),
    'wanted', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', w.asked_at, 'who', wf._lv_name(k, w.asker), 'department', w.from_department, 'what', w.what, 'state', w.state) ORDER BY w.asked_at), '[]') FROM wf.ws_wanted w WHERE w.company = k),
    'cases', (SELECT COALESCE(jsonb_agg(jsonb_build_object('week', c.first_week, 'kind', c.kind, 'title', c.body->>'title', 'paise', c.amount, 'peak', c.peak, 'who', wf._lv_name(k, c.who), 'due', c.due, 'outcome', c.outcome, 'on', c.outcome_on, 'note', c.note) ORDER BY c.first_week, c.kind), '[]') FROM wf.ws_find_cases c WHERE c.company = k),
    'worth', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', w.at, 'who', wf._lv_name(k, w.who), 'result', r.title, 'minutes', w.minutes, 'paise', w.money_paise, 'how', w.how) ORDER BY w.at), '[]') FROM wf.ws_worth w JOIN wf.ws_results r ON r.id = w.result_id WHERE w.company = k AND w.ended_at IS NULL),
    'tools', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', l.department, 'tool', l.tool, 'since', l.set_at, 'removed', l.removed_at) ORDER BY l.set_at), '[]') FROM wf.ws_links l WHERE l.company = k),
    'spend', (SELECT COALESCE(jsonb_agg(x ORDER BY x->>'month', x->>'department'), '[]') FROM (SELECT jsonb_build_object('month', to_char(s.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM'), 'department', s.department, 'micro', sum(s.cost_micro)) AS x
               FROM wf.ws_ai_spend s WHERE s.company = k AND NOT s.test GROUP BY to_char(s.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM'), s.department) y),
    'leads', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', l.created_at, 'name', l.business_name, 'category', l.category, 'city', l.city, 'site', l.domain, 'status', l.status) ORDER BY l.created_at), '[]') FROM wf.sales_leads l WHERE l.project_id = k),
    'dnc', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', x.at, 'kind', x.kind, 'value', x.value_norm, 'reason', x.reason) ORDER BY x.at), '[]') FROM wf.sales_do_not_contact x WHERE x.project_id = k));
END $$;

-- One reading of the lists opens the files and results to the same admin, for two hours.
CREATE FUNCTION wf._lv_taking(me wf.ws_users) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_admin(me);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_changes c WHERE c.company = me.company AND c.who = me.id AND c.action = 'data_taken' AND c.at > clock_timestamp() - interval '2 hours') THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = 'take_data ';
  END IF;
END $$;

CREATE FUNCTION wf.ws_leave_file(p_token_hash text, p_blob uuid)
RETURNS TABLE (company text, blob_id uuid, key_version integer, wrapped bytea, master_version integer, nonce bytea, content bytea, name text, kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF NOT EXISTS (SELECT 1 FROM wf._lv_files(me.company) f WHERE f.blob = p_blob) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._lv_taking(me);
  RETURN QUERY SELECT b.company, b.id, b.key_version, k.wrapped, k.master_version, b.nonce, b.content, ''::text, ''::text
    FROM wf.ws_blobs b JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version WHERE b.id = p_blob AND b.company = me.company;
END $$;

-- As ws_result, without "somebody opened it".
CREATE FUNCTION wf.ws_leave_result(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results;
BEGIN
  PERFORM wf._ws_admin(me);
  SELECT * INTO r FROM wf.ws_results x WHERE x.id = p_result AND x.company = me.company AND x.removed_at IS NULL;
  IF r.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._lv_taking(me);
  RETURN wf._rs_row(r) || jsonb_build_object('answer', r.answer, 'saving', r.saving, 'nextStep', r.next_step, 'sources', r.sources, 'sections', r.sections,
    'table', r.tbl, 'edited', r.edited, 'decidedBy', wf._lv_name(r.company, r.decided_by), 'decidedAt', r.decided_at);
END $$;

-- ---- asking to be erased ----
CREATE FUNCTION wf.ws_leave_ask(p_token_hash text, p_typed text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_from timestamptz := clock_timestamp() + interval '14 days';
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_typed IS DISTINCT FROM me.company THEN RAISE EXCEPTION 'the company id does not match' USING ERRCODE = 'WF153'; END IF;
  IF EXISTS (SELECT 1 FROM wf.ws_leaving l WHERE l.company = me.company) THEN RAISE EXCEPTION 'asked already' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._ws_fresh_strict(p_token_hash, 'erase_company', me.company);
  INSERT INTO wf.ws_leaving (company, asked_by, erase_from) VALUES (me.company, me.id, v_from);
  PERFORM wf._ws_event(me.company, me.id, NULL, 'erase_asked', me.id);
  PERFORM wf._ws_audit('workspace_erase_asked', me.company, jsonb_build_object('by', me.id));
  PERFORM wf._lv_tell(me.company, 'erase_asked', me.display_name || ' asked for everything of your company to be erased for good, from ' || wf._lv_day(v_from) || '. Any admin can take this back until it is done, under Your company''s data.', me.id);
END $$;

CREATE FUNCTION wf.ws_leave_cancel(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  DELETE FROM wf.ws_leaving l WHERE l.company = me.company;
  IF NOT FOUND THEN RAISE EXCEPTION 'nothing was asked' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._ws_event(me.company, me.id, NULL, 'erase_taken_back', me.id);
  PERFORM wf._ws_audit('workspace_erase_taken_back', me.company, jsonb_build_object('by', me.id));
  PERFORM wf._lv_tell(me.company, 'erase_taken_back', me.display_name || ' took back the request to erase your company''s data. Nothing is erased.', me.id);
END $$;

-- For a company that asked in writing. The same fourteen days, and its admins are told and can take it back.
CREATE FUNCTION wf.ws_owner_leave_ask(p_operator text, p_company text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_from timestamptz := clock_timestamp() + interval '14 days';
BEGIN
  IF COALESCE(length(btrim(p_operator)), 0) = 0 OR COALESCE(length(btrim(p_note)), 0) = 0 THEN RAISE EXCEPTION 'say who you are and how they asked' USING ERRCODE = 'WF153'; END IF;
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = p_company FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF EXISTS (SELECT 1 FROM wf.ws_leaving l WHERE l.company = p_company) THEN RAISE EXCEPTION 'asked already' USING ERRCODE = 'WF158'; END IF;
  INSERT INTO wf.ws_leaving (company, note, erase_from) VALUES (p_company, left(btrim(p_note), 300), v_from);
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'erase_asked', NULL);
  PERFORM wf._ws_audit('workspace_erase_asked', p_company, jsonb_build_object('operator', p_operator));
  PERFORM wf._lv_tell(p_company, 'erase_asked', 'As your company asked in writing, everything of it will be erased for good, from ' || wf._lv_day(v_from) || '. Any admin can take this back until it is done, under Your company''s data.', NULL);
END $$;

-- For the owner: who asked, from when it may be done, and what was done. Dates and ids, no reasons and no people.
CREATE FUNCTION wf.ws_owner_leaving() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object(
    'leaving', (SELECT COALESCE(jsonb_agg(jsonb_build_object('company', l.company, 'at', l.asked_at, 'from', l.erase_from, 'due', l.erase_from <= clock_timestamp()) ORDER BY l.erase_from), '[]') FROM wf.ws_leaving l),
    'erased', (SELECT COALESCE(jsonb_agg(jsonb_build_object('company', e.company, 'name', e.name, 'at', e.erased_at) ORDER BY e.id DESC), '[]') FROM wf.ws_erasures e WHERE e.asked_by <> 'restore'))
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^(_lv_|ws_leave_|ws_owner_leav)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_leave_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig); END IF;
    IF f.proname ~ '^ws_owner_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig); END IF;
  END LOOP;
END $$;
