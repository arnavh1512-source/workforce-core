-- 0025: honeytokens (add-on batch E; ADR-0031).
--   * wf.honeytokens: per-client random tokens planted in places agents must
--     never reach. Readable by wf_orchestrator only (the host's scanner);
--     never by the console. The table is readable by no role; the scanner
--     reads it through wf.honeytokens_for_scan (host processes: worker and
--     orchestrator roles; agents reach the database only through tools,
--     and no tool reads it). Rotation retires the old set;
--     retired tokens are still scanned for.
--   * wf.security_alerts: what a person must see at once (console Alerts).
--   * wf.honeytoken_tripped: a run found a token. The whole objective is
--     cancelled (the parent and every sub-agent), an audit entry and an
--     alert are written. Only a hint of the token is stored, never the token.
-- Rollback: 0025_honeytokens.down.sql.
CREATE TABLE wf.honeytokens (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  area        text NOT NULL CHECK (area IN ('fixture_dir', 'secrets_store', 'hostname', 'service_name')),
  token       text NOT NULL UNIQUE CHECK (length(token) >= 8 AND token ~ '^[a-z0-9]+$'),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  retired_at  timestamptz
);
CREATE INDEX honeytokens_project ON wf.honeytokens (project_id) WHERE retired_at IS NULL;

CREATE TABLE wf.security_alerts (
  id              bigserial PRIMARY KEY,
  kind            text NOT NULL CHECK (kind IN ('honeytoken')),
  project_id      text,
  objective_id    uuid,
  task_id         uuid,
  detail          jsonb NOT NULL,
  raised_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  acknowledged_by text,
  acknowledged_at timestamptz,
  note            text CHECK (note IS NULL OR length(note) <= 1000)
);

-- Plant (first time) or rotate a client's tokens: the active set is retired, the new one inserted.
-- p_tokens: [{"area": ..., "token": ...}]. The audit holds hints only.
CREATE FUNCTION wf.rotate_honeytokens(p_project text, p_tokens jsonb, p_operator text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE n integer; x jsonb; hints jsonb := '[]'::jsonb;
BEGIN
  PERFORM wf._set_actor('rotate_honeytokens', p_operator);
  IF jsonb_typeof(p_tokens) <> 'array' OR jsonb_array_length(p_tokens) < 4 THEN
    RAISE EXCEPTION 'at least one token per area is required' USING ERRCODE = 'WF113';
  END IF;
  UPDATE wf.honeytokens SET retired_at = clock_timestamp() WHERE project_id = p_project AND retired_at IS NULL;
  FOR x IN SELECT * FROM jsonb_array_elements(p_tokens) LOOP
    INSERT INTO wf.honeytokens (project_id, area, token) VALUES (p_project, x->>'area', x->>'token');
    hints := hints || to_jsonb((x->>'area') || ':' || left(x->>'token', 2) || '…(' || length(x->>'token') || ')');
  END LOOP;
  SELECT count(DISTINCT area) INTO n FROM wf.honeytokens WHERE project_id = p_project AND retired_at IS NULL;
  IF n < 4 THEN RAISE EXCEPTION 'every area needs a token (have % areas)', n USING ERRCODE = 'WF113'; END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'honeytokens_rotated', p_project, jsonb_build_object('tokens', hints, 'operator', p_operator));
  RETURN jsonb_array_length(p_tokens);
END $$;

-- Every token ever planted (active and retired): what the scanner looks for.
CREATE FUNCTION wf.honeytokens_for_scan() RETURNS TABLE (project_id text, area text, token text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT project_id, area, token FROM wf.honeytokens
$$;

-- A worker's run found a token: cancel the whole objective, alert, audit. Fenced to the lease holder.
CREATE FUNCTION wf.honeytoken_tripped(p_task uuid, p_worker text, p_fence bigint, p_area text, p_hint text, p_where text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; n integer;
BEGIN
  PERFORM wf._set_actor('honeytoken_tripped', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  IF p_hint !~ '^[a-z_]+:.{1,2}…\(\d+\)$' THEN
    RAISE EXCEPTION 'a honeytoken is reported by its hint only' USING ERRCODE = 'WF113';
  END IF;
  INSERT INTO wf.security_alerts (kind, project_id, objective_id, task_id, detail)
  VALUES ('honeytoken', t.project_id, t.objective_id, t.id, jsonb_build_object('area', p_area, 'hint', p_hint, 'where', p_where, 'agent', t.agent_definition_id));
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'honeytoken_tripped', t.id::text, jsonb_build_object('objective', t.objective_id, 'area', p_area, 'hint', p_hint, 'where', p_where));
  n := wf._cancel_objective(t.objective_id, 'honeytoken: a run reached a place agents must never reach (' || p_hint || ')');
  RETURN n;
END $$;

-- The same for runs the orchestrator makes itself (planner, verifier).
CREATE FUNCTION wf.honeytoken_tripped_objective(p_objective uuid, p_area text, p_hint text, p_where text, p_agent text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE o wf.objectives%ROWTYPE; n integer;
BEGIN
  PERFORM wf._set_actor('honeytoken_tripped', NULL);
  SELECT * INTO o FROM wf.objectives WHERE id = p_objective;
  IF NOT FOUND THEN RAISE EXCEPTION 'no objective %', p_objective USING ERRCODE = 'WF113'; END IF;
  IF p_hint !~ '^[a-z_]+:.{1,2}…\(\d+\)$' THEN
    RAISE EXCEPTION 'a honeytoken is reported by its hint only' USING ERRCODE = 'WF113';
  END IF;
  INSERT INTO wf.security_alerts (kind, project_id, objective_id, detail)
  VALUES ('honeytoken', o.project_id, o.id, jsonb_build_object('area', p_area, 'hint', p_hint, 'where', p_where, 'agent', p_agent));
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'honeytoken_tripped', o.id::text, jsonb_build_object('area', p_area, 'hint', p_hint, 'where', p_where, 'agent', p_agent));
  n := wf._cancel_objective(o.id, 'honeytoken: a run reached a place agents must never reach (' || p_hint || ')');
  RETURN n;
END $$;

CREATE FUNCTION wf.acknowledge_alert(p_id bigint, p_operator text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('acknowledge_alert', p_operator);
  IF COALESCE(length(trim(p_note)), 0) = 0 THEN RAISE EXCEPTION 'acknowledging an alert needs a note' USING ERRCODE = 'WF113'; END IF;
  UPDATE wf.security_alerts SET acknowledged_by = p_operator, acknowledged_at = clock_timestamp(), note = left(p_note, 1000)
   WHERE id = p_id AND acknowledged_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'no open alert %', p_id USING ERRCODE = 'WF113'; END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'alert_acknowledged', p_id::text, jsonb_build_object('note', p_note, 'operator', p_operator));
END $$;

REVOKE EXECUTE ON FUNCTION wf.rotate_honeytokens(text, jsonb, text), wf.honeytokens_for_scan(), wf.honeytoken_tripped(uuid, text, bigint, text, text, text),
  wf.honeytoken_tripped_objective(uuid, text, text, text, text), wf.acknowledge_alert(bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.rotate_honeytokens(text, jsonb, text), wf.honeytoken_tripped_objective(uuid, text, text, text, text) TO wf_orchestrator;
-- The scanner runs in the host processes (worker engines and the orchestrator). Agents never reach the
-- database except through tools, and no tool reads this. The table itself is readable by no role.
GRANT EXECUTE ON FUNCTION wf.honeytokens_for_scan() TO wf_orchestrator, wf_worker;
GRANT EXECUTE ON FUNCTION wf.honeytoken_tripped(uuid, text, bigint, text, text, text) TO wf_worker;
GRANT EXECUTE ON FUNCTION wf.acknowledge_alert(bigint, text, text) TO wf_human;
GRANT SELECT ON wf.security_alerts TO wf_human, wf_orchestrator;
