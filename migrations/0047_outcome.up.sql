-- 0047: the Outcome department and its carrier, Dash (ADR-0055).
--   * A 14th department, 'outcome', for every company. It holds no files, parcels or
--     Inbox items, and being in it gives no right to anything.
--   * Makers (the four built domains, and "Ask for work") leave an ERRAND when a piece
--     of work is finished. Errands name the finished row; they carry no copy of it.
--   * Dash (role wf_carrier) claims an errand and asks the database to deliver it. It
--     passes no content: the database reads the maker's row itself, checks that it is
--     complete, and copies it into wf.ws_results with a receipt, in ONE transaction.
--     errand -> result and errand -> receipt are UNIQUE, so a result arrives once.
--   * A result keeps the department it came from. A person sees it only if they may
--     open that department (and, when admins_only, are a company admin).
--   * When the maker's source is deleted (retention, erasure) the copy is wiped too.
--   * Companies are closed to the app's owner unless created as the owner's own test
--     company, which cannot be decided later.
--   * New error codes:
--       WF250  this errand is not yours any more
--       WF251  the work is not complete
--       WF252  that is not possible for this result as it stands
--       WF253  this cannot be undone
--       WF254  too many requests are open for that department
--       WF255  receipts and result history are append-only
--       WF256  the finished work is not well formed
--       WF257  a company cannot become a test company once it has people
--       WF258  nothing is kept in the Outcome department itself
--       WF259  that request is not open
-- Rollback: the matching down file. It drops every result, its history, the requests
-- and the schedules. Files saved from a result stay. The role wf_carrier is not dropped.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wf_carrier') THEN
    BEGIN
      CREATE ROLE wf_carrier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;
END $$;
GRANT USAGE ON SCHEMA wf TO wf_carrier;

-- ---- the department ----
INSERT INTO wf.ws_departments (company, slug, name, position)
SELECT c.project_id, 'outcome', 'Outcome', 14 FROM wf.ws_companies c ON CONFLICT DO NOTHING;

CREATE FUNCTION wf.workspace_outcome_nothing_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF 'outcome' = ANY (ARRAY[to_jsonb(NEW)->>'department', to_jsonb(NEW)->>'from_department', to_jsonb(NEW)->>'to_department', to_jsonb(NEW)->>'target']) THEN
    RAISE EXCEPTION 'nothing is kept in the Outcome department itself' USING ERRCODE = 'WF258';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outcome_no_files BEFORE INSERT OR UPDATE ON wf.ws_files FOR EACH ROW EXECUTE FUNCTION wf.workspace_outcome_nothing_kept();
CREATE TRIGGER outcome_no_parcels BEFORE INSERT ON wf.ws_parcels FOR EACH ROW EXECUTE FUNCTION wf.workspace_outcome_nothing_kept();
CREATE TRIGGER outcome_no_inbox BEFORE INSERT ON wf.ws_inbox_items FOR EACH ROW EXECUTE FUNCTION wf.workspace_outcome_nothing_kept();
CREATE TRIGGER outcome_no_suggestions BEFORE INSERT ON wf.ws_suggestions FOR EACH ROW EXECUTE FUNCTION wf.workspace_outcome_nothing_kept();

-- New companies get it with the others (0036's function, with one department added).
CREATE OR REPLACE FUNCTION wf.ws_owner_create_company(p_operator text, p_company text, p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF COALESCE(p_company ~ '^[a-z][a-z0-9-]{1,40}$', false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a company id is 2 to 41 characters: a lower-case letter, then letters, digits or hyphens' USING ERRCODE = 'WF153';
  END IF;
  INSERT INTO wf.ws_companies (project_id, name, created_by) VALUES (p_company, wf._ws_name(p_name), p_operator) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'that company already exists' USING ERRCODE = 'WF154'; END IF;
  INSERT INTO wf.ws_departments (company, slug, name, position)
  SELECT p_company, d.slug, d.name, d.position FROM (VALUES
    ('hr', 'HR', 1), ('finance', 'Finance', 2), ('sales', 'Sales', 3), ('customer_support', 'Customer support', 4), ('legal', 'Legal/Compliance', 5),
    ('it', 'IT', 6), ('procurement', 'Procurement', 7), ('marketing', 'Marketing', 8), ('invoices', 'Invoices', 9), ('reports', 'Reports', 10),
    ('front_desk', 'Front desk', 11), ('inventory', 'Inventory', 12), ('operations', 'Operations', 13), ('outcome', 'Outcome', 14)) AS d(slug, name, position);
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'company_created', NULL);
  PERFORM wf._ws_audit('workspace_company_created', p_company, jsonb_build_object('operator', p_operator));
END $$;

-- Where a department of mine can send: every other department, but not Outcome.
CREATE OR REPLACE FUNCTION wf.ws_parcel_targets(p_token_hash text, p_from text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_from);
  RETURN jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name),
    'targets', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', x.slug, 'name', x.name) ORDER BY x.position), '[]')
                  FROM wf.ws_departments x WHERE x.company = me.company AND x.slug <> d.slug AND x.slug <> 'outcome'));
END $$;

-- ---- the owner's own test companies ----
ALTER TABLE wf.ws_companies ADD COLUMN own_test boolean NOT NULL DEFAULT false;
CREATE FUNCTION wf.workspace_own_test_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NEW.own_test AND NOT OLD.own_test AND EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = OLD.project_id) THEN
    RAISE EXCEPTION 'a company cannot become a test company once it has people' USING ERRCODE = 'WF257';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_own_test_guard BEFORE UPDATE OF own_test ON wf.ws_companies FOR EACH ROW EXECUTE FUNCTION wf.workspace_own_test_guard();

CREATE FUNCTION wf.ws_owner_create_test_company(p_operator text, p_company text, p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf.ws_owner_create_company(p_operator, p_company, p_name);
  UPDATE wf.ws_companies SET own_test = true WHERE project_id = p_company;
  PERFORM wf._ws_audit('workspace_test_company', p_company, jsonb_build_object('operator', p_operator));
END $$;

-- The companies whose business the app's owner does not see.
CREATE FUNCTION wf.owner_closed_companies() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(array_agg(c.project_id ORDER BY c.project_id), '{}') FROM wf.ws_companies c WHERE NOT c.own_test
$$;

-- ---- tables ----
CREATE TABLE wf.ws_errands (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL REFERENCES wf.ws_companies (project_id),
  maker        text NOT NULL CHECK (maker IN ('diagnosis', 'sales', 'shop_reports', 'front_desk', 'ask')),
  ref          text NOT NULL CHECK (length(ref) BETWEEN 1 AND 300),
  department   text NOT NULL,
  state        text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'carrying', 'delivered', 'returned', 'withdrawn')),
  fence        bigint,
  worker       text CHECK (length(worker) <= 200),
  lease_until  timestamptz,
  attempts     integer NOT NULL DEFAULT 0,
  missing      text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at  timestamptz,
  UNIQUE (company, maker, ref),
  CHECK ((state = 'carrying') = (lease_until IS NOT NULL))
);
CREATE INDEX ws_errands_waiting ON wf.ws_errands (created_at) WHERE state IN ('waiting', 'carrying');
CREATE SEQUENCE wf.ws_errand_fence_seq;

CREATE TABLE wf.ws_results (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL REFERENCES wf.ws_companies (project_id),
  department   text NOT NULL CHECK (department <> 'outcome'),
  errand_id    uuid NOT NULL UNIQUE REFERENCES wf.ws_errands (id),
  admins_only  boolean NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('report', 'list', 'text')),
  title        text NOT NULL,
  answer       text NOT NULL,
  saving       text NOT NULL,
  next_step    text NOT NULL,
  sources      jsonb NOT NULL,
  sections     jsonb NOT NULL,
  tbl          jsonb,
  agent        text NOT NULL,
  level        text NOT NULL CHECK (level IN ('entry', 'mid', 'senior')),
  made_at      timestamptz NOT NULL,
  arrived_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'not_right')),
  edited       jsonb, -- what a person changed, beside the original
  decided_by   uuid,
  decided_at   timestamptz,
  removed_at   timestamptz,
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (decided_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_results_list ON wf.ws_results (company, arrived_at DESC, id DESC);

CREATE TABLE wf.ws_receipts (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  errand_id  uuid NOT NULL UNIQUE REFERENCES wf.ws_errands (id),
  result_id  uuid NOT NULL UNIQUE REFERENCES wf.ws_results (id),
  carrier    text NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION wf.workspace_result_receipts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'receipts are append-only' USING ERRCODE = 'WF255';
END $$;
CREATE TRIGGER ws_receipts_append_only BEFORE UPDATE OR DELETE ON wf.ws_receipts FOR EACH ROW EXECUTE FUNCTION wf.workspace_result_receipts_guard();

CREATE TABLE wf.ws_result_changes (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  result_id  uuid NOT NULL REFERENCES wf.ws_results (id),
  who        uuid NOT NULL,
  action     text NOT NULL CHECK (action IN ('accepted', 'changed', 'not_right', 'asked', 'saved', 'sent', 'undo')),
  note       text CHECK (length(note) <= 2000),
  before     jsonb,
  after      jsonb,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  undoes     bigint REFERENCES wf.ws_result_changes (id),
  undone_by  bigint REFERENCES wf.ws_result_changes (id)
);
CREATE INDEX ws_result_changes_result ON wf.ws_result_changes (result_id, id);
-- A row is never removed. It may be marked undone, or blanked when its result's source was deleted.
CREATE FUNCTION wf.workspace_result_changes_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE k text[] := ARRAY['undone_by', 'note', 'before', 'after'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'result history is append-only' USING ERRCODE = 'WF255'; END IF;
  IF to_jsonb(NEW) - k IS DISTINCT FROM to_jsonb(OLD) - k
     OR (OLD.undone_by IS NOT NULL AND NEW.undone_by IS DISTINCT FROM OLD.undone_by)
     OR (NEW.note IS DISTINCT FROM OLD.note AND NEW.note IS NOT NULL)
     OR (NEW.before IS DISTINCT FROM OLD.before AND NEW.before IS NOT NULL)
     OR (NEW.after IS DISTINCT FROM OLD.after AND NEW.after IS NOT NULL) THEN
    RAISE EXCEPTION 'result history is append-only' USING ERRCODE = 'WF255';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_result_changes_guard BEFORE UPDATE OR DELETE ON wf.ws_result_changes FOR EACH ROW EXECUTE FUNCTION wf.workspace_result_changes_guard();

-- "Not right" and changes, kept for the maker's department and the company's Trainer.
CREATE TABLE wf.ws_result_lessons (
  change_id   bigint PRIMARY KEY REFERENCES wf.ws_result_changes (id),
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  department  text NOT NULL,
  maker       text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('not_right', 'changed')),
  withdrawn   boolean NOT NULL DEFAULT false
);

CREATE TABLE wf.ws_schedules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company     text NOT NULL,
  department  text NOT NULL CHECK (department <> 'outcome'),
  question    text NOT NULL CHECK (length(question) BETWEEN 1 AND 2000),
  every       text NOT NULL CHECK (every IN ('week', 'month')),
  day         integer NOT NULL,
  made_by     uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at    timestamptz,
  CHECK (CASE every WHEN 'week' THEN day BETWEEN 1 AND 7 ELSE day BETWEEN 1 AND 28 END),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (made_by, company) REFERENCES wf.ws_users (id, company)
);

CREATE TABLE wf.ws_asks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company       text NOT NULL,
  department    text NOT NULL CHECK (department <> 'outcome'),
  asked_by      uuid NOT NULL,
  question      text NOT NULL CHECK (length(question) BETWEEN 1 AND 2000),
  about_result  uuid REFERENCES wf.ws_results (id),
  schedule_id   uuid REFERENCES wf.ws_schedules (id),
  period        text,
  state         text NOT NULL DEFAULT 'asked' CHECK (state IN ('asked', 'working', 'done', 'cancelled')),
  fence         bigint,
  worker        text CHECK (length(worker) <= 200),
  lease_until   timestamptz,
  returns       integer NOT NULL DEFAULT 0,
  work          jsonb CHECK (pg_column_size(work) <= 262144),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (schedule_id, period),
  CHECK ((state = 'working') = (lease_until IS NOT NULL)),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (asked_by, company) REFERENCES wf.ws_users (id, company)
);

-- The Front Desk keeps nothing in the database, so its weekly summary is left here to be carried.
CREATE TABLE wf.ws_frontdesk_reports (
  company  text NOT NULL,
  week     text NOT NULL CHECK (week ~ '^\d{4}-\d{2}-\d{2}$'),
  summary  jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object' AND pg_column_size(summary) <= 65536),
  made_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company, week)
);

-- ---- notices about results: they carry their department, so they vanish with the right to it ----
ALTER TABLE wf.ws_notices DROP CONSTRAINT ws_notices_files,
  ADD CONSTRAINT ws_notices_files CHECK (
    CASE WHEN kind = 'files_new' THEN department IS NOT NULL AND from_change IS NOT NULL
         WHEN kind LIKE 'result\_%' THEN department IS NOT NULL AND from_change IS NULL
         ELSE department IS NULL AND from_change IS NULL END);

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

-- One waiting notice says it, however many results arrive. Never a title.
CREATE FUNCTION wf._rs_notice(p_user uuid, p_department text, p_kind text, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p_user;
  IF u.id IS NULL OR u.status = 'disabled' OR NOT wf._ws_in_department(u, p_department) THEN RETURN; END IF;
  INSERT INTO wf.ws_notices (company, user_id, kind, body, department)
  SELECT u.company, u.id, p_kind, p_body, p_department
   WHERE NOT EXISTS (SELECT 1 FROM wf.ws_notices n WHERE n.user_id = u.id AND n.kind = p_kind AND n.department = p_department AND n.body = p_body AND n.dismissed_at IS NULL);
END $$;
-- The members of a department; its admins when it has none or when only admins may see.
CREATE FUNCTION wf._rs_tell(p_company text, p_department text, p_admins_only boolean, p_kind text, p_body text, p_also uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u record; v_members boolean;
BEGIN
  v_members := NOT p_admins_only AND EXISTS (SELECT 1 FROM wf.ws_memberships m JOIN wf.ws_users x ON x.id = m.user_id
                                              WHERE m.company = p_company AND m.department = p_department AND x.status <> 'disabled');
  FOR u IN SELECT x.id FROM wf.ws_users x WHERE x.company = p_company AND x.status <> 'disabled'
      AND ((x.id = p_also AND (x.is_admin OR NOT p_admins_only))
           OR CASE WHEN v_members THEN EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = x.id AND m.department = p_department) ELSE x.is_admin END)
  LOOP
    PERFORM wf._rs_notice(u.id, p_department, CASE WHEN p_admins_only THEN 'result_restricted' ELSE p_kind END, p_body);
  END LOOP;
END $$;

-- ---- leaving errands ----
CREATE FUNCTION wf._rs_hand(p_company text, p_maker text, p_ref text, p_department text) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.ws_errands (company, maker, ref, department)
  SELECT c.project_id, p_maker, p_ref, p_department FROM wf.ws_companies c WHERE c.project_id = p_company
  ON CONFLICT (company, maker, ref) DO NOTHING
$$;

CREATE FUNCTION wf.outcome_from_diagnosis() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._rs_hand(NEW.project_id, 'diagnosis', NEW.id::text, 'finance');
  RETURN NEW;
END $$;
CREATE FUNCTION wf.outcome_from_sales() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._rs_hand(NEW.project_id, 'sales', NEW.id::text, 'sales');
  RETURN NEW;
END $$;
CREATE FUNCTION wf.outcome_from_shop() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._rs_hand(NEW.project_id, 'shop_reports', NEW.key || '#' || NEW.version, 'reports');
  RETURN NEW;
END $$;
CREATE TRIGGER outcome_from_diagnosis AFTER INSERT ON wf.diag_reports FOR EACH ROW EXECUTE FUNCTION wf.outcome_from_diagnosis();
CREATE TRIGGER outcome_from_sales AFTER INSERT ON wf.sales_drafts FOR EACH ROW EXECUTE FUNCTION wf.outcome_from_sales();
CREATE TRIGGER outcome_from_shop AFTER INSERT ON wf.project_documents FOR EACH ROW WHEN (NEW.kind = 'report') EXECUTE FUNCTION wf.outcome_from_shop();

-- The Front Desk hands its week over. Handing the same week again changes nothing,
-- unless Dash sent it back: then the new summary replaces it and is carried.
CREATE FUNCTION wf.frontdesk_hand(p_company text, p_week text, p_summary jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = p_company) THEN RETURN 'no company'; END IF;
  SELECT * INTO e FROM wf.ws_errands x WHERE x.company = p_company AND x.maker = 'front_desk' AND x.ref = p_week FOR UPDATE;
  IF e.id IS NOT NULL AND e.state <> 'returned' THEN RETURN e.state; END IF;
  INSERT INTO wf.ws_frontdesk_reports (company, week, summary) VALUES (p_company, p_week, p_summary)
  ON CONFLICT (company, week) DO UPDATE SET summary = EXCLUDED.summary, made_at = clock_timestamp();
  PERFORM wf._rs_hand(p_company, 'front_desk', p_week, 'front_desk');
  UPDATE wf.ws_errands SET state = 'waiting', missing = '{}', finished_at = NULL WHERE company = p_company AND maker = 'front_desk' AND ref = p_week AND state = 'returned';
  RETURN 'waiting';
END $$;

-- What was finished before this migration, or before the company had a site.
CREATE FUNCTION wf._rs_collect(p_company text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._rs_hand(p_company, 'diagnosis', r.id::text, 'finance') FROM wf.diag_reports r WHERE r.project_id = p_company ORDER BY r.version;
  PERFORM wf._rs_hand(p_company, 'sales', d.id::text, 'sales') FROM wf.sales_drafts d WHERE d.project_id = p_company ORDER BY d.created_at;
  PERFORM wf._rs_hand(p_company, 'shop_reports', p.key || '#' || p.version, 'reports') FROM wf.project_documents p WHERE p.project_id = p_company AND p.kind = 'report' ORDER BY p.created_at;
END $$;
CREATE FUNCTION wf.workspace_outcome_company() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._rs_collect(NEW.project_id);
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_outcome_company AFTER INSERT ON wf.ws_companies FOR EACH ROW EXECUTE FUNCTION wf.workspace_outcome_company();
SELECT wf._rs_collect(c.project_id) FROM wf.ws_companies c;

-- ---- when the source is deleted ----
CREATE FUNCTION wf._rs_wipe(p_company text, p_maker text, p_ref text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands; v_result uuid;
BEGIN
  SELECT * INTO e FROM wf.ws_errands x WHERE x.company = p_company AND x.maker = p_maker AND x.ref = p_ref FOR UPDATE;
  IF e.id IS NULL THEN RETURN; END IF;
  UPDATE wf.ws_errands SET state = 'withdrawn', lease_until = NULL, finished_at = clock_timestamp() WHERE id = e.id;
  UPDATE wf.ws_results SET title = '', answer = '', saving = '', next_step = '', sources = '[]', sections = '[]', tbl = NULL, edited = NULL, removed_at = clock_timestamp()
   WHERE errand_id = e.id RETURNING id INTO v_result;
  UPDATE wf.ws_result_changes SET note = NULL, before = NULL, after = NULL WHERE result_id = v_result;
  -- A question about it, and any answer that has arrived, may quote it: they go too.
  PERFORM wf._rs_wipe(p_company, 'ask', a.id::text || '/' || a.returns) FROM wf.ws_asks a WHERE a.company = p_company AND a.about_result = v_result;
  UPDATE wf.ws_asks SET question = '[removed]', work = NULL WHERE about_result = v_result;
END $$;
CREATE FUNCTION wf.outcome_source_deleted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._rs_wipe(OLD.project_id, TG_ARGV[0], OLD.id::text);
  RETURN OLD;
END $$;
CREATE TRIGGER outcome_diagnosis_deleted AFTER DELETE ON wf.diag_reports FOR EACH ROW EXECUTE FUNCTION wf.outcome_source_deleted('diagnosis');
CREATE TRIGGER outcome_sales_deleted AFTER DELETE ON wf.sales_drafts FOR EACH ROW EXECUTE FUNCTION wf.outcome_source_deleted('sales');

-- ---- what a finished piece of work says, read from the maker's own row ----
CREATE FUNCTION wf._rs_clip(p text, n integer) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN length(t) > n THEN rtrim(left(t, n - 3)) || '...' ELSE t END FROM (SELECT btrim(regexp_replace(COALESCE(p, ''), '\s+', ' ', 'g')) AS t) x
$$;
CREATE FUNCTION wf._rs_list(p jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]' END
$$;
-- Rupees from paise, grouped the Indian way.
CREATE FUNCTION wf._rs_inr(p_paise numeric) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r text := trunc(abs(p_paise) / 100)::text; part integer := (abs(p_paise) % 100)::integer;
BEGIN
  IF length(r) > 3 THEN
    r := reverse(regexp_replace(reverse(left(r, length(r) - 3)), '(\d\d)(?=\d)', '\1,', 'g')) || ',' || right(r, 3);
  END IF;
  RETURN CASE WHEN p_paise < 0 THEN '-' ELSE '' END || '₹' || r || CASE WHEN part > 0 THEN '.' || lpad(part::text, 2, '0') ELSE '' END;
END $$;
CREATE FUNCTION wf._rs_when(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE p WHEN 'one_off' THEN 'once' WHEN 'monthly' THEN 'a month' WHEN 'yearly' THEN 'a year' ELSE COALESCE(replace(p, '_', ' '), '') END
$$;

CREATE FUNCTION wf._rs_diagnosis(e wf.ws_errands) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.diag_reports; report jsonb; sources jsonb; sections jsonb; tbl jsonb; v_value numeric; v_period text; v_next text; v_failed integer; v_restricted boolean;
BEGIN
  SELECT * INTO r FROM wf.diag_reports x WHERE x.id::text = e.ref AND x.project_id = e.company;
  IF r.id IS NULL THEN RETURN NULL; END IF;
  report := COALESCE(r.content->'report', '{}');
  -- Findings the verifier confirmed, not merged into another.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('label', wf._rs_clip(f.content->>'claim', 200), 'finding', f.id) ORDER BY f.created_at, f.id), '[]'),
         COALESCE(jsonb_agg(jsonb_build_array(wf._rs_clip(f.content->>'claim', 300), replace(f.verdict, '_', ' '),
           CASE WHEN jsonb_typeof(f.content->'impact'->'value') = 'number' THEN wf._rs_inr((f.content->'impact'->>'value')::numeric) || ' ' || wf._rs_when(f.content->'impact'->>'period') ELSE 'not known' END) ORDER BY f.created_at, f.id), '[]')
    INTO sources, tbl
    FROM (SELECT x.id, x.content, x.created_at, wf._diag_verdict(x.id) AS verdict FROM wf.diag_findings x
           WHERE x.project_id = e.company AND x.run_id = r.run_id AND wf._diag_merged_into(x.id) IS NULL) f
   WHERE f.verdict IN ('confirmed', 'conditional');
  sources := sources || (SELECT COALESCE(jsonb_agg(jsonb_build_object('label', 'File: ' || wf._rs_clip(x->>'name', 200))), '[]')
                           FROM jsonb_array_elements(wf._rs_list(r.content->'intake'->'files')) x WHERE COALESCE(x->>'name', '') <> '');
  -- The one largest confirmed amount. Findings are not added up: one rupee must not count twice.
  SELECT (x.content->'impact'->>'value')::numeric, x.content->'impact'->>'period' INTO v_value, v_period
    FROM wf.diag_findings x
   WHERE x.project_id = e.company AND x.run_id = r.run_id AND wf._diag_merged_into(x.id) IS NULL AND wf._diag_verdict(x.id) = 'confirmed'
     AND jsonb_typeof(x.content->'impact'->'value') = 'number' AND (x.content->'impact'->>'value')::numeric > 0
   ORDER BY 1 DESC LIMIT 1;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('heading', h.title, 'text', t.body) ORDER BY h.n), '[]') INTO sections
    FROM (VALUES (1, 'saw', 'What we saw'), (2, 'uncertain', 'What is uncertain'), (3, 'checkNext', 'What to check next'), (4, 'tryNext', 'What to try (suggestions: you decide)')) h(n, key, title),
    LATERAL (SELECT string_agg('- ' || (x->>'text'), E'\n') AS body FROM jsonb_array_elements(wf._rs_list(report->h.key)) x) t
   WHERE t.body IS NOT NULL;
  v_next := COALESCE(wf._rs_list(report->'tryNext')->0->>'text', wf._rs_list(report->'checkNext')->0->>'text');
  SELECT count(*) INTO v_failed FROM jsonb_array_elements(wf._rs_list(r.checks)) x WHERE x->'ok' IS DISTINCT FROM 'true'::jsonb;
  IF v_failed > 0 THEN sections := jsonb_build_array(jsonb_build_object('heading', 'Before you rely on this', 'text', v_failed || ' automatic check(s) failed on this report.')) || sections; END IF;
  -- The report mixes departments. Finance sees it only when every finding is about money
  -- and no file name speaks of people, pay or law; otherwise company admins only.
  v_restricted := EXISTS (SELECT 1 FROM wf.diag_findings x WHERE x.project_id = e.company AND x.run_id = r.run_id
                           AND (jsonb_array_length(wf._rs_list(x.content->'domains')) = 0
                                OR EXISTS (SELECT 1 FROM jsonb_array_elements(wf._rs_list(x.content->'domains')) d WHERE d #>> '{}' NOT IN ('finance', 'invoices', 'cash_flow'))))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(wf._rs_list(r.content->'intake'->'files')) x WHERE x->>'name' ~* '(salar|payroll|wage|pay.?slip|employee|staff|attendance|legal|contract|agreement)');
  RETURN jsonb_build_object('kind', 'report', 'title', wf._rs_clip(COALESCE(report->>'title', 'Business check-up'), 200), 'answer', wf._rs_clip(r.content->>'summary', 300),
    'saving', CASE WHEN v_value IS NULL THEN 'Cannot be said yet, because no confirmed finding carries an amount.'
      ELSE 'Largest confirmed finding: ' || wf._rs_inr(v_value) || ' ' || wf._rs_when(v_period) || ', worked out from your own records. The calculation is under Evidence. Findings are not added up.' END,
    'nextStep', wf._rs_clip(v_next, 500), 'sources', sources, 'sections', sections,
    'table', CASE WHEN jsonb_array_length(tbl) > 0 THEN jsonb_build_object('columns', jsonb_build_array('Finding', 'Verdict', 'Amount'), 'rows', tbl) END,
    'agent', 'Report writer (business check-up)', 'level', 'mid', 'madeAt', r.created_at, 'restricted', v_restricted);
END $$;

CREATE FUNCTION wf._rs_sales(e wf.ws_errands) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.sales_drafts; l wf.sales_leads; sources jsonb; v_failed integer; v_channel text;
BEGIN
  SELECT * INTO d FROM wf.sales_drafts x WHERE x.id::text = e.ref AND x.project_id = e.company;
  IF d.id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO l FROM wf.sales_leads x WHERE x.id = d.lead_id AND x.project_id = e.company;
  v_channel := CASE d.channel WHEN 'email' THEN 'email' WHEN 'whatsapp' THEN 'WhatsApp message' ELSE 'call script' END;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('label', wf._rs_clip(x->>'text', 200), 'detail', wf._rs_clip((x->'basis')::text, 1000))), '[]') INTO sources
    FROM jsonb_array_elements(wf._rs_list(d.claims)) x WHERE COALESCE(x->>'text', '') <> '';
  IF jsonb_array_length(sources) = 0 AND l.id IS NOT NULL THEN
    sources := jsonb_build_array(jsonb_build_object('label', 'Lead record: ' || l.business_name, 'detail', l.category || ', ' || l.city || ' (from ' || l.source || ')'));
  END IF;
  SELECT count(*) INTO v_failed FROM jsonb_array_elements(wf._rs_list(d.checks)) x WHERE x->'ok' IS DISTINCT FROM 'true'::jsonb;
  RETURN jsonb_build_object('kind', 'text', 'title', wf._rs_clip('Draft ' || v_channel || ' for ' || COALESCE(l.business_name, 'a lead'), 200),
    'answer', 'A ' || v_channel || ' to ' || wf._rs_clip(l.business_name, 100) || ', written for you to check. Nothing has been sent.',
    'saving', 'Cannot be said yet, because nothing has been sent or answered.',
    'nextStep', 'Read it, change what is wrong, then send it yourself.', 'sources', sources,
    'sections', CASE WHEN v_failed > 0 THEN jsonb_build_array(jsonb_build_object('heading', 'Before you rely on this', 'text', v_failed || ' automatic check(s) failed on this draft.')) ELSE '[]'::jsonb END
      || jsonb_build_array(jsonb_build_object('heading', 'Draft', 'text', d.body)),
    'table', NULL, 'agent', 'Outreach writer', 'level', 'entry', 'madeAt', d.created_at, 'restricted', false);
END $$;

CREATE FUNCTION wf._rs_shop(e wf.ws_errands) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.project_documents; report jsonb; sources jsonb; figures jsonb; sections jsonb; v_missing text;
BEGIN
  SELECT * INTO p FROM wf.project_documents x WHERE x.project_id = e.company AND x.kind = 'report' AND x.key || '#' || x.version = e.ref;
  IF p.project_id IS NULL THEN RETURN NULL; END IF;
  report := COALESCE(p.content->'report', '{}');
  SELECT COALESCE(jsonb_agg(jsonb_build_object('label', wf._rs_clip((x->>'display') || ' (' || (x->>'computation') || ', ' || (x->>'path') || ')', 200), 'detail', wf._rs_clip('Recomputed from your data by ' || (x->>'computation') || ' with ' || (x->'params')::text, 1000))), '[]'),
         COALESCE(jsonb_agg(jsonb_build_array(x->>'id', (x->>'computation') || ': ' || (x->>'path'), x->>'display')), '[]')
    INTO sources, figures FROM jsonb_array_elements(wf._rs_list(report->'claims')) x WHERE COALESCE(x->>'display', '') <> '';
  SELECT COALESCE(jsonb_agg(jsonb_build_object('heading', x->>'heading', 'text', x->>'body')), '[]') INTO sections FROM jsonb_array_elements(wf._rs_list(report->'sections')) x;
  SELECT string_agg('- ' || x, E'\n') INTO v_missing FROM jsonb_array_elements_text(wf._rs_list(report->'dataUnavailable')) x;
  IF v_missing IS NOT NULL THEN sections := sections || jsonb_build_array(jsonb_build_object('heading', 'Data that was not available', 'text', v_missing)); END IF;
  RETURN jsonb_build_object('kind', 'report', 'title', wf._rs_clip(report->>'title', 200), 'answer', wf._rs_clip(wf._rs_list(report->'sections')->0->>'body', 300),
    'saving', 'Cannot be said yet, because a report shows figures: no action and what it would save has been confirmed.',
    'nextStep', CASE WHEN v_missing IS NOT NULL THEN wf._rs_clip('Add the missing data: ' || (wf._rs_list(report->'dataUnavailable')->>0), 500) ELSE 'Read the report and say if a figure looks wrong.' END,
    'sources', sources, 'sections', sections,
    'table', CASE WHEN jsonb_array_length(figures) > 0 THEN jsonb_build_object('columns', jsonb_build_array('Mark', 'Figure', 'Value'), 'rows', figures) END,
    'agent', 'Shop report writer', 'level', 'mid', 'madeAt', p.created_at, 'restricted', false);
END $$;

CREATE FUNCTION wf._rs_front(e wf.ws_errands) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE f wf.ws_frontdesk_reports; s jsonb; reasons jsonb; v_notes text; v_advice text;
BEGIN
  SELECT * INTO f FROM wf.ws_frontdesk_reports x WHERE x.company = e.company AND x.week = e.ref;
  IF f.company IS NULL THEN RETURN NULL; END IF;
  s := f.summary;
  SELECT COALESCE(jsonb_agg(jsonb_build_array(replace(k, '_', ' '), v) ORDER BY k), '[]') INTO reasons
    FROM jsonb_each(CASE WHEN jsonb_typeof(s->'byReason') = 'object' THEN s->'byReason' ELSE '{}' END) x(k, v) WHERE v <> '0';
  SELECT string_agg('- ' || replace(x->>'reason', '_', ' ') || ': ' || (x->>'note'), E'\n') INTO v_notes FROM jsonb_array_elements(wf._rs_list(s->'examples')) x;
  SELECT string_agg('- ' || x, E'\n') INTO v_advice FROM jsonb_array_elements_text(wf._rs_list(s->'feedback')) x;
  RETURN jsonb_build_object('kind', 'list', 'title', 'Front desk: week of ' || f.week,
    'answer', CASE WHEN jsonb_typeof(s->'total') = 'number' THEN (s->>'total') || ' conversation(s) were passed to a person in the week of ' || f.week || '.' END,
    'saving', 'Cannot be said yet, because the minutes a reply takes by hand are not recorded.',
    'nextStep', wf._rs_clip(COALESCE(wf._rs_list(s->'feedback')->>0, 'Nothing needs doing for this week.'), 500),
    'sources', jsonb_build_array(jsonb_build_object('label', 'Handoff log, week of ' || f.week, 'detail', COALESCE(v_notes, 'No handoff in that week.'))),
    'sections', jsonb_build_array(jsonb_build_object('heading', 'What to do', 'text', COALESCE(v_advice, 'Nothing needs doing for this week.'))),
    'table', CASE WHEN jsonb_array_length(reasons) > 0 THEN jsonb_build_object('columns', jsonb_build_array('Reason', 'Times'), 'rows', reasons) END,
    'agent', 'Front desk responder', 'level', 'entry', 'madeAt', f.made_at, 'restricted', false);
END $$;

CREATE FUNCTION wf._rs_ask_work(e wf.ws_errands) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; w jsonb;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id::text || '/' || x.returns = e.ref AND x.company = e.company AND x.state = 'done';
  IF a.id IS NULL THEN RETURN NULL; END IF;
  w := a.work;
  RETURN jsonb_build_object('kind', CASE WHEN w->>'kind' IN ('report', 'list', 'text') THEN w->>'kind' ELSE 'report' END,
    'title', wf._rs_clip(w->>'title', 200), 'answer', wf._rs_clip(w->>'answer', 300), 'saving', wf._rs_clip(w->>'saving', 1000), 'nextStep', wf._rs_clip(w->>'nextStep', 500),
    'sources', (SELECT COALESCE(jsonb_agg(jsonb_build_object('label', wf._rs_clip(x->>'label', 200), 'detail', left(x->>'detail', 4000))), '[]')
                  FROM jsonb_array_elements(wf._rs_list(w->'sources')) x WHERE COALESCE(x->>'label', '') <> ''),
    'sections', (SELECT COALESCE(jsonb_agg(jsonb_build_object('heading', x->>'heading', 'text', x->>'text')), '[]')
                  FROM jsonb_array_elements(wf._rs_list(w->'sections')) x WHERE COALESCE(x->>'text', '') <> ''),
    'table', CASE WHEN jsonb_typeof(w->'table'->'columns') = 'array' AND jsonb_typeof(w->'table'->'rows') = 'array'
                   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(wf._rs_list(w->'table'->'rows')) x WHERE jsonb_typeof(x) <> 'array')
              THEN jsonb_build_object('columns', w->'table'->'columns', 'rows', w->'table'->'rows') END,
    'agent', wf._rs_clip(w->>'agent', 100), 'level', CASE WHEN w->>'level' IN ('entry', 'mid', 'senior') THEN w->>'level' ELSE 'entry' END,
    'madeAt', clock_timestamp(), 'restricted', false);
END $$;

CREATE FUNCTION wf._rs_payload(e wf.ws_errands) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE (e).maker WHEN 'diagnosis' THEN wf._rs_diagnosis(e) WHEN 'sales' THEN wf._rs_sales(e) WHEN 'shop_reports' THEN wf._rs_shop(e)
    WHEN 'front_desk' THEN wf._rs_front(e) ELSE wf._rs_ask_work(e) END
$$;
-- What a finished piece of work must have before it may arrive.
CREATE FUNCTION wf._rs_missing(p jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN COALESCE(p->>'title', '') = '' THEN 'a title' END,
    CASE WHEN COALESCE(p->>'answer', '') = '' THEN 'the answer' END,
    CASE WHEN jsonb_array_length(wf._rs_list(p->'sources')) = 0 THEN 'the sources' END,
    CASE WHEN COALESCE(p->>'saving', '') = '' THEN 'the saving line' END,
    CASE WHEN COALESCE(p->>'nextStep', '') = '' THEN 'the next step' END,
    CASE WHEN jsonb_array_length(wf._rs_list(p->'sections')) = 0 AND COALESCE(jsonb_typeof(p->'table'), 'null') = 'null' THEN 'the work itself' END,
    CASE WHEN COALESCE(p->>'agent', '') = '' THEN 'who made it' END], NULL)
$$;

-- ---- Dash, the carrier: it moves results, and can do nothing else ----
CREATE FUNCTION wf.wc_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 60), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  SELECT * INTO e FROM wf.ws_errands x
   WHERE (x.state = 'waiting' OR (x.state = 'carrying' AND x.lease_until <= clock_timestamp()))
     AND NOT wf._stopped(x.company)
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = x.company AND c.disabled_at IS NULL)
   ORDER BY x.created_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF e.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_errands SET state = 'carrying', fence = nextval('wf.ws_errand_fence_seq'), worker = left(p_worker, 200),
         lease_until = clock_timestamp() + make_interval(secs => v_secs), attempts = attempts + 1
   WHERE id = e.id RETURNING * INTO e;
  -- Ids only: the carrier never holds content.
  RETURN jsonb_build_object('errand', e.id, 'fence', e.fence, 'company', e.company, 'maker', e.maker);
END $$;

-- The company lock, then the errand: held by this claim, or already dealt with by it.
CREATE FUNCTION wf._rs_claimed(p_errand uuid, p_fence bigint) RETURNS wf.ws_errands
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands;
BEGIN
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_errands x WHERE x.id = p_errand) FOR NO KEY UPDATE;
  SELECT * INTO e FROM wf.ws_errands x WHERE x.id = p_errand FOR UPDATE;
  IF e.id IS NULL OR e.fence IS DISTINCT FROM p_fence THEN
    RAISE EXCEPTION 'this errand is not yours any more' USING ERRCODE = 'WF250';
  END IF;
  RETURN e;
END $$;

-- What is missing, or nothing. NULL: the maker's work is gone.
CREATE FUNCTION wf.wc_check(p_errand uuid, p_fence bigint) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands; p jsonb;
BEGIN
  e := wf._rs_claimed(p_errand, p_fence);
  IF e.state <> 'carrying' THEN RETURN '{}'; END IF;
  p := wf._rs_payload(e);
  RETURN CASE WHEN p IS NULL THEN NULL ELSE wf._rs_missing(p) END;
END $$;

CREATE FUNCTION wf.wc_deliver(p_errand uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands; p jsonb; v_missing text[]; v_result uuid; v_receipt bigint; v_restricted boolean; v_asker uuid;
BEGIN
  e := wf._rs_claimed(p_errand, p_fence);
  IF e.state = 'delivered' THEN
    RETURN (SELECT jsonb_build_object('state', 'delivered', 'result', r.result_id, 'receipt', r.id) FROM wf.ws_receipts r WHERE r.errand_id = e.id);
  END IF;
  IF e.state <> 'carrying' THEN RETURN jsonb_build_object('state', e.state); END IF;
  PERFORM wf._stop_guard(e.company);
  p := wf._rs_payload(e);
  IF p IS NULL THEN
    UPDATE wf.ws_errands SET state = 'withdrawn', lease_until = NULL, finished_at = clock_timestamp() WHERE id = e.id;
    RETURN jsonb_build_object('state', 'withdrawn');
  END IF;
  v_missing := wf._rs_missing(p);
  IF cardinality(v_missing) > 0 THEN RAISE EXCEPTION 'the work is not complete' USING ERRCODE = 'WF251'; END IF;
  v_restricted := COALESCE((p->>'restricted')::boolean, true);
  INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, tbl, agent, level, made_at)
  VALUES (e.company, e.department, e.id, v_restricted, p->>'kind', p->>'title', p->>'answer', p->>'saving', p->>'nextStep', p->'sources', p->'sections',
          NULLIF(p->'table', 'null'::jsonb), p->>'agent', p->>'level', (p->>'madeAt')::timestamptz)
  RETURNING id INTO v_result;
  INSERT INTO wf.ws_receipts (company, errand_id, result_id, carrier) VALUES (e.company, e.id, v_result, COALESCE(e.worker, 'dash')) RETURNING id INTO v_receipt;
  UPDATE wf.ws_errands SET state = 'delivered', lease_until = NULL, finished_at = clock_timestamp() WHERE id = e.id;
  IF e.maker = 'ask' THEN SELECT a.asked_by INTO v_asker FROM wf.ws_asks a WHERE a.id::text || '/' || a.returns = e.ref; END IF;
  PERFORM wf._rs_tell(e.company, e.department, v_restricted, 'result_new',
    'A new result from ' || wf._ws_department_name(e.company, e.department) || ' is in Outcome.', v_asker);
  PERFORM wf._ws_audit('workspace_result_delivered', e.company, jsonb_build_object('errand', e.id, 'result', v_result, 'receipt', v_receipt));
  RETURN jsonb_build_object('state', 'delivered', 'result', v_result, 'receipt', v_receipt);
END $$;

-- Incomplete work goes back to its maker with what is missing. It is never delivered in part.
CREATE FUNCTION wf.wc_return(p_errand uuid, p_fence bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands; p jsonb; v_missing text[];
BEGIN
  e := wf._rs_claimed(p_errand, p_fence);
  IF e.state <> 'carrying' THEN RETURN e.state; END IF;
  PERFORM wf._stop_guard(e.company);
  p := wf._rs_payload(e);
  IF p IS NULL THEN
    UPDATE wf.ws_errands SET state = 'withdrawn', lease_until = NULL, finished_at = clock_timestamp() WHERE id = e.id;
    RETURN 'withdrawn';
  END IF;
  v_missing := wf._rs_missing(p);
  IF cardinality(v_missing) = 0 THEN RAISE EXCEPTION 'this work is complete: deliver it' USING ERRCODE = 'WF252'; END IF;
  UPDATE wf.ws_errands SET state = 'returned', missing = v_missing, lease_until = NULL, finished_at = clock_timestamp() WHERE id = e.id;
  IF e.maker = 'ask' THEN
    -- Back to the agent, twice at most; after that it stays returned for a person to see.
    UPDATE wf.ws_asks SET state = 'asked', returns = returns + 1, work = NULL WHERE id::text || '/' || returns = e.ref AND returns < 2;
  END IF;
  PERFORM wf._rs_tell(e.company, e.department, COALESCE((p->>'restricted')::boolean, true), 'result_returned',
    'Dash sent work back to ' || wf._ws_department_name(e.company, e.department) || ': it is missing ' || array_to_string(v_missing, ', ') || '.', NULL);
  PERFORM wf._ws_audit('workspace_result_returned', e.company, jsonb_build_object('errand', e.id, 'missing', v_missing));
  RETURN 'returned';
END $$;

-- ---- regular work ----
-- One request per schedule and period, however often this runs.
CREATE FUNCTION wf.wc_schedules(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_schedules; today date := (COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata')::date; v_period text; v_due date; n integer := 0; c integer;
BEGIN
  PERFORM wf._stop_lock();
  FOR s IN SELECT x.* FROM wf.ws_schedules x JOIN wf.ws_companies co ON co.project_id = x.company
           WHERE x.ended_at IS NULL AND co.disabled_at IS NULL AND NOT wf._stopped(x.company) ORDER BY x.id FOR UPDATE OF x SKIP LOCKED LOOP
    IF s.every = 'week' THEN
      v_due := date_trunc('week', today)::date + (s.day - 1); v_period := to_char(today, 'IYYY-"W"IW');
    ELSE
      v_due := date_trunc('month', today)::date + (s.day - 1); v_period := to_char(today, 'YYYY-MM');
    END IF;
    -- Not before its day, and not for a day that had passed when the schedule was made.
    CONTINUE WHEN today < v_due OR v_due < (s.created_at AT TIME ZONE 'Asia/Kolkata')::date;
    INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period)
    VALUES (s.company, s.department, s.made_by, s.question, s.id, v_period) ON CONFLICT (schedule_id, period) DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT;
    n := n + c;
  END LOOP;
  RETURN n;
END $$;

-- ---- the agents that do asked work (none is built yet; the department agents will use these) ----
CREATE FUNCTION wf.wa_ask_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  SELECT * INTO a FROM wf.ws_asks x
   WHERE (x.state = 'asked' OR (x.state = 'working' AND x.lease_until <= clock_timestamp())) AND NOT wf._stopped(x.company)
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = x.company AND c.disabled_at IS NULL)
   ORDER BY x.created_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF a.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_asks SET state = 'working', fence = nextval('wf.ws_errand_fence_seq'), worker = left(p_worker, 200), lease_until = clock_timestamp() + make_interval(secs => v_secs)
   WHERE id = a.id RETURNING * INTO a;
  RETURN jsonb_build_object('ask', a.id, 'fence', a.fence, 'company', a.company, 'department', a.department, 'question', a.question,
    'missing', (SELECT e.missing FROM wf.ws_errands e WHERE e.company = a.company AND e.maker = 'ask' AND e.ref = a.id::text || '/' || (a.returns - 1)));
END $$;

-- The finished work and its errand are written together: finished work is never left behind.
CREATE FUNCTION wf.wa_ask_finish(p_ask uuid, p_fence bigint, p_work jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = p_ask FOR UPDATE;
  IF a.id IS NULL OR a.state <> 'working' OR a.fence IS DISTINCT FROM p_fence THEN RAISE EXCEPTION 'that request is not open' USING ERRCODE = 'WF259'; END IF;
  IF COALESCE(jsonb_typeof(p_work), '') <> 'object' OR pg_column_size(p_work) > 262144 THEN RAISE EXCEPTION 'the finished work is not well formed' USING ERRCODE = 'WF256'; END IF;
  UPDATE wf.ws_asks SET state = 'done', work = p_work, lease_until = NULL WHERE id = a.id;
  PERFORM wf._rs_hand(a.company, 'ask', a.id::text || '/' || a.returns, a.department);
END $$;

-- ---- people ----
CREATE FUNCTION wf._rs_may(me wf.ws_users, p_department text, p_admins_only boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT wf._ws_in_department(me, p_department) AND (NOT p_admins_only OR (me).is_admin)
$$;
-- A result I may see; anything else is "not found", the same as one that is not there.
CREATE FUNCTION wf._rs_mine(me wf.ws_users, p_result uuid) RETURNS wf.ws_results
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_results;
BEGIN
  SELECT * INTO r FROM wf.ws_results x WHERE x.id = p_result AND x.company = me.company AND x.removed_at IS NULL;
  IF r.id IS NULL OR NOT wf._rs_may(me, r.department, r.admins_only) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN r;
END $$;
CREATE FUNCTION wf._rs_person(p_company text, p_user uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT u.display_name FROM wf.ws_users u WHERE u.id = p_user AND u.company = p_company
$$;
CREATE FUNCTION wf._rs_row(r wf.ws_results) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (r).id, 'department', (r).department, 'departmentName', wf._ws_department_name((r).company, (r).department),
    'kind', (r).kind, 'title', (r).title, 'answer', COALESCE((r).edited->>'answer', (r).answer), 'agent', (r).agent, 'level', (r).level,
    'madeAt', (r).made_at, 'arrivedAt', (r).arrived_at, 'status', (r).status, 'adminsOnly', (r).admins_only, 'changed', (r).edited IS NOT NULL)
$$;
-- What a person asked for, and where it is now.
CREATE FUNCTION wf._rs_line(a wf.ws_asks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (a).id, 'department', (a).department, 'departmentName', wf._ws_department_name((a).company, (a).department),
    'question', (a).question, 'by', wf._rs_person((a).company, (a).asked_by), 'at', (a).created_at, 'regular', (a).schedule_id IS NOT NULL,
    'state', CASE WHEN (a).state <> 'done' THEN (a).state
                  WHEN e.state = 'delivered' THEN 'arrived' WHEN e.state = 'returned' THEN 'sent_back' WHEN e.state = 'withdrawn' THEN 'cancelled' ELSE 'being_carried' END,
    'result', (SELECT r.id FROM wf.ws_results r WHERE r.errand_id = e.id AND r.removed_at IS NULL))
    FROM (SELECT 1) one LEFT JOIN wf.ws_errands e ON e.company = (a).company AND e.maker = 'ask' AND e.ref = (a).id::text || '/' || (a).returns
$$;

-- Everything that has arrived and that I may see, newest first, 50 at a time.
CREATE FUNCTION wf.ws_outcome(p_token_hash text, p_department text, p_kind text, p_query text, p_from date, p_to date, p_before uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_q text := lower(btrim(COALESCE(p_query, '')));
BEGIN
  IF p_department IS NOT NULL THEN
    PERFORM wf._ws_require_department(me, p_department);
    PERFORM wf._ws_note_admin_view(me, p_department);
  END IF;
  IF length(v_q) > 200 THEN RAISE EXCEPTION 'a search is 200 characters at most' USING ERRCODE = 'WF153'; END IF;
  RETURN (
    WITH mine AS (
      SELECT r AS r, r.arrived_at, r.id FROM wf.ws_results r
       WHERE r.company = me.company AND r.removed_at IS NULL AND wf._rs_may(me, r.department, r.admins_only)),
    page AS (
      SELECT m.* FROM mine m
       WHERE (p_department IS NULL OR (m.r).department = p_department) AND (p_kind IS NULL OR (m.r).kind = p_kind)
         -- A long number is masked before it is searched, so a search cannot confirm a masked one.
         AND (v_q = '' OR position(v_q IN lower(regexp_replace((m.r).title || ' ' || COALESCE((m.r).edited->>'answer', (m.r).answer), '\d( ?\d){5,}', 'X', 'g'))) > 0)
         AND (p_from IS NULL OR m.arrived_at >= p_from) AND (p_to IS NULL OR m.arrived_at < p_to + 1)
         AND (p_before IS NULL OR (m.arrived_at, m.id) < (SELECT b.arrived_at, b.id FROM mine b WHERE b.id = p_before))
       ORDER BY m.arrived_at DESC, m.id DESC LIMIT 51)
    SELECT jsonb_build_object(
      'results', (SELECT COALESCE(jsonb_agg(wf._rs_row(x.r) ORDER BY x.arrived_at DESC, x.id DESC), '[]') FROM (SELECT * FROM page ORDER BY arrived_at DESC, id DESC LIMIT 50) x),
      'more', (SELECT count(*) > 50 FROM page),
      -- Shelves: only departments I may open, counted over what I may see.
      'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name,
                          'count', (SELECT count(*) FROM mine m WHERE (m.r).department = d.slug),
                          'new', (SELECT count(*) FROM mine m WHERE (m.r).department = d.slug AND (m.r).status = 'new')) ORDER BY d.position), '[]')
                        FROM wf.ws_departments d WHERE d.company = me.company AND d.slug <> 'outcome' AND wf._ws_in_department(me, d.slug)),
      'asks', (SELECT COALESCE(jsonb_agg(wf._rs_line(x) ORDER BY x.created_at DESC), '[]') FROM (
                 SELECT a.* FROM wf.ws_asks a WHERE a.company = me.company AND wf._ws_in_department(me, a.department)
                    AND (p_department IS NULL OR a.department = p_department)
                    AND (a.about_result IS NULL OR EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = a.about_result AND wf._rs_may(me, r.department, r.admins_only)))
                  ORDER BY a.created_at DESC LIMIT 20) x),
      'testCompany', (SELECT c.own_test FROM wf.ws_companies c WHERE c.project_id = me.company)));
END $$;

CREATE FUNCTION wf.ws_result(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results;
BEGIN
  r := wf._rs_mine(me, p_result);
  PERFORM wf._ws_note_admin_view(me, r.department);
  RETURN wf._rs_row(r) || jsonb_build_object('answer', r.answer, 'saving', r.saving, 'nextStep', r.next_step, 'sources', r.sources, 'sections', r.sections,
    'table', r.tbl, 'edited', r.edited, 'decidedBy', wf._rs_person(r.company, r.decided_by), 'decidedAt', r.decided_at,
    'receipt', (SELECT x.id FROM wf.ws_receipts x WHERE x.result_id = r.id),
    'history', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'at', c.at, 'action', c.action, 'note', c.note, 'by', wf._rs_person(c.company, c.who),
                   'undoes', c.undoes, 'undoneBy', c.undone_by) ORDER BY c.id DESC), '[]') FROM wf.ws_result_changes c WHERE c.result_id = r.id));
END $$;

-- One piece of evidence. A finding's records are read now, so deleted ones are gone.
CREATE FUNCTION wf.ws_result_evidence(p_token_hash text, p_result uuid, p_index integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results; s jsonb; f wf.diag_findings;
BEGIN
  r := wf._rs_mine(me, p_result);
  s := r.sources->p_index;
  IF s IS NULL OR p_index < 0 THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_note_admin_view(me, r.department);
  IF s ? 'finding' THEN
    SELECT * INTO f FROM wf.diag_findings x WHERE x.id::text = s->>'finding' AND x.project_id = r.company;
    s := s || jsonb_build_object('figures', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('label', g->>'label', 'value', g->'value', 'unit', g->>'unit', 'tool', d.tool, 'calc', d.content->'calc',
        'records', (SELECT COALESCE(jsonb_agg(jsonb_build_object('file', src.file_name, 'row', rec.row_no, 'data', rec.data) ORDER BY rec.id), '[]')
                      FROM (SELECT * FROM wf.diag_records x WHERE x.project_id = r.company AND x.id IN (
                              SELECT n::bigint FROM jsonb_array_elements(wf._rs_list(d.content->'figures')) fg,
                                     jsonb_array_elements_text(wf._rs_list(fg->'recordIds')) n WHERE fg->>'key' = g->>'key' AND n ~ '^\d{1,15}$')
                             ORDER BY x.id LIMIT 20) rec JOIN wf.diag_sources src ON src.id = rec.source_id))), '[]')
        FROM jsonb_array_elements(wf._rs_list(f.content->'figures') || CASE WHEN jsonb_typeof(f.content->'impact') = 'object' THEN jsonb_build_array((f.content->'impact') || '{"label": "Amount at stake", "unit": "paise"}') ELSE '[]'::jsonb END) g
        LEFT JOIN wf.diag_results d ON d.id::text = g->>'resultId' AND d.project_id = r.company));
  END IF;
  RETURN s || jsonb_build_object('title', r.title);
END $$;

CREATE FUNCTION wf._rs_log(me wf.ws_users, r wf.ws_results, p_action text, p_note text, p_before jsonb, p_after jsonb, p_undoes bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO wf.ws_result_changes (company, result_id, who, action, note, before, after, undoes)
  VALUES (me.company, r.id, me.id, p_action, p_note, p_before, p_after, p_undoes) RETURNING ws_result_changes.id INTO v_id;
  PERFORM wf._ws_note_admin_view(me, r.department);
  PERFORM wf._ws_audit('workspace_result_change', me.company, jsonb_build_object('change', v_id, 'kind', p_action, 'by', me.id, 'result', r.id));
  RETURN v_id;
END $$;
CREATE FUNCTION wf._rs_state(r wf.ws_results) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('status', (r).status, 'edited', (r).edited, 'decidedBy', (r).decided_by, 'decidedAt', (r).decided_at)
$$;
CREATE FUNCTION wf._rs_lesson(r wf.ws_results, p_change bigint, p_kind text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_result_lessons (change_id, company, department, maker, kind)
  SELECT p_change, r.company, r.department, e.maker, p_kind FROM wf.ws_errands e WHERE e.id = r.errand_id;
  PERFORM wf._rs_tell(r.company, r.department, r.admins_only, 'result_lesson',
    'A result of ' || wf._ws_department_name(r.company, r.department) || CASE p_kind WHEN 'changed' THEN ' was changed by a person.' ELSE ' was marked not right.' END
    || ' It went back to the maker and the Trainer.', NULL);
END $$;

CREATE FUNCTION wf.ws_result_accept(p_token_hash text, p_result uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results; v_before jsonb;
BEGIN
  r := wf._rs_mine(me, p_result);
  IF r.status <> 'new' THEN RAISE EXCEPTION 'this result has been decided already' USING ERRCODE = 'WF252'; END IF;
  v_before := wf._rs_state(r);
  UPDATE wf.ws_results x SET status = 'accepted', decided_by = me.id, decided_at = clock_timestamp() WHERE x.id = r.id RETURNING x.* INTO r;
  RETURN wf._rs_log(me, r, 'accepted', NULL, v_before, wf._rs_state(r), NULL);
END $$;

CREATE FUNCTION wf.ws_result_not_right(p_token_hash text, p_result uuid, p_reason text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results; v_before jsonb; v_reason text; v_id bigint;
BEGIN
  r := wf._rs_mine(me, p_result);
  IF r.status = 'not_right' THEN RAISE EXCEPTION 'this result is marked not right already' USING ERRCODE = 'WF252'; END IF;
  v_reason := wf._ws_parcel_text(p_reason, 500);
  IF v_reason IS NULL THEN RAISE EXCEPTION 'say what is not right' USING ERRCODE = 'WF153'; END IF;
  v_before := wf._rs_state(r);
  UPDATE wf.ws_results x SET status = 'not_right', decided_by = me.id, decided_at = clock_timestamp() WHERE x.id = r.id RETURNING x.* INTO r;
  v_id := wf._rs_log(me, r, 'not_right', v_reason, v_before, wf._rs_state(r), NULL);
  PERFORM wf._rs_lesson(r, v_id, 'not_right');
  RETURN v_id;
END $$;

-- "Change it": the person's version is kept beside the original, which is never touched.
CREATE FUNCTION wf.ws_result_change(p_token_hash text, p_result uuid, p_answer text, p_next text, p_text text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results; v_before jsonb; v_edit jsonb; v_id bigint;
BEGIN
  r := wf._rs_mine(me, p_result);
  IF r.status = 'not_right' THEN RAISE EXCEPTION 'undo "not right" first' USING ERRCODE = 'WF252'; END IF;
  v_edit := jsonb_strip_nulls(jsonb_build_object('answer', wf._ws_parcel_text(p_answer, 1000), 'nextStep', wf._ws_parcel_text(p_next, 1000), 'text', wf._ws_parcel_text(p_text, 100000)));
  IF v_edit = '{}' THEN RAISE EXCEPTION 'write what it should say' USING ERRCODE = 'WF153'; END IF;
  IF COALESCE(r.edited, '{}') || v_edit IS NOT DISTINCT FROM r.edited THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF252'; END IF;
  v_before := wf._rs_state(r);
  UPDATE wf.ws_results x SET edited = COALESCE(x.edited, '{}') || v_edit WHERE x.id = r.id RETURNING x.* INTO r;
  v_id := wf._rs_log(me, r, 'changed', NULL, v_before, wf._rs_state(r), NULL);
  PERFORM wf._rs_lesson(r, v_id, 'changed');
  RETURN v_id;
END $$;

-- Undoes an accept, a change or a "not right": the latest of them that still stands.
CREATE FUNCTION wf.ws_result_undo(p_token_hash text, p_change bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_result_changes; r wf.ws_results; v_before jsonb; v_id bigint;
BEGIN
  SELECT * INTO c FROM wf.ws_result_changes x WHERE x.id = p_change AND x.company = me.company;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  r := wf._rs_mine(me, c.result_id);
  IF c.action NOT IN ('accepted', 'changed', 'not_right') OR c.undone_by IS NOT NULL
     OR EXISTS (SELECT 1 FROM wf.ws_result_changes l WHERE l.result_id = c.result_id AND l.id > c.id AND l.undone_by IS NULL AND l.action IN ('accepted', 'changed', 'not_right')) THEN
    RAISE EXCEPTION 'this cannot be undone' USING ERRCODE = 'WF253';
  END IF;
  v_before := wf._rs_state(r);
  UPDATE wf.ws_results x SET status = c.before->>'status', edited = NULLIF(c.before->'edited', 'null'::jsonb),
         decided_by = (c.before->>'decidedBy')::uuid, decided_at = (c.before->>'decidedAt')::timestamptz WHERE x.id = r.id RETURNING x.* INTO r;
  v_id := wf._rs_log(me, r, 'undo', NULL, v_before, wf._rs_state(r), c.id);
  UPDATE wf.ws_result_changes SET undone_by = v_id WHERE id = c.id;
  UPDATE wf.ws_result_lessons SET withdrawn = true WHERE change_id = c.id;
  RETURN r.id;
END $$;

-- That a copy was saved into the files or sent with the Courier, for the history.
CREATE FUNCTION wf.ws_result_taken(p_token_hash text, p_result uuid, p_how text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results;
BEGIN
  r := wf._rs_mine(me, p_result);
  IF COALESCE(p_how IN ('saved', 'sent'), false) IS NOT TRUE THEN RAISE EXCEPTION 'saved or sent' USING ERRCODE = 'WF153'; END IF;
  -- Department files are read by the whole department.
  IF r.admins_only THEN RAISE EXCEPTION 'an admins-only result is not put into department files' USING ERRCODE = 'WF252'; END IF;
  PERFORM wf._rs_log(me, r, p_how, NULL, NULL, NULL, NULL);
END $$;

-- ---- ask for work ----
CREATE FUNCTION wf._rs_ask(me wf.ws_users, p_department text, p_question text, p_about uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments; v_q text; v_id uuid;
BEGIN
  d := wf._ws_require_department(me, p_department);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'ask a department' USING ERRCODE = 'WF258'; END IF;
  v_q := wf._ws_parcel_text(p_question, 2000);
  IF v_q IS NULL THEN RAISE EXCEPTION 'say what you want done' USING ERRCODE = 'WF153'; END IF;
  IF (SELECT count(*) FROM wf.ws_asks a WHERE a.company = me.company AND a.department = d.slug AND a.state IN ('asked', 'working')) >= 20 THEN
    RAISE EXCEPTION 'twenty requests are open for that department already' USING ERRCODE = 'WF254';
  END IF;
  INSERT INTO wf.ws_asks (company, department, asked_by, question, about_result) VALUES (me.company, d.slug, me.id, v_q, p_about) RETURNING id INTO v_id;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._ws_audit('workspace_work_asked', me.company, jsonb_build_object('by', me.id, 'ask', v_id));
  RETURN v_id;
END $$;
CREATE FUNCTION wf.ws_ask(p_token_hash text, p_department text, p_question text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  RETURN wf._rs_ask(me, p_department, p_question, NULL);
END $$;
CREATE FUNCTION wf.ws_result_ask(p_token_hash text, p_result uuid, p_question text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results; v_id uuid;
BEGIN
  r := wf._rs_mine(me, p_result);
  -- The answer would arrive for the whole department, so no questions about an admins-only result.
  IF r.admins_only THEN RAISE EXCEPTION 'questions about an admins-only result are not sent to the department' USING ERRCODE = 'WF252'; END IF;
  v_id := wf._rs_ask(me, r.department, p_question, r.id);
  PERFORM wf._rs_log(me, r, 'asked', wf._ws_parcel_text(p_question, 2000), NULL, NULL, NULL);
  RETURN v_id;
END $$;
CREATE FUNCTION wf.ws_ask_cancel(p_token_hash text, p_ask uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); a wf.ws_asks;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = p_ask AND x.company = me.company FOR UPDATE;
  IF a.id IS NULL OR NOT wf._ws_in_department(me, a.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF a.asked_by <> me.id AND NOT me.is_admin THEN RAISE EXCEPTION 'only who asked, or an admin, can cancel' USING ERRCODE = 'WF152'; END IF;
  IF a.state <> 'asked' THEN RAISE EXCEPTION 'that request is not open' USING ERRCODE = 'WF259'; END IF;
  UPDATE wf.ws_asks SET state = 'cancelled' WHERE id = a.id;
  PERFORM wf._ws_audit('workspace_work_cancelled', me.company, jsonb_build_object('by', me.id, 'ask', a.id));
END $$;

-- Regular work: an admin chooses the day.
CREATE FUNCTION wf.ws_schedule_set(p_token_hash text, p_department text, p_question text, p_every text, p_day integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_q text; v_id uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'ask a department' USING ERRCODE = 'WF258'; END IF;
  v_q := wf._ws_parcel_text(p_question, 2000);
  IF v_q IS NULL OR COALESCE(p_every IN ('week', 'month'), false) IS NOT TRUE
     OR COALESCE(p_day BETWEEN 1 AND CASE p_every WHEN 'week' THEN 7 ELSE 28 END, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'say what, how often and on which day' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_schedules s WHERE s.company = me.company AND s.department = d.slug AND s.ended_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'ten regular requests are set for that department already' USING ERRCODE = 'WF254';
  END IF;
  INSERT INTO wf.ws_schedules (company, department, question, every, day, made_by) VALUES (me.company, d.slug, v_q, p_every, p_day, me.id) RETURNING id INTO v_id;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._ws_audit('workspace_schedule_set', me.company, jsonb_build_object('by', me.id, 'schedule', v_id));
  RETURN v_id;
END $$;
CREATE FUNCTION wf.ws_schedule_end(p_token_hash text, p_schedule uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE id = p_schedule AND company = me.company AND ended_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_audit('workspace_schedule_ended', me.company, jsonb_build_object('by', me.id, 'schedule', p_schedule));
END $$;
CREATE FUNCTION wf.ws_schedules(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'department', s.department, 'departmentName', wf._ws_department_name(s.company, s.department),
            'question', s.question, 'every', s.every, 'day', s.day) ORDER BY s.created_at), '[]')
            FROM wf.ws_schedules s WHERE s.company = me.company AND s.ended_at IS NULL AND wf._ws_in_department(me, s.department));
END $$;

-- ---- the app's owner: that work ran, failed or waits. Never what it says. ----
CREATE FUNCTION wf.ws_owner_work(p_company text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('maker', maker, 'waiting', waiting, 'arrived', arrived, 'sentBack', sent_back) ORDER BY maker), '[]')
    FROM (SELECT maker, count(*) FILTER (WHERE state IN ('waiting', 'carrying'))::int AS waiting,
                 count(*) FILTER (WHERE state = 'delivered')::int AS arrived, count(*) FILTER (WHERE state = 'returned')::int AS sent_back
            FROM wf.ws_errands WHERE company = p_company GROUP BY maker) x
$$;
CREATE FUNCTION wf.ws_owner_test_companies() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(array_agg(c.project_id ORDER BY c.project_id), '{}') FROM wf.ws_companies c WHERE c.own_test
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_rs_|wc_|wa_ask_|outcome_|workspace_outcome|workspace_own_test|workspace_result|frontdesk_hand$|owner_closed_companies$|ws_outcome$|ws_result|ws_ask|ws_schedule|ws_owner_create_test_company$|ws_owner_work$|ws_owner_test_companies$)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_owner_' OR f.proname = 'owner_closed_companies' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wc_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_carrier', f.sig);
    ELSIF f.proname ~ '^wa_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_agent', f.sig);
    ELSIF f.proname = 'frontdesk_hand' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_worker', f.sig);
    END IF;
  END LOOP;
END $$;
