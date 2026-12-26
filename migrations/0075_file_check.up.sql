-- 0075: Can we trust this file? (ADR-0093)
--   * ws_file_checks keeps, for each stored content, what the app's check found: repeated rows,
--     sheets not read, amounts not readable. A copy shares its content, so it shares the check.
--   * What is kept of the rows is keyed hashes, made with the company's data key, which the
--     database holds only wrapped. The words of a finding name columns and sheets, never a cell.
--   * ws_file_check_set stores a check, for a file or one's own Inbox file. A newer version of the
--     check replaces an older one; nothing else changes it.
--   * Files with the same rows are looked for only in the file's own department.
-- Rollback: the matching down file. The checks go; they are made again when a file is opened.

CREATE FUNCTION wf._fc_sketch_ok(s text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT cardinality(s) <= 256 AND NOT EXISTS (SELECT 1 FROM unnest(s) x WHERE x IS NULL OR x !~ '^[0-9a-f]{16}$')
$$;

CREATE TABLE wf.ws_file_checks (
  blob_id   uuid PRIMARY KEY REFERENCES wf.ws_blobs (id),
  company   text NOT NULL REFERENCES wf.ws_companies (project_id),
  version   integer NOT NULL CHECK (version > 0),
  readable  boolean NOT NULL,
  rows      integer CHECK (rows >= 0),
  findings  jsonb NOT NULL CHECK (jsonb_typeof(findings) = 'array' AND octet_length(findings::text) <= 65536),
  period    jsonb CHECK (jsonb_typeof(period) = 'object' AND octet_length(period::text) <= 1024),
  head      text CHECK (head ~ '^[0-9a-f]{16}$'),
  sketch    text[] NOT NULL CHECK (wf._fc_sketch_ok(sketch)),
  at        timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ws_file_checks_head ON wf.ws_file_checks (company, head) WHERE head IS NOT NULL;

-- A file I may see, not in the bin, or my own waiting Inbox file. Anything else is "not found".
CREATE FUNCTION wf._fc_of(me wf.ws_users, p_id uuid, OUT blob uuid, OUT department text, OUT file uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_inbox_items;
BEGIN
  SELECT * INTO i FROM wf.ws_inbox_items x WHERE x.id = p_id AND x.company = me.company AND x.owner = me.id AND x.state = 'waiting';
  IF i.id IS NOT NULL THEN
    blob := i.blob_id;
    IF wf._ws_in_department(me, i.department) THEN department := i.department; END IF;
    RETURN;
  END IF;
  SELECT f.blob_id, f.department, f.id INTO blob, department, file FROM wf._ws_file(me, p_id) f WHERE f.state = 'active';
  IF blob IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
END $$;

-- Two files are alike when at least 3 rows, and half of the smaller file, are in both. Beyond 256
-- rows only the smallest hashes are kept, so both are compared up to where both are complete.
CREATE FUNCTION wf._fc_share(a text[], b text[]) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH lim AS (SELECT LEAST(CASE WHEN cardinality(a) = 256 THEN (SELECT max(x COLLATE "C") FROM unnest(a) x) END,
                            CASE WHEN cardinality(b) = 256 THEN (SELECT max(x COLLATE "C") FROM unnest(b) x) END) AS top),
       xa AS (SELECT x FROM unnest(a) x, lim WHERE lim.top IS NULL OR x COLLATE "C" <= lim.top),
       xb AS (SELECT x FROM unnest(b) x, lim WHERE lim.top IS NULL OR x COLLATE "C" <= lim.top),
       n AS (SELECT (SELECT count(*) FROM xa JOIN xb USING (x)) AS both, LEAST((SELECT count(*) FROM xa), (SELECT count(*) FROM xb)) AS small)
  SELECT CASE WHEN n.both >= 3 AND n.both * 2 >= n.small THEN (100 * n.both / n.small)::integer ELSE 0 END FROM n
$$;

CREATE FUNCTION wf._fc_json(me wf.ws_users, p_blob uuid, p_department text, p_file uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH c AS (SELECT * FROM wf.ws_file_checks x WHERE x.blob_id = p_blob AND x.company = (me).company),
  near AS (SELECT f.id, f.name, f.added_at, o.sketch, o.blob_id FROM c JOIN wf.ws_file_checks o ON o.company = c.company AND o.head = c.head AND o.version = c.version
             JOIN wf.ws_files f ON f.blob_id = o.blob_id AND f.company = c.company
            WHERE f.department = p_department AND f.state = 'active' AND f.id IS DISTINCT FROM p_file ORDER BY f.added_at DESC, f.id LIMIT 100),
  alike AS (SELECT n.id, n.name, n.added_at, wf._fc_share(c.sketch, n.sketch) AS share FROM near n, c)
  SELECT jsonb_build_object(
    'check', (SELECT jsonb_build_object('version', c.version, 'readable', c.readable, 'rows', c.rows, 'findings', c.findings, 'period', c.period) FROM c),
    'alike', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'share', a.share) ORDER BY a.share DESC, a.added_at DESC, a.id), '[]')
                FROM (SELECT * FROM alike WHERE share > 0 ORDER BY share DESC, added_at DESC, id LIMIT 5) a),
    -- An admin from outside the department opens no file just by looking at its page.
    'mayCheck', p_file IS NULL OR NOT wf._ws_outsider(me, p_department))
$$;

CREATE FUNCTION wf.ws_file_check(p_token_hash text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); t record;
BEGIN
  SELECT * INTO t FROM wf._fc_of(me, p_id);
  IF t.file IS NOT NULL THEN PERFORM wf._ws_note_admin_view(me, t.department); END IF;
  RETURN wf._fc_json(me, t.blob, t.department, t.file);
END $$;

CREATE FUNCTION wf.ws_file_check_set(p_token_hash text, p_id uuid, p_version integer, p_readable boolean, p_rows integer, p_findings jsonb, p_period jsonb, p_head text, p_sketch text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); t record;
BEGIN
  SELECT * INTO t FROM wf._fc_of(me, p_id);
  BEGIN
    INSERT INTO wf.ws_file_checks AS c (blob_id, company, version, readable, rows, findings, period, head, sketch)
    VALUES (t.blob, me.company, p_version, p_readable, p_rows, p_findings, p_period, p_head, p_sketch)
    ON CONFLICT (blob_id) DO UPDATE SET version = excluded.version, readable = excluded.readable, rows = excluded.rows, findings = excluded.findings,
      period = excluded.period, head = excluded.head, sketch = excluded.sketch, at = clock_timestamp() WHERE c.version < excluded.version;
  EXCEPTION WHEN check_violation OR not_null_violation THEN
    RAISE EXCEPTION 'the check is not well formed' USING ERRCODE = 'WF153';
  END;
  RETURN wf._fc_json(me, t.blob, t.department, t.file);
END $$;

-- For a list of files: how many problems each has. Files that are not mine to see, or not checked, are left out.
CREATE FUNCTION wf.ws_file_checks(p_token_hash text, p_files uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_object_agg(f.id, (SELECT count(*) FROM jsonb_array_elements(c.findings) x WHERE x->>'problem' = 'true')), '{}')
            FROM wf.ws_files f JOIN wf.ws_file_checks c ON c.blob_id = f.blob_id AND c.company = f.company
           WHERE f.id = ANY (p_files[1:100]) AND f.company = me.company AND wf._ws_in_department(me, f.department));
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_fc_|ws_file_check)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig); END IF;
  END LOOP;
END $$;
