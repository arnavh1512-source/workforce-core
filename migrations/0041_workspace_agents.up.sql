-- 0041: agents inside the workspace (ADR-0048): an Inbox, agent jobs, suggestions,
-- standing permissions, questions and the Guide's search.
--   * Same rules as 0036 to 0039: wf_member has no table access; every member
--     function takes the session token's hash first; what is not mine is "not found".
--   * A new role wf_agent runs workspace agents. It may only call wf.wa_*. Each call
--     names a job (with its fence token) and the company, department and person come
--     from that job, never from a parameter.
--   * An agent changes nothing by itself. It writes a suggestion or a question. A
--     suggestion is applied by the same functions a person's own action uses, in that
--     person's name. The one exception is a standing permission an admin switched on.
--   * A file in an Inbox is not a department's file: only the person who added it sees it.
--   * The masked text of a file is kept only while its job waits to run.
--   * New error codes (earlier ones also used here):
--       WF186  the Inbox file is not waiting any more
--       WF187  the suggestion is not waiting any more, or cannot be undone
--       WF182  the job is not yours any more (lease lost, finished or cancelled)
--       WF183  the question is not open
--       WF184  a question may not ask for a password, key or full number
--       WF185  that file went back to the Inbox and cannot be put back
-- Rollback: the matching down file. It drops the Inbox, jobs, suggestions, questions
-- and permissions. Files already filed stay. The role wf_agent is not dropped.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wf_agent') THEN
    BEGIN
      CREATE ROLE wf_agent NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; -- another database made it just now
    END;
  END IF;
END $$;
GRANT USAGE ON SCHEMA wf TO wf_agent;

CREATE SEQUENCE wf.ws_agent_fence_seq;

CREATE TABLE wf.ws_inbox_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL REFERENCES wf.ws_companies (project_id),
  -- The Inbox it sits in. "chosen": the person added it on that department's page;
  -- otherwise it was dropped on the home page and this is only where its job is counted.
  department   text NOT NULL,
  chosen       boolean NOT NULL,
  owner        uuid NOT NULL,
  name         text NOT NULL CHECK (wf._ws_file_name_ok(name)),
  kind         text NOT NULL CHECK (kind IN ('pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'png', 'jpg')),
  size         integer NOT NULL,
  blob_id      uuid NOT NULL,
  added_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  state        text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'placed', 'removed')),
  placed_file  uuid REFERENCES wf.ws_files (id),
  CHECK ((state = 'placed') = (placed_file IS NOT NULL)),
  CHECK (wf._ws_file_ending_ok(name, kind)),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (blob_id, company, size) REFERENCES wf.ws_blobs (id, company, size),
  FOREIGN KEY (owner, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_inbox_items_owner ON wf.ws_inbox_items (company, owner, state, added_at DESC, id DESC);

CREATE TABLE wf.ws_agent_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL,
  department   text NOT NULL,
  agent        text NOT NULL CHECK (agent IN ('file_sorter')),
  item_id      uuid NOT NULL REFERENCES wf.ws_inbox_items (id),
  state        text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'asked', 'done', 'failed', 'cancelled')),
  fence        bigint,
  worker       text CHECK (length(worker) <= 200),
  lease_until  timestamptz,
  attempts     integer NOT NULL DEFAULT 0,
  -- What the agent may read: the name and text with numbers already masked by the app.
  safe_name    text NOT NULL CHECK (length(safe_name) BETWEEN 1 AND 300),
  masked_text  text CHECK (length(masked_text) <= 200000),
  unreadable   text CHECK (unreadable IN ('scan', 'image', 'damaged', 'too_large', 'empty')),
  result       jsonb CHECK (pg_column_size(result) <= 4096),
  answer       text,
  version      text CHECK (length(version) <= 60),
  playbooks    jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(playbooks) <= 4096),
  model        text CHECK (length(model) <= 100),
  cost_usd     numeric(14, 8) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at  timestamptz,
  -- The text is gone as soon as the agent has no more need to read it.
  CONSTRAINT ws_agent_jobs_text_gone CHECK (state IN ('queued', 'running') OR masked_text IS NULL),
  CHECK ((state = 'running') = (lease_until IS NOT NULL)),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug)
);
-- One file is worked on by one job at a time.
CREATE UNIQUE INDEX ws_agent_jobs_live ON wf.ws_agent_jobs (item_id) WHERE state IN ('queued', 'running', 'asked');
CREATE INDEX ws_agent_jobs_waiting ON wf.ws_agent_jobs (created_at) WHERE state IN ('queued', 'running');

CREATE TABLE wf.ws_suggestions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company       text NOT NULL,
  department    text NOT NULL,   -- where it is decided: the target of a filing, the sending side of a send
  only_for      uuid,            -- set when it is about one person's Inbox file
  agent         text NOT NULL CHECK (agent IN ('file_sorter')),
  -- A fixed list of kinds, each with exactly these columns.
  kind          text NOT NULL CHECK (kind IN ('file_place', 'file_send_by_courier')),
  job_id        uuid NOT NULL UNIQUE REFERENCES wf.ws_agent_jobs (id),
  item_id       uuid NOT NULL REFERENCES wf.ws_inbox_items (id),
  target        text NOT NULL,
  new_name      text NOT NULL CHECK (wf._ws_file_name_ok(new_name)),
  why           text NOT NULL CHECK (length(why) BETWEEN 1 AND 400),
  sureness      text NOT NULL CHECK (sureness IN ('sure', 'unsure')),
  missing       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(missing) <= 5 AND length(array_to_string(missing, '')) <= 300),
  state         text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'accepted', 'declined', 'done', 'undone', 'expired')),
  automatic     boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by    uuid,
  decided_at    timestamptz,
  file_id       uuid REFERENCES wf.ws_files (id),
  file_change   bigint REFERENCES wf.ws_file_changes (id),
  parcel_id     uuid REFERENCES wf.ws_parcels (id),
  CHECK ((kind = 'file_place') = (department = target)),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (company, target) REFERENCES wf.ws_departments (company, slug)
);
-- Never two placings of one file.
CREATE UNIQUE INDEX ws_suggestions_one_waiting ON wf.ws_suggestions (item_id) WHERE state = 'waiting';
CREATE UNIQUE INDEX ws_suggestions_one_applied ON wf.ws_suggestions (item_id) WHERE state IN ('accepted', 'done');
CREATE INDEX ws_suggestions_mine ON wf.ws_suggestions (company, only_for, state, created_at DESC);

-- Files that went back to the Inbox when a filing was undone: they stay in the bin.
CREATE TABLE wf.ws_inbox_undone (file_id uuid PRIMARY KEY REFERENCES wf.ws_files (id));

CREATE TABLE wf.ws_agent_permissions (
  id            bigserial PRIMARY KEY,
  company       text NOT NULL,
  department    text NOT NULL,
  agent         text NOT NULL CHECK (agent IN ('file_sorter')),
  -- Only filing inside the department can ever be allowed without asking.
  kind          text NOT NULL CHECK (kind = 'file_place'),
  granted_by    uuid NOT NULL,
  granted_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_by  uuid,
  withdrawn_at  timestamptz,
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug)
);
CREATE UNIQUE INDEX ws_agent_permissions_on ON wf.ws_agent_permissions (company, department, agent, kind) WHERE withdrawn_at IS NULL;

CREATE TABLE wf.ws_question_limits (
  company     text NOT NULL,
  department  text NOT NULL,
  per_day     integer NOT NULL CHECK (per_day BETWEEN 0 AND 100),  -- no row: 10
  PRIMARY KEY (company, department),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug)
);

CREATE TABLE wf.ws_questions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company        text NOT NULL,
  department     text NOT NULL,
  only_for       uuid,
  agent          text NOT NULL CHECK (agent IN ('file_sorter')),
  item_id        uuid NOT NULL REFERENCES wf.ws_inbox_items (id),
  text           text NOT NULL CHECK (length(text) BETWEEN 1 AND 300),
  options        text[] NOT NULL CHECK (cardinality(options) BETWEEN 1 AND 3),  -- department slugs
  usefulness     integer NOT NULL CHECK (usefulness BETWEEN 0 AND 100),
  fingerprint    text NOT NULL,
  state          text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered', 'not_needed', 'expired')),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at    timestamptz,   -- NULL: held back for another day
  snoozed_until  timestamptz,
  answered_by    uuid,
  answered_at    timestamptz,
  answer         text,
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug)
);
CREATE INDEX ws_questions_open ON wf.ws_questions (company, department, state, released_at);
-- The same question is asked once.
CREATE UNIQUE INDEX ws_questions_once ON wf.ws_questions (company, department, only_for, fingerprint) WHERE state = 'open';

CREATE TABLE wf.ws_question_jobs (
  question_id  uuid NOT NULL REFERENCES wf.ws_questions (id),
  job_id       uuid NOT NULL UNIQUE REFERENCES wf.ws_agent_jobs (id),
  PRIMARY KEY (question_id, job_id)
);

CREATE FUNCTION wf.workspace_inbox_undone_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM wf.ws_inbox_undone u WHERE u.file_id = OLD.id) THEN
    RAISE EXCEPTION 'that file went back to the Inbox' USING ERRCODE = 'WF185';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_inbox_undone_guard BEFORE UPDATE OF state ON wf.ws_files FOR EACH ROW
  WHEN (OLD.state = 'removed' AND NEW.state = 'active') EXECUTE FUNCTION wf.workspace_inbox_undone_guard();

-- ---- helpers ----
CREATE FUNCTION wf._ws_agent_name(p_agent text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE p_agent WHEN 'file_sorter' THEN 'File Sorter' ELSE p_agent END
$$;

-- What an agent writes for people to read: one line, no control or reordering characters.
CREATE FUNCTION wf._ws_agent_text(p_text text, p_max integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t text := btrim(COALESCE(p_text, ''));
BEGIN
  IF length(t) NOT BETWEEN 1 AND p_max OR t ~ '[\u0001-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]' THEN
    RAISE EXCEPTION 'the text is not well formed' USING ERRCODE = 'WF153';
  END IF;
  RETURN t;
END $$;

-- No question may ask for a secret or a full number.
CREATE FUNCTION wf._ws_question_ok(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(lower(p_text) !~ ('pass[ _-]*(word|code|phrase)|\m(pin|otp|cvv|cvc|ssn|pwd)\M|secret|credential|api[ _-]*key|private[ _-]*key|access[ _-]*key|\mkey\M|token'
    || '|(card|account|a/c|acct|aadh?aar|aadhar|pan|passport|licen[cs]e|national id|id|upi)[ _.-]*(number|no\M|num\M|id\M)|aadh?aar|aadhar|\mcard\M|पासवर्ड|ओटीपी|પાસવર્ડ|[0-9][0-9 -]{5,}[0-9]'), false)
$$;

CREATE FUNCTION wf._ws_member_of(p_user uuid, p_department text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = p_user AND m.department = p_department)
$$;

-- My Inbox file. Anybody else's, an admin's view included, is "not found".
CREATE FUNCTION wf._ws_item(me wf.ws_users, p_item uuid) RETURNS wf.ws_inbox_items
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_inbox_items;
BEGIN
  SELECT * INTO i FROM wf.ws_inbox_items x WHERE x.id = p_item AND x.company = me.company AND x.owner = me.id;
  IF i.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN i;
END $$;

-- Ends everything still pending about a file: its job, waiting suggestion and open question.
CREATE FUNCTION wf._ws_item_settle(p_item uuid, p_keep_suggestion uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  UPDATE wf.ws_agent_jobs SET state = 'cancelled', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
    WHERE item_id = p_item AND state IN ('queued', 'running', 'asked');
  UPDATE wf.ws_suggestions SET state = 'expired' WHERE item_id = p_item AND state = 'waiting' AND id IS DISTINCT FROM p_keep_suggestion;
  -- A question shared with another file stays open for that one.
  UPDATE wf.ws_questions q SET state = 'expired' WHERE q.state = 'open'
     AND EXISTS (SELECT 1 FROM wf.ws_question_jobs l JOIN wf.ws_agent_jobs j ON j.id = l.job_id WHERE l.question_id = q.id AND j.item_id = p_item)
     AND NOT EXISTS (SELECT 1 FROM wf.ws_question_jobs l JOIN wf.ws_agent_jobs j ON j.id = l.job_id WHERE l.question_id = q.id AND j.state = 'asked');
END $$;

-- Releases held questions of one department up to today's limit, most useful first.
CREATE FUNCTION wf._ws_questions_release(p_company text, p_department text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_limit integer; v_used integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_questions'), hashtext(p_company || ' ' || p_department));
  v_limit := COALESCE((SELECT l.per_day FROM wf.ws_question_limits l WHERE l.company = p_company AND l.department = p_department), 10);
  SELECT count(*) INTO v_used FROM wf.ws_questions q WHERE q.company = p_company AND q.department = p_department
     AND q.released_at >= date_trunc('day', clock_timestamp(), 'UTC');
  UPDATE wf.ws_questions SET released_at = clock_timestamp() WHERE id IN (
    SELECT q.id FROM wf.ws_questions q WHERE q.company = p_company AND q.department = p_department AND q.state = 'open' AND q.released_at IS NULL
     ORDER BY q.usefulness DESC, q.created_at, q.id LIMIT greatest(v_limit - v_used, 0));
END $$;

-- The one place a suggestion changes files, for the person me. It uses the same
-- functions as that person's own add and send. The caller holds the company lock.
CREATE FUNCTION wf._ws_suggestion_apply(me wf.ws_users, s wf.ws_suggestions, p_state text, p_automatic boolean) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_inbox_items; f wf.ws_files; v_file uuid; v_parcel uuid; v_change bigint;
BEGIN
  SELECT * INTO i FROM wf.ws_inbox_items x WHERE x.id = s.item_id AND x.company = me.company AND x.owner = me.id;
  IF i.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF i.state <> 'waiting' THEN RAISE EXCEPTION 'the file is not waiting any more' USING ERRCODE = 'WF186'; END IF;
  IF NOT wf._ws_in_department(me, s.department) THEN RAISE EXCEPTION 'you are not in that department' USING ERRCODE = 'WF160'; END IF;
  v_file := wf._ws_file_new(me, s.department, s.new_name, i.kind, i.blob_id, 'sorted');
  SELECT max(c.id) INTO v_change FROM wf.ws_file_changes c WHERE c.company = me.company AND c.file_id = v_file;
  PERFORM wf._ws_note_admin_view(me, s.department);
  IF s.kind = 'file_send_by_courier' THEN
    SELECT * INTO f FROM wf.ws_files x WHERE x.id = v_file;
    v_parcel := wf._ws_parcel_send(me, s.department, s.target, f, NULL, 'Suggested by the ' || wf._ws_agent_name(s.agent) || '.');
  END IF;
  UPDATE wf.ws_inbox_items SET state = 'placed', placed_file = v_file WHERE id = i.id;
  UPDATE wf.ws_suggestions SET state = p_state, automatic = p_automatic, decided_by = CASE WHEN p_automatic THEN NULL ELSE me.id END,
         decided_at = clock_timestamp(), file_id = v_file, file_change = v_change, parcel_id = v_parcel WHERE id = s.id;
  PERFORM wf._ws_item_settle(i.id, s.id);
  PERFORM wf._ws_audit('workspace_suggestion_applied', me.company, jsonb_build_object('suggestion', s.id, 'by', me.id, 'automatic', p_automatic, 'file', v_file, 'parcel', v_parcel));
END $$;

-- A suggestion I may see; anything else is "not found".
CREATE FUNCTION wf._ws_suggestion(me wf.ws_users, p_suggestion uuid) RETURNS wf.ws_suggestions
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_suggestions;
BEGIN
  SELECT * INTO s FROM wf.ws_suggestions x WHERE x.id = p_suggestion AND x.company = me.company;
  IF s.id IS NULL OR NOT COALESCE(s.only_for = me.id, wf._ws_in_department(me, s.department)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  RETURN s;
END $$;

CREATE FUNCTION wf._ws_question(me wf.ws_users, p_question uuid) RETURNS wf.ws_questions
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_questions;
BEGIN
  SELECT * INTO q FROM wf.ws_questions x WHERE x.id = p_question AND x.company = me.company;
  IF q.id IS NULL OR NOT COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF q.state <> 'open' OR q.released_at IS NULL THEN RAISE EXCEPTION 'the question is not open' USING ERRCODE = 'WF183'; END IF;
  RETURN q;
END $$;

-- ---- member functions: the Inbox ----
-- The content arrives encrypted, as for ws_file_add; the text arrives already masked.
CREATE FUNCTION wf.ws_inbox_add(p_token_hash text, p_department text, p_name text, p_kind text, p_blob uuid, p_key_version integer, p_nonce bytea, p_content bytea,
  p_safe_name text, p_text text, p_unreadable text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_dept text; v_chosen boolean := p_department IS NOT NULL; v_name text; v_id uuid;
BEGIN
  IF v_chosen THEN
    v_dept := (wf._ws_require_department(me, p_department)).slug;
  ELSE
    SELECT d.slug INTO v_dept FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug)
     ORDER BY wf._ws_member_of(me.id, d.slug) DESC, d.position LIMIT 1;
    IF v_dept IS NULL THEN RAISE EXCEPTION 'you are not in a department yet' USING ERRCODE = 'WF160'; END IF;
  END IF;
  v_name := wf._ws_file_name(p_name);
  IF COALESCE(p_kind IN ('pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'png', 'jpg'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'that kind of file is not accepted' USING ERRCODE = 'WF153';
  END IF;
  IF NOT wf._ws_file_ending_ok(v_name, p_kind) THEN RAISE EXCEPTION 'the name must end like its kind' USING ERRCODE = 'WF163'; END IF;
  IF COALESCE(octet_length(p_content), 0) <= 16 THEN RAISE EXCEPTION 'the file is empty' USING ERRCODE = 'WF153'; END IF;
  IF octet_length(p_content) > 20971520 + 16 THEN RAISE EXCEPTION 'a file is 20 MB at most' USING ERRCODE = 'WF162'; END IF;
  IF p_blob IS NULL OR COALESCE(octet_length(p_nonce), 0) <> 12
     OR NOT EXISTS (SELECT 1 FROM wf.ws_file_keys k WHERE k.company = me.company AND k.version = p_key_version) THEN
    RAISE EXCEPTION 'the content is not well formed' USING ERRCODE = 'WF153';
  END IF;
  IF EXISTS (SELECT 1 FROM wf.ws_blobs b WHERE b.id = p_blob OR (b.company = me.company AND b.nonce = p_nonce)) THEN
    RAISE EXCEPTION 'that content is already stored' USING ERRCODE = 'WF154';
  END IF;
  IF COALESCE(length(p_safe_name), 0) NOT BETWEEN 1 AND 300 OR length(COALESCE(p_text, '')) > 200000 THEN
    RAISE EXCEPTION 'the text is not well formed' USING ERRCODE = 'WF153';
  END IF;
  INSERT INTO wf.ws_blobs (id, company, key_version, nonce, content) VALUES (p_blob, me.company, p_key_version, p_nonce, p_content);
  INSERT INTO wf.ws_inbox_items (company, department, chosen, owner, name, kind, size, blob_id)
  SELECT me.company, v_dept, v_chosen, me.id, v_name, p_kind, b.size, b.id FROM wf.ws_blobs b WHERE b.id = p_blob
  RETURNING ws_inbox_items.id INTO v_id;
  INSERT INTO wf.ws_agent_jobs (company, department, agent, item_id, safe_name, masked_text, unreadable)
  VALUES (me.company, v_dept, 'file_sorter', v_id, p_safe_name, CASE WHEN p_unreadable IS NULL THEN COALESCE(p_text, '') END, p_unreadable);
  PERFORM wf._ws_note_admin_view(me, v_dept);
  PERFORM wf._ws_audit('workspace_inbox_add', me.company, jsonb_build_object('by', me.id, 'item', v_id));
  RETURN v_id;
END $$;

CREATE FUNCTION wf._ws_item_json(i wf.ws_inbox_items) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (i).id, 'department', (i).department, 'departmentName', wf._ws_department_name((i).company, (i).department), 'chosen', (i).chosen,
    'name', (i).name, 'kind', (i).kind, 'size', (i).size, 'addedAt', (i).added_at, 'state', (i).state, 'file', (i).placed_file,
    'job', (SELECT j.state FROM wf.ws_agent_jobs j WHERE j.item_id = (i).id ORDER BY j.created_at DESC, j.id LIMIT 1),
    'unreadable', (SELECT j.unreadable FROM wf.ws_agent_jobs j WHERE j.item_id = (i).id ORDER BY j.created_at DESC, j.id LIMIT 1),
    'suggestion', (SELECT s.id FROM wf.ws_suggestions s WHERE s.item_id = (i).id AND s.state = 'waiting'),
    'question', (SELECT q.id FROM wf.ws_agent_jobs j JOIN wf.ws_question_jobs l ON l.job_id = j.id JOIN wf.ws_questions q ON q.id = l.question_id
                  WHERE j.item_id = (i).id AND j.state = 'asked' AND q.state = 'open' LIMIT 1))
$$;

-- My waiting and removed Inbox files, of one department's Inbox or of all.
CREATE FUNCTION wf.ws_inbox(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  IF p_department IS NOT NULL THEN d := wf._ws_require_department(me, p_department); END IF;
  RETURN jsonb_build_object('department', CASE WHEN d.slug IS NOT NULL THEN jsonb_build_object('slug', d.slug, 'name', d.name) END,
    'items', (SELECT COALESCE(jsonb_agg(wf._ws_item_json(x.i) ORDER BY (x.i).added_at DESC, (x.i).id DESC), '[]') FROM (
       SELECT i AS i FROM wf.ws_inbox_items i WHERE i.company = me.company AND i.owner = me.id AND i.state <> 'placed'
          AND (d.slug IS NULL OR (i.department = d.slug AND i.chosen))
        ORDER BY i.added_at DESC, i.id DESC LIMIT 100) x));
END $$;

CREATE FUNCTION wf.ws_inbox_item(p_token_hash text, p_item uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN wf._ws_item_json(wf._ws_item(me, p_item));
END $$;

CREATE FUNCTION wf.ws_inbox_content(p_token_hash text, p_item uuid)
RETURNS TABLE (company text, blob_id uuid, key_version integer, wrapped bytea, master_version integer, nonce bytea, content bytea, name text, kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); i wf.ws_inbox_items;
BEGIN
  i := wf._ws_item(me, p_item);
  RETURN QUERY SELECT b.company, b.id, b.key_version, k.wrapped, k.master_version, b.nonce, b.content, i.name, i.kind
    FROM wf.ws_blobs b JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
   WHERE b.id = i.blob_id AND b.company = me.company;
END $$;

-- The person files it themselves.
CREATE FUNCTION wf.ws_inbox_place(p_token_hash text, p_item uuid, p_department text, p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); i wf.ws_inbox_items; d wf.ws_departments; v_name text; v_file uuid;
BEGIN
  i := wf._ws_item(me, p_item);
  IF i.state <> 'waiting' THEN RAISE EXCEPTION 'the file is not waiting any more' USING ERRCODE = 'WF186'; END IF;
  d := wf._ws_require_department(me, p_department);
  v_name := wf._ws_file_name(COALESCE(NULLIF(btrim(p_name), ''), i.name));
  IF NOT wf._ws_file_ending_ok(v_name, i.kind) THEN RAISE EXCEPTION 'the name must end like its kind' USING ERRCODE = 'WF163'; END IF;
  v_file := wf._ws_file_new(me, d.slug, v_name, i.kind, i.blob_id, 'added');
  UPDATE wf.ws_inbox_items SET state = 'placed', placed_file = v_file WHERE id = i.id;
  PERFORM wf._ws_item_settle(i.id, NULL);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN v_file;
END $$;

CREATE FUNCTION wf.ws_inbox_remove(p_token_hash text, p_item uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); i wf.ws_inbox_items;
BEGIN
  i := wf._ws_item(me, p_item);
  IF i.state <> 'waiting' THEN RAISE EXCEPTION 'the file is not waiting any more' USING ERRCODE = 'WF186'; END IF;
  UPDATE wf.ws_inbox_items SET state = 'removed' WHERE id = i.id;
  PERFORM wf._ws_item_settle(i.id, NULL);
  PERFORM wf._ws_audit('workspace_inbox_remove', me.company, jsonb_build_object('by', me.id, 'item', i.id));
END $$;

CREATE FUNCTION wf.ws_inbox_restore(p_token_hash text, p_item uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); i wf.ws_inbox_items;
BEGIN
  i := wf._ws_item(me, p_item);
  IF i.state <> 'removed' THEN RAISE EXCEPTION 'the file is not waiting any more' USING ERRCODE = 'WF186'; END IF;
  UPDATE wf.ws_inbox_items SET state = 'waiting' WHERE id = i.id;
  PERFORM wf._ws_audit('workspace_inbox_restore', me.company, jsonb_build_object('by', me.id, 'item', i.id));
END $$;

-- ---- member functions: suggestions ----
CREATE FUNCTION wf._ws_suggestion_json(s wf.ws_suggestions) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (s).id, 'agent', wf._ws_agent_name((s).agent), 'kind', (s).kind,
    'from', wf._ws_department_name((s).company, (s).department), 'to', wf._ws_department_name((s).company, (s).target),
    'name', (s).new_name, 'was', (SELECT i.name FROM wf.ws_inbox_items i WHERE i.id = (s).item_id), 'item', (s).item_id,
    'why', (s).why, 'sureness', (s).sureness, 'missing', to_jsonb((s).missing), 'state', (s).state, 'automatic', (s).automatic, 'createdAt', (s).created_at,
    'decidedBy', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = (s).decided_by AND u.company = (s).company), 'decidedAt', (s).decided_at,
    'file', (s).file_id, 'parcel', (s).parcel_id)
$$;

-- Suggestions I may decide or did: all, or those decided in one department. Waiting first.
CREATE FUNCTION wf.ws_suggestions(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  IF p_department IS NOT NULL THEN d := wf._ws_require_department(me, p_department); END IF;
  RETURN (SELECT COALESCE(jsonb_agg(wf._ws_suggestion_json(x.s) ORDER BY x.first DESC, (x.s).created_at DESC, (x.s).id), '[]') FROM (
    SELECT s AS s, s.state = 'waiting' AS first FROM wf.ws_suggestions s
     WHERE s.company = me.company AND COALESCE(s.only_for = me.id, wf._ws_in_department(me, s.department))
       AND (d.slug IS NULL OR s.department = d.slug) AND s.state <> 'expired'
     ORDER BY 2 DESC, s.created_at DESC, s.id LIMIT 100) x);
END $$;

CREATE FUNCTION wf.ws_suggestion_accept(p_token_hash text, p_suggestion uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); s wf.ws_suggestions;
BEGIN
  s := wf._ws_suggestion(me, p_suggestion);
  IF s.state <> 'waiting' THEN RAISE EXCEPTION 'the suggestion is not waiting any more' USING ERRCODE = 'WF187'; END IF;
  PERFORM wf._ws_suggestion_apply(me, s, 'accepted', false);
  RETURN wf._ws_suggestion_json((SELECT x FROM wf.ws_suggestions x WHERE x.id = s.id));
END $$;

CREATE FUNCTION wf.ws_suggestion_decline(p_token_hash text, p_suggestion uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); s wf.ws_suggestions;
BEGIN
  s := wf._ws_suggestion(me, p_suggestion);
  IF s.state <> 'waiting' THEN RAISE EXCEPTION 'the suggestion is not waiting any more' USING ERRCODE = 'WF187'; END IF;
  UPDATE wf.ws_suggestions SET state = 'declined', decided_by = me.id, decided_at = clock_timestamp() WHERE id = s.id;
  PERFORM wf._ws_audit('workspace_suggestion_declined', me.company, jsonb_build_object('suggestion', s.id, 'by', me.id));
END $$;

-- Takes a filing back: the parcel is withdrawn while it waits, the file's arrival is
-- undone (the same functions a person uses), and the file waits in the Inbox again.
CREATE FUNCTION wf.ws_suggestion_undo(p_token_hash text, p_suggestion uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); s wf.ws_suggestions; v_parcel text;
BEGIN
  s := wf._ws_suggestion(me, p_suggestion);
  IF s.state NOT IN ('accepted', 'done') THEN RAISE EXCEPTION 'there is nothing to undo' USING ERRCODE = 'WF187'; END IF;
  IF s.parcel_id IS NOT NULL THEN
    SELECT p.status INTO v_parcel FROM wf.ws_parcels p WHERE p.id = s.parcel_id;
    IF v_parcel = 'new' THEN PERFORM wf.ws_parcel_withdraw(p_token_hash, s.parcel_id);
    ELSIF v_parcel <> 'withdrawn' THEN RAISE EXCEPTION 'the other department has answered' USING ERRCODE = 'WF173';
    END IF;
  END IF;
  PERFORM wf.ws_file_undo(p_token_hash, s.file_change);
  INSERT INTO wf.ws_inbox_undone (file_id) VALUES (s.file_id);
  UPDATE wf.ws_inbox_items SET state = 'waiting', placed_file = NULL WHERE id = s.item_id;
  UPDATE wf.ws_suggestions SET state = 'undone', decided_by = me.id, decided_at = clock_timestamp() WHERE id = s.id;
  PERFORM wf._ws_audit('workspace_suggestion_undone', me.company, jsonb_build_object('suggestion', s.id, 'by', me.id));
END $$;

-- ---- member functions: questions ----
-- My open questions of today, and how many are kept back.
CREATE FUNCTION wf.ws_questions(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d record;
BEGIN
  FOR d IN SELECT DISTINCT q.department FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NULL
             AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department)) ORDER BY 1 LOOP
    PERFORM wf._ws_questions_release(me.company, d.department);
  END LOOP;
  RETURN jsonb_build_object(
    'held', (SELECT count(*) FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NULL
               AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department))),
    'questions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q.id, 'agent', wf._ws_agent_name(q.agent), 'text', q.text,
        'department', wf._ws_department_name(q.company, q.department), 'item', q.item_id,
        'file', (SELECT i.name FROM wf.ws_inbox_items i WHERE i.id = q.item_id),
        'options', (SELECT jsonb_agg(jsonb_build_object('slug', o.slug, 'name', wf._ws_department_name(q.company, o.slug),
                       'mine', EXISTS (SELECT 1 FROM wf.ws_inbox_items i WHERE i.id = q.item_id
                                  AND CASE WHEN i.chosen THEN o.slug = i.department ELSE wf._ws_in_department(me, o.slug) END)) ORDER BY o.n)
                      FROM unnest(q.options) WITH ORDINALITY o(slug, n))) ORDER BY q.usefulness DESC, q.created_at, q.id), '[]')
      FROM (SELECT * FROM wf.ws_questions x WHERE x.company = me.company AND x.state = 'open' AND x.released_at IS NOT NULL
              AND (x.snoozed_until IS NULL OR x.snoozed_until <= clock_timestamp())
              AND COALESCE(x.only_for = me.id, wf._ws_in_department(me, x.department))
             ORDER BY x.usefulness DESC, x.created_at, x.id LIMIT 100) q));
END $$;

-- The answer goes back to the job, which runs again.
CREATE FUNCTION wf.ws_question_answer(p_token_hash text, p_question uuid, p_answer text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); q wf.ws_questions;
BEGIN
  q := wf._ws_question(me, p_question);
  IF p_answer IS NULL OR NOT p_answer = ANY (q.options) THEN RAISE EXCEPTION 'choose one of the answers' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_questions SET state = 'answered', answer = p_answer, answered_by = me.id, answered_at = clock_timestamp() WHERE id = q.id;
  UPDATE wf.ws_agent_jobs j SET state = 'queued', answer = p_answer, attempts = 0, finished_at = NULL
    FROM wf.ws_question_jobs l WHERE l.question_id = q.id AND j.id = l.job_id AND j.state = 'asked';
  PERFORM wf._ws_audit('workspace_question_answered', me.company, jsonb_build_object('question', q.id, 'by', me.id));
END $$;

CREATE FUNCTION wf.ws_question_later(p_token_hash text, p_question uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); q wf.ws_questions;
BEGIN
  q := wf._ws_question(me, p_question);
  UPDATE wf.ws_questions SET snoozed_until = date_trunc('day', clock_timestamp(), 'UTC') + interval '1 day' WHERE id = q.id;
END $$;

CREATE FUNCTION wf.ws_question_not_needed(p_token_hash text, p_question uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); q wf.ws_questions;
BEGIN
  q := wf._ws_question(me, p_question);
  UPDATE wf.ws_questions SET state = 'not_needed', answered_by = me.id, answered_at = clock_timestamp() WHERE id = q.id;
  UPDATE wf.ws_agent_jobs j SET state = 'done', finished_at = clock_timestamp() FROM wf.ws_question_jobs l
    WHERE l.question_id = q.id AND j.id = l.job_id AND j.state = 'asked';
  PERFORM wf._ws_audit('workspace_question_not_needed', me.company, jsonb_build_object('question', q.id, 'by', me.id));
END $$;

-- ---- member functions: a department's agents ----
CREATE FUNCTION wf.ws_agent_panel(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  RETURN jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name),
    -- Files added to this department's Inbox, and my own: never another person's home-page drop.
    'working', (SELECT count(*) FROM wf.ws_agent_jobs j JOIN wf.ws_inbox_items i ON i.id = j.item_id
                 WHERE j.company = me.company AND j.department = d.slug AND j.state IN ('queued', 'running') AND (i.chosen OR i.owner = me.id)),
    'filing', EXISTS (SELECT 1 FROM wf.ws_agent_permissions p WHERE p.company = me.company AND p.department = d.slug
                 AND p.agent = 'file_sorter' AND p.kind = 'file_place' AND p.withdrawn_at IS NULL),
    'questionLimit', COALESCE((SELECT l.per_day FROM wf.ws_question_limits l WHERE l.company = me.company AND l.department = d.slug), 10));
END $$;

CREATE FUNCTION wf.ws_agent_permission_set(p_token_hash text, p_department text, p_agent text, p_kind text, p_on boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF p_agent IS DISTINCT FROM 'file_sorter' OR p_kind IS DISTINCT FROM 'file_place' OR p_on IS NULL THEN
    RAISE EXCEPTION 'that cannot be allowed without asking' USING ERRCODE = 'WF153';
  END IF;
  IF p_on = EXISTS (SELECT 1 FROM wf.ws_agent_permissions p WHERE p.company = me.company AND p.department = d.slug AND p.agent = p_agent AND p.kind = p_kind AND p.withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158';
  END IF;
  IF p_on THEN
    INSERT INTO wf.ws_agent_permissions (company, department, agent, kind, granted_by) VALUES (me.company, d.slug, p_agent, p_kind, me.id);
  ELSE
    UPDATE wf.ws_agent_permissions SET withdrawn_at = clock_timestamp(), withdrawn_by = me.id
      WHERE company = me.company AND department = d.slug AND agent = p_agent AND kind = p_kind AND withdrawn_at IS NULL;
  END IF;
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id,
    CASE WHEN p_on THEN 'agent_permission_on' ELSE 'agent_permission_off' END, jsonb_build_object('department', d.slug, 'agent', wf._ws_agent_name(p_agent)));
  PERFORM wf._ws_audit('workspace_agent_permission', me.company, jsonb_build_object('by', me.id, 'department', d.slug, 'agent', p_agent, 'kind', p_kind, 'on', p_on));
END $$;

CREATE FUNCTION wf.ws_question_limit_set(p_token_hash text, p_department text, p_per_day integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_old integer;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF p_per_day IS NULL OR p_per_day NOT BETWEEN 0 AND 100 THEN RAISE EXCEPTION 'a limit is 0 to 100' USING ERRCODE = 'WF153'; END IF;
  v_old := COALESCE((SELECT l.per_day FROM wf.ws_question_limits l WHERE l.company = me.company AND l.department = d.slug), 10);
  IF v_old = p_per_day THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  INSERT INTO wf.ws_question_limits (company, department, per_day) VALUES (me.company, d.slug, p_per_day)
    ON CONFLICT (company, department) DO UPDATE SET per_day = EXCLUDED.per_day;
  INSERT INTO wf.ws_changes (company, who, action, before, after) VALUES (me.company, me.id, 'question_limit',
    jsonb_build_object('department', d.slug, 'limit', v_old), jsonb_build_object('department', d.slug, 'limit', p_per_day));
END $$;

-- What waits for me, for the links at the top of every page.
CREATE FUNCTION wf.ws_agent_counts(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d record;
BEGIN
  FOR d IN SELECT DISTINCT q.department FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NULL
             AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department)) ORDER BY 1 LOOP
    PERFORM wf._ws_questions_release(me.company, d.department);
  END LOOP;
  RETURN jsonb_build_object(
    'suggestions', (SELECT count(*) FROM wf.ws_suggestions s WHERE s.company = me.company AND s.state = 'waiting'
                      AND COALESCE(s.only_for = me.id, wf._ws_in_department(me, s.department))),
    'questions', (SELECT count(*) FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NOT NULL
                      AND (q.snoozed_until IS NULL OR q.snoozed_until <= clock_timestamp())
                      AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department))));
END $$;

-- ---- the Guide ----
-- Looks for words in the names of what this person may see, and nothing else. An
-- admin's look into a department they are not in is recorded, as everywhere.
CREATE FUNCTION wf.ws_guide_search(p_token_hash text, p_words text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); w text[]; d record; v_out jsonb;
BEGIN
  SELECT array_agg(lower(x)) INTO w FROM (SELECT x FROM unnest(p_words) x WHERE length(x) BETWEEN 2 AND 40 LIMIT 8) y;
  IF w IS NULL THEN RETURN '{"files": [], "parcels": [], "suggestions": [], "questions": [], "inbox": []}'; END IF;
  SELECT jsonb_build_object(
    'files', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'title', f.name, 'department', f.department, 'where', wf._ws_department_name(f.company, f.department)) ORDER BY f.added_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_files x WHERE x.company = me.company AND x.state = 'active' AND wf._ws_in_department(me, x.department)
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.name)) > 0) ORDER BY x.added_at DESC LIMIT 10) f),
    'parcels', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'department', NULL,
                 'where', wf._ws_department_name(p.company, p.from_department) || ' to ' || wf._ws_department_name(p.company, p.to_department)) ORDER BY p.sent_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_parcels x WHERE x.company = me.company
               AND (wf._ws_in_department(me, x.from_department) OR (x.status <> 'withdrawn' AND wf._ws_in_department(me, x.to_department)))
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.title)) > 0) ORDER BY x.sent_at DESC LIMIT 10) p),
    'suggestions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'title', s.new_name, 'department', NULL, 'where', wf._ws_department_name(s.company, s.target)) ORDER BY s.created_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_suggestions x WHERE x.company = me.company AND COALESCE(x.only_for = me.id, wf._ws_in_department(me, x.department)) AND x.state = 'waiting'
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.new_name)) > 0) ORDER BY x.created_at DESC LIMIT 10) s),
    'questions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q.id, 'title', q.name, 'department', NULL, 'where', wf._ws_department_name(q.company, q.department)) ORDER BY q.created_at DESC), '[]')
       FROM (SELECT x.*, i.name FROM wf.ws_questions x JOIN wf.ws_inbox_items i ON i.id = x.item_id WHERE x.company = me.company AND x.state = 'open' AND x.released_at IS NOT NULL
               AND COALESCE(x.only_for = me.id, wf._ws_in_department(me, x.department))
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(i.name || ' ' || x.text)) > 0) ORDER BY x.created_at DESC LIMIT 10) q),
    'inbox', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.name, 'department', NULL, 'where', 'your Inbox') ORDER BY i.added_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_inbox_items x WHERE x.company = me.company AND x.owner = me.id AND x.state = 'waiting'
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.name)) > 0) ORDER BY x.added_at DESC LIMIT 10) i))
    INTO v_out;
  FOR d IN SELECT DISTINCT x->>'department' AS slug FROM jsonb_array_elements(v_out->'files') x LOOP
    PERFORM wf._ws_note_admin_view(me, d.slug);
  END LOOP;
  RETURN v_out;
END $$;

-- ---- agent functions: everything comes from the job ----
CREATE FUNCTION wf._wa_job(p_job uuid, p_fence bigint) RETURNS wf.ws_agent_jobs
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs;
BEGIN
  -- The company first, as every writer does, then the job.
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_agent_jobs x WHERE x.id = p_job) FOR NO KEY UPDATE;
  SELECT * INTO j FROM wf.ws_agent_jobs x WHERE x.id = p_job FOR UPDATE;
  IF j.id IS NULL OR j.state <> 'running' OR j.fence IS DISTINCT FROM p_fence OR j.lease_until <= clock_timestamp() THEN
    RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF182';
  END IF;
  RETURN j;
END $$;

-- Takes the oldest job that waits, or whose worker stopped. After three tries it fails.
CREATE FUNCTION wf.wa_job_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs; i wf.ws_inbox_items; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  UPDATE wf.ws_agent_jobs SET state = 'failed', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x WHERE x.state = 'running' AND x.lease_until <= clock_timestamp() AND x.attempts >= 3 FOR UPDATE SKIP LOCKED);
  -- A disabled person or company: their files wait, unread.
  UPDATE wf.ws_agent_jobs SET state = 'cancelled', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x JOIN wf.ws_inbox_items t ON t.id = x.item_id
                  JOIN wf.ws_users u ON u.id = t.owner JOIN wf.ws_companies c ON c.project_id = x.company
                 WHERE x.state = 'queued' AND (u.status = 'disabled' OR c.disabled_at IS NOT NULL) FOR UPDATE OF x SKIP LOCKED);
  SELECT * INTO j FROM wf.ws_agent_jobs x
   WHERE x.state = 'queued' OR (x.state = 'running' AND x.lease_until <= clock_timestamp())
   ORDER BY x.created_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_agent_jobs SET state = 'running', fence = nextval('wf.ws_agent_fence_seq'), worker = left(p_worker, 200),
         lease_until = clock_timestamp() + make_interval(secs => v_secs), attempts = attempts + 1
   WHERE id = j.id RETURNING * INTO j;
  SELECT * INTO i FROM wf.ws_inbox_items t WHERE t.id = j.item_id;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'agent', j.agent, 'company', j.company, 'name', j.safe_name, 'kind', i.kind,
    'unreadable', j.unreadable, 'holding', i.department, 'chosen', i.chosen, 'answer', j.answer, 'result', j.result,
    'departments', (SELECT jsonb_agg(d.slug ORDER BY d.position) FROM wf.ws_departments d WHERE d.company = j.company),
    'own', (SELECT COALESCE(jsonb_agg(d.slug ORDER BY d.position), '[]') FROM wf.ws_departments d, wf.ws_users u
             WHERE d.company = j.company AND u.id = i.owner
               AND CASE WHEN i.chosen THEN d.slug = i.department ELSE wf._ws_in_department(u, d.slug) END));
END $$;

CREATE FUNCTION wf.wa_job_text(p_job uuid, p_fence bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  RETURN (wf._wa_job(p_job, p_fence)).masked_text;
END $$;

-- The job ends with a suggestion. The database decides its kind from the target: the
-- person's own department is filed, any other is sent by Courier. With a standing
-- permission, a sure filing with nothing missing is done at once.
CREATE FUNCTION wf.wa_job_suggest(p_job uuid, p_fence bigint, p_target text, p_name text, p_why text, p_sureness text, p_missing text[],
  p_version text, p_model text, p_cost numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs := wf._wa_job(p_job, p_fence); i wf.ws_inbox_items; u wf.ws_users; s wf.ws_suggestions;
        v_own boolean; v_from text; v_name text; v_missing text[]; v_auto boolean := false;
BEGIN
  SELECT * INTO i FROM wf.ws_inbox_items t WHERE t.id = j.item_id;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = i.owner;
  IF i.state <> 'waiting' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF182'; END IF;
  IF NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = j.company AND d.slug = p_target) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  v_name := wf._ws_file_name(p_name);
  IF NOT wf._ws_file_ending_ok(v_name, i.kind) THEN RAISE EXCEPTION 'the name must end like its kind' USING ERRCODE = 'WF163'; END IF;
  SELECT COALESCE(array_agg(wf._ws_agent_text(m, 60)), '{}') INTO v_missing FROM unnest(COALESCE(p_missing, '{}')) m;
  v_own := CASE WHEN i.chosen THEN p_target = i.department ELSE wf._ws_in_department(u, p_target) END;
  v_from := CASE WHEN v_own THEN p_target WHEN i.chosen THEN i.department
                 ELSE COALESCE((SELECT d.slug FROM wf.ws_departments d WHERE d.company = j.company AND wf._ws_member_of(u.id, d.slug) ORDER BY d.position LIMIT 1), i.department) END;
  UPDATE wf.ws_suggestions SET state = 'expired' WHERE item_id = i.id AND state = 'waiting';
  INSERT INTO wf.ws_suggestions (company, department, only_for, agent, kind, job_id, item_id, target, new_name, why, sureness, missing)
  VALUES (j.company, v_from, i.owner, j.agent, CASE WHEN v_own THEN 'file_place' ELSE 'file_send_by_courier' END, j.id, i.id,
          p_target, v_name, wf._ws_agent_text(p_why, 400), p_sureness, v_missing)
  RETURNING * INTO s;
  UPDATE wf.ws_agent_jobs SET state = 'done', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp(),
         version = p_version, model = p_model, cost_usd = COALESCE(p_cost, 0) WHERE id = j.id;
  PERFORM wf._ws_audit('workspace_suggestion_made', j.company, jsonb_build_object('suggestion', s.id, 'job', j.id, 'agent', j.agent));
  -- The permission is read here, under the company's lock: one withdrawn a moment ago is gone.
  IF s.kind = 'file_place' AND s.sureness = 'sure' AND cardinality(v_missing) = 0 AND u.status = 'active'
     AND wf._ws_member_of(u.id, p_target)
     AND EXISTS (SELECT 1 FROM wf.ws_agent_permissions p WHERE p.company = j.company AND p.department = p_target AND p.agent = j.agent
                   AND p.kind = s.kind AND p.withdrawn_at IS NULL) THEN
    BEGIN
      PERFORM wf._ws_suggestion_apply(u, s, 'done', true);
      v_auto := true;
    EXCEPTION WHEN OTHERS THEN
      v_auto := false;  -- it stays in the Inbox with the suggestion waiting
    END;
    IF v_auto THEN
      PERFORM wf._ws_parcel_notice(u.id, 'agent_filed', 'The ' || wf._ws_agent_name(j.agent) || ' filed a file of yours into '
        || wf._ws_department_name(j.company, p_target) || ' without asking, as your admin allows. You can undo it under Suggestions.');
    END IF;
  END IF;
  RETURN jsonb_build_object('suggestion', s.id, 'automatic', v_auto);
END $$;

-- The job ends waiting for a person's answer. The same question is asked once.
CREATE FUNCTION wf.wa_job_ask(p_job uuid, p_fence bigint, p_text text, p_options text[], p_usefulness integer, p_result jsonb,
  p_version text, p_model text, p_cost numeric) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs := wf._wa_job(p_job, p_fence); i wf.ws_inbox_items; v_text text; v_print text; v_id uuid;
BEGIN
  SELECT * INTO i FROM wf.ws_inbox_items t WHERE t.id = j.item_id;
  IF i.state <> 'waiting' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF182'; END IF;
  v_text := wf._ws_agent_text(p_text, 300);
  IF NOT wf._ws_question_ok(v_text) THEN RAISE EXCEPTION 'a question may not ask for that' USING ERRCODE = 'WF184'; END IF;
  IF p_options IS NULL OR cardinality(p_options) NOT BETWEEN 1 AND 3
     OR EXISTS (SELECT 1 FROM unnest(p_options) o WHERE NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = j.company AND d.slug = o)) THEN
    RAISE EXCEPTION 'the answers are not well formed' USING ERRCODE = 'WF153';
  END IF;
  v_print := encode(sha256(convert_to(v_text || '|' || array_to_string(p_options, ',') || '|' || (SELECT b.sha256 FROM wf.ws_blobs b WHERE b.id = i.blob_id), 'UTF8')), 'hex');
  SELECT q.id INTO v_id FROM wf.ws_questions q WHERE q.company = j.company AND q.department = j.department AND q.only_for = i.owner AND q.fingerprint = v_print AND q.state = 'open';
  IF v_id IS NULL THEN
    INSERT INTO wf.ws_questions (company, department, only_for, agent, item_id, text, options, usefulness, fingerprint)
    VALUES (j.company, j.department, i.owner, j.agent, i.id, v_text, p_options, p_usefulness, v_print) RETURNING id INTO v_id;
  END IF;
  INSERT INTO wf.ws_question_jobs (question_id, job_id) VALUES (v_id, j.id)
    ON CONFLICT (job_id) DO UPDATE SET question_id = EXCLUDED.question_id;
  UPDATE wf.ws_agent_jobs SET state = 'asked', masked_text = NULL, lease_until = NULL, result = p_result, version = p_version, model = p_model,
         cost_usd = COALESCE(p_cost, 0) WHERE id = j.id;
  PERFORM wf._ws_questions_release(j.company, j.department);
  PERFORM wf._ws_audit('workspace_question_asked', j.company, jsonb_build_object('question', v_id, 'job', j.id, 'agent', j.agent));
  RETURN v_id;
END $$;

-- Something went wrong: try again later, or give up. The file stays in the Inbox.
CREATE FUNCTION wf.wa_job_fail(p_job uuid, p_fence bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs := wf._wa_job(p_job, p_fence); v_state text;
BEGIN
  v_state := CASE WHEN j.attempts >= 3 THEN 'failed' ELSE 'queued' END;
  UPDATE wf.ws_agent_jobs SET state = v_state, lease_until = NULL, masked_text = CASE WHEN v_state = 'queued' THEN masked_text END,
         finished_at = CASE WHEN v_state = 'failed' THEN clock_timestamp() END WHERE id = j.id;
  RETURN v_state;
END $$;

-- A file the Sorter files is a new file for its department too (0040).
CREATE OR REPLACE FUNCTION wf._ws_file_arrived(c wf.ws_file_changes) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((c).after ? 'department' AND ((c).action IN ('added', 'duplicated', 'received', 'sorted') OR (c).after->>'department' IS DISTINCT FROM (c).before->>'department'), false)
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND (p.proname ~ '^(_?wa_|ws_inbox|ws_suggestion|ws_question|ws_agent_|ws_guide_|_ws_(agent|question|member_of|item|suggestion))'
                  OR p.proname = 'workspace_inbox_undone_guard') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wa_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_agent', f.sig);
    END IF;
  END LOOP;
END $$;
