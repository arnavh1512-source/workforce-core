-- 0042: "stop everything" (ADR-0051) and files a person left unsorted.
--   * wf.stops: the app's owner stops everything or one company; a company admin
--     stops their own. A row is one stop; starting again ends it. An admin can
--     end only their own company's stop, never one the owner set.
--   * While a stop covers a company the database refuses, whatever the program
--     does: a task claim or start, a money reservation for a model call, a new
--     tool operation, a new single-owner claim, a workspace agent's job.
--   * What was spent on a call already under way is still recorded, and an
--     action already done is still recorded. People's own actions are not touched.
--   * A running task is put aside (BLOCKED "stopped", no attempt used, its
--     checkpoint kept) and returns to READY when the stop ends.
--   * New error codes:
--       WF190  agents are stopped
--       WF191  there is no such stop to end (or nothing was stopped)
--       WF192  it is already stopped
--       WF193  only the app's owner can end this stop
--       WF194  a stop needs a reason (1 to 500 characters)
--       WF195  the record of stops is append-only
-- Rollback: the matching down file. It drops the stops, so nothing is stopped
-- after it, and restores the functions replaced here. Paused tasks stay BLOCKED
-- for a person to retry. The enum value "stopped" cannot be removed.

ALTER TYPE wf.blocked_reason ADD VALUE IF NOT EXISTS 'stopped';

CREATE TABLE wf.stops (
  id          bigserial PRIMARY KEY,
  project_id  text CHECK (length(project_id) BETWEEN 1 AND 200),  -- NULL: everything
  level       text NOT NULL CHECK (level IN ('owner', 'company')),
  reason      text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  stopped_by  text NOT NULL CHECK (length(stopped_by) BETWEEN 1 AND 300),
  stopped_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at    timestamptz,
  ended_by    text CHECK (length(ended_by) <= 300),
  end_note    text CHECK (length(end_note) <= 500),
  CHECK (level = 'owner' OR project_id IS NOT NULL),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX stops_one_active ON wf.stops (COALESCE(project_id, ''), level) WHERE ended_at IS NULL;

-- A deadline does not run out while a task's company is stopped: what was left of it is kept here.
CREATE TABLE wf.stop_held_deadlines (
  objective_id  uuid PRIMARY KEY REFERENCES wf.objectives (id),
  remaining     interval NOT NULL
);

CREATE FUNCTION wf.stops_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
     AND to_jsonb(NEW) - 'ended_at' - 'ended_by' - 'end_note' = to_jsonb(OLD) - 'ended_at' - 'ended_by' - 'end_note' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the record of stops is append-only' USING ERRCODE = 'WF195';
END $$;
CREATE TRIGGER stops_guard BEFORE UPDATE OR DELETE ON wf.stops FOR EACH ROW EXECUTE FUNCTION wf.stops_guard();

-- ---- reading the switch ----
-- Work takes the shared lock; a stop takes it alone, so that when a stop has
-- committed, no claim or reservation made without seeing it is still on its way.
CREATE FUNCTION wf._stop_lock() RETURNS void LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT pg_advisory_xact_lock_shared(hashtext('wf.stop'), 0)
$$;

CREATE FUNCTION wf._stopped(p_project text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL AND (s.project_id IS NULL OR s.project_id = p_project));
END $$;

CREATE FUNCTION wf._stop_guard(p_project text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._stop_lock();
  IF wf._stopped(p_project) THEN
    RAISE EXCEPTION 'agents are stopped' USING ERRCODE = 'WF190';
  END IF;
END $$;

-- What the programs ask between steps. An error here must be read as "stopped".
CREATE FUNCTION wf.is_stopped(p_project text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  RETURN wf._stopped(p_project);
END $$;

-- ---- the refusals ----
CREATE FUNCTION wf.stop_refuses_claim() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._stop_guard(NEW.project_id);
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_stop BEFORE UPDATE ON wf.tasks FOR EACH ROW
  WHEN (NEW.status = 'CLAIMED' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION wf.stop_refuses_claim();
CREATE TRIGGER spend_reservations_stop BEFORE INSERT ON wf.spend_reservations FOR EACH ROW EXECUTE FUNCTION wf.stop_refuses_claim();
CREATE TRIGGER ownerships_stop BEFORE UPDATE ON wf.ownerships FOR EACH ROW
  WHEN (NEW.fence IS DISTINCT FROM OLD.fence) EXECUTE FUNCTION wf.stop_refuses_claim();

-- Every tool call with an effect is entered in the ledger first (ADR-0018).
CREATE FUNCTION wf.stop_refuses_operation() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._stop_guard((SELECT t.project_id FROM wf.tasks t WHERE t.id = NEW.task_id));
  RETURN NEW;
END $$;
CREATE TRIGGER tool_operations_stop BEFORE INSERT ON wf.tool_operations FOR EACH ROW EXECUTE FUNCTION wf.stop_refuses_operation();

-- A worker puts its task aside: no attempt used, the checkpoint stays to resume
-- from. Only while stopped (or just after), so it is never a way to dodge a count.
CREATE FUNCTION wf.pause_task(p_task uuid, p_worker text, p_fence bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('pause_task', p_worker);
  PERFORM wf._stop_lock();
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  IF NOT wf._stopped(t.project_id) AND NOT EXISTS (SELECT 1 FROM wf.stops s WHERE (s.project_id IS NULL OR s.project_id = t.project_id)
       AND s.ended_at > clock_timestamp() - interval '5 seconds') THEN
    RAISE EXCEPTION 'nothing is stopped' USING ERRCODE = 'WF191';
  END IF;
  IF t.status = 'CLAIMED' THEN
    UPDATE wf.tasks SET status = 'IN_PROGRESS' WHERE id = p_task;
  END IF;
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'stopped', blocked_detail = 'agents are stopped',
                      lease_owner = NULL, lease_expires_at = NULL
   WHERE id = p_task;
  IF NOT wf._stopped(t.project_id) THEN
    UPDATE wf.tasks SET status = 'READY' WHERE id = p_task;
  END IF;
  PERFORM wf._refresh_objective(t.objective_id);
END $$;

-- ---- setting and ending a stop ----
CREATE FUNCTION wf._stop_text(p_text text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT btrim(regexp_replace(COALESCE(p_text, ''), '[\u0001-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]+', ' ', 'g'))
$$;

-- The only maker of a stop. What is running is not interrupted here: workspace
-- agent jobs go back in line (their try not counted), so their late writes are refused.
CREATE FUNCTION wf._stop_set(p_project text, p_level text, p_reason text, p_by text, p_member uuid) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_reason text := wf._stop_text(p_reason); v_id bigint; v_wait text;
BEGIN
  IF length(v_reason) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'say why, in 1 to 500 characters' USING ERRCODE = 'WF194'; END IF;
  -- Waits for claims already being made, but never more than 2 seconds: the stop goes in regardless.
  v_wait := current_setting('lock_timeout');
  PERFORM set_config('lock_timeout', '2s', true);
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('wf.stop'), 0);
  EXCEPTION WHEN lock_not_available THEN NULL;
  END;
  PERFORM set_config('lock_timeout', v_wait, true);
  IF EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL AND s.level = p_level AND s.project_id IS NOT DISTINCT FROM p_project) THEN
    RAISE EXCEPTION 'it is already stopped' USING ERRCODE = 'WF192';
  END IF;
  INSERT INTO wf.stops (project_id, level, reason, stopped_by) VALUES (p_project, p_level, v_reason, p_by) RETURNING stops.id INTO v_id;
  INSERT INTO wf.stop_held_deadlines (objective_id, remaining)
    SELECT o.id, o.deadline - clock_timestamp() FROM wf.objectives o
     WHERE o.status IN ('ACTIVE','PARTIAL') AND o.deadline > clock_timestamp() AND (p_project IS NULL OR o.project_id = p_project)
    ON CONFLICT (objective_id) DO NOTHING;
  UPDATE wf.ws_agent_jobs SET state = 'queued', fence = NULL, worker = NULL, lease_until = NULL, attempts = greatest(attempts - 1, 0)
   WHERE state = 'running' AND (p_project IS NULL OR company = p_project);
  PERFORM wf._stop_tell(p_project, v_reason, p_by, p_member, true);
  RETURN v_id;
END $$;

-- The only ender of a stop. What it held carries on if nothing else covers it.
CREATE FUNCTION wf._stop_end(p_project text, p_level text, p_note text, p_by text, p_member uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_note text := left(wf._stop_text(p_note), 500); r record; d record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('wf.stop.end'), 0);
  UPDATE wf.stops SET ended_at = clock_timestamp(), ended_by = p_by, end_note = v_note
   WHERE ended_at IS NULL AND level = p_level AND project_id IS NOT DISTINCT FROM p_project;
  IF NOT FOUND THEN RAISE EXCEPTION 'there is no such stop' USING ERRCODE = 'WF191'; END IF;
  FOR d IN SELECT h.objective_id, h.remaining, o.status FROM wf.stop_held_deadlines h JOIN wf.objectives o ON o.id = h.objective_id
            WHERE NOT wf._stopped(o.project_id) ORDER BY h.objective_id LOOP
    IF d.status IN ('ACTIVE','PARTIAL') THEN
      UPDATE wf.objectives SET deadline = clock_timestamp() + d.remaining WHERE id = d.objective_id;
    END IF;
    DELETE FROM wf.stop_held_deadlines WHERE objective_id = d.objective_id;
  END LOOP;
  FOR r IN SELECT t.id, t.objective_id FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id
            WHERE t.status = 'BLOCKED' AND t.blocked_reason = 'stopped' AND o.status IN ('ACTIVE','PARTIAL') AND o.cancel_requested_at IS NULL
              AND NOT wf._stopped(t.project_id) ORDER BY t.objective_id, t.id LOOP
    PERFORM wf._lock_objective_of(r.id);
    UPDATE wf.tasks SET status = 'READY' WHERE id = r.id AND status = 'BLOCKED' AND blocked_reason = 'stopped';
    PERFORM wf._refresh_objective(r.objective_id);
  END LOOP;
  PERFORM wf._stop_tell(p_project, v_note, p_by, p_member, false);
END $$;

-- The log, and for each workspace company it touches: a line in Changes and a notice to its admins.
-- p_member: the company admin who did it; NULL when the app's owner did (p_by is then their name).
CREATE FUNCTION wf._stop_tell(p_project text, p_reason text, p_by text, p_member uuid, p_on boolean) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c record; u record; v_action text := CASE WHEN p_on THEN 'agents_stopped' ELSE 'agents_started' END;
  v_who text := CASE WHEN p_member IS NULL THEN 'The app''s owner' ELSE 'A company admin' END;
  v_what text := CASE WHEN p_project IS NULL THEN 'all agents, for every company' ELSE 'your company''s agents' END;
  v_body text;
BEGIN
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (session_user, v_action, COALESCE(p_project, 'everything'), jsonb_build_object('owner', p_member IS NULL, 'by', p_by, 'reason', p_reason));
  v_body := CASE WHEN p_on
    THEN v_who || ' stopped ' || v_what || '. Reason: ' || p_reason
    ELSE v_who || ' started ' || v_what || ' again.' || CASE WHEN p_reason = '' THEN '' ELSE ' Note: ' || p_reason END
      || CASE WHEN p_project IS NOT NULL AND wf._stopped(p_project) THEN ' Another stop is still on, so agents stay stopped.' ELSE '' END END;
  FOR c IN SELECT x.project_id FROM wf.ws_companies x WHERE p_project IS NULL OR x.project_id = p_project ORDER BY 1 LOOP
    INSERT INTO wf.ws_changes (company, who, operator, action, after)
    VALUES (c.project_id, p_member, CASE WHEN p_member IS NULL THEN p_by END, v_action,
            jsonb_build_object('reason', p_reason));
    FOR u IN SELECT x.id FROM wf.ws_users x WHERE x.company = c.project_id AND x.is_admin AND x.status = 'active' ORDER BY x.id LOOP
      PERFORM wf._ws_notify(u.id, v_action, v_body);
    END LOOP;
  END LOOP;
END $$;

-- ---- the operator (the app's owner) ----
CREATE FUNCTION wf._stop_operator(p_operator text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE o text := btrim(COALESCE(p_operator, ''));
BEGIN
  IF length(o) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'a named person does this' USING ERRCODE = 'WF194'; END IF;
  RETURN o;
END $$;

-- p_project NULL: everything.
CREATE FUNCTION wf.stop_set(p_project text, p_reason text, p_operator text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  RETURN wf._stop_set(p_project, 'owner', p_reason, wf._stop_operator(p_operator), NULL);
END $$;

-- The owner may end either level.
CREATE FUNCTION wf.stop_lift(p_project text, p_level text, p_note text, p_operator text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._stop_end(p_project, p_level, p_note, wf._stop_operator(p_operator), NULL);
END $$;

CREATE FUNCTION wf.stops_list() RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('project', s.project_id, 'level', s.level, 'reason', s.reason,
           'by', COALESCE((SELECT u.display_name FROM wf.ws_users u WHERE u.id::text = s.stopped_by), s.stopped_by), 'at', s.stopped_at)
         ORDER BY s.id), '[]')
    FROM wf.stops s WHERE s.ended_at IS NULL
$$;

-- What has moved since a moment, for the drill: all of these must stay at nothing while stopped.
CREATE FUNCTION wf.stop_activity(p_project text, p_since timestamptz) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object(
    'claims', (SELECT count(*) FROM wf.task_events e JOIN wf.tasks t ON t.id = e.task_id
                WHERE e.to_status = 'CLAIMED' AND e.at > p_since AND (p_project IS NULL OR t.project_id = p_project)),
    'operations', (SELECT count(*) FROM wf.tool_operations o JOIN wf.tasks t ON t.id = o.task_id
                    WHERE o.created_at > p_since AND (p_project IS NULL OR t.project_id = p_project)),
    'reservations', (SELECT count(*) FROM wf.spend_reservations r WHERE r.created_at > p_since AND (p_project IS NULL OR r.project_id = p_project)),
    'stillRunning', (SELECT count(*) FROM wf.tasks t WHERE t.status IN ('CLAIMED','IN_PROGRESS') AND t.lease_expires_at > clock_timestamp()
                      AND (p_project IS NULL OR t.project_id = p_project)),
    'agentJobs', (SELECT count(*) FROM wf.ws_agent_jobs j WHERE j.state = 'running' AND (p_project IS NULL OR j.company = p_project)),
    'settled', (SELECT count(*) FROM wf.usage_records u WHERE u.created_at > p_since AND (p_project IS NULL OR u.project_id = p_project)))
$$;

-- ---- company users ----
-- What the banner shows. The reason is for admins only.
CREATE FUNCTION wf.ws_stop_status(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); o wf.stops; c wf.stops; s wf.stops;
BEGIN
  SELECT * INTO o FROM wf.stops x WHERE x.ended_at IS NULL AND x.level = 'owner' AND (x.project_id IS NULL OR x.project_id = me.company) ORDER BY x.id LIMIT 1;
  SELECT * INTO c FROM wf.stops x WHERE x.ended_at IS NULL AND x.level = 'company' AND x.project_id = me.company;
  IF o.id IS NOT NULL THEN s := o; ELSE s := c; END IF;
  RETURN jsonb_build_object('stopped', s.id IS NOT NULL, 'byOwner', o.id IS NOT NULL, 'byCompany', c.id IS NOT NULL,
    'at', s.stopped_at, 'reason', CASE WHEN me.is_admin THEN s.reason END);
END $$;

CREATE FUNCTION wf.ws_stop(p_token_hash text, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._stop_set(me.company, 'company', p_reason, me.id::text, me.id);
END $$;

CREATE FUNCTION wf.ws_start(p_token_hash text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF NOT EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL AND s.level = 'company' AND s.project_id = me.company) THEN
    IF EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL AND s.level = 'owner' AND (s.project_id IS NULL OR s.project_id = me.company)) THEN
      RAISE EXCEPTION 'only the app''s owner can start these again' USING ERRCODE = 'WF193';
    END IF;
    RAISE EXCEPTION 'nothing is stopped' USING ERRCODE = 'WF191';
  END IF;
  PERFORM wf._stop_end(me.company, 'company', p_note, me.id::text, me.id);
END $$;

-- ---- functions that stop looking for work ----
CREATE OR REPLACE FUNCTION wf.claim_task(p_worker text, p_lease_seconds numeric, p_agents text[] DEFAULT NULL::text[], p_project text DEFAULT NULL::text)
 RETURNS TABLE(task_id uuid, fence_token bigint, objective_id uuid, agent_definition_id text, lease_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = pg_catalog, wf, pg_temp
AS $function$
DECLARE
  cand record;
  o wf.objectives%ROWTYPE;
  running integer;
  t wf.tasks%ROWTYPE;
  skip uuid[] := '{}';
BEGIN
  IF p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease must be between 0 and 3600 seconds' USING ERRCODE = 'WF072';
  END IF;
  PERFORM wf._set_actor('claim_task', p_worker);
  PERFORM wf._stop_lock(); -- 0042: the list below is read after any stop that is being made
  -- Candidates are read without locks; each is then taken in lock order
  -- (objective, then task), and its objective's caps are checked (0006).
  FOR cand IN
    SELECT x.id, x.objective_id FROM wf.tasks x JOIN wf.objectives ob ON ob.id = x.objective_id
     WHERE x.status = 'READY' AND ob.status IN ('ACTIVE','PARTIAL') AND ob.cancel_requested_at IS NULL
       AND (p_agents IS NULL OR x.agent_definition_id = ANY (p_agents))
       AND (p_project IS NULL OR x.project_id = p_project)
       AND NOT EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL AND (s.project_id IS NULL OR s.project_id = x.project_id))
     ORDER BY x.priority DESC, x.created_at, x.id
     LIMIT 200
  LOOP
    CONTINUE WHEN cand.objective_id = ANY (skip);
    SELECT * INTO o FROM wf.objectives WHERE id = cand.objective_id FOR NO KEY UPDATE;
    IF o.status NOT IN ('ACTIVE','PARTIAL') OR o.cancel_requested_at IS NOT NULL THEN
      skip := skip || o.id; CONTINUE;
    END IF;
    -- Concurrency cap: agents running at once for this objective.
    SELECT count(*) INTO running FROM wf.tasks WHERE wf.tasks.objective_id = o.id AND status IN ('CLAIMED','IN_PROGRESS');
    IF running >= o.max_agents THEN
      skip := skip || o.id; CONTINUE;
    END IF;
    -- 0024: per-client concurrency across all its objectives: the client's setting (1 to 10, set by a
    -- person or the client registry), or the hard cap of 10. Serialised per client so two claims cannot both pass.
    PERFORM pg_advisory_xact_lock(hashtext('wf.project_concurrency'), hashtext(o.project_id));
    SELECT count(*) INTO running FROM wf.tasks WHERE wf.tasks.project_id = o.project_id AND status IN ('CLAIMED','IN_PROGRESS');
    IF running >= COALESCE((SELECT l.max_concurrent FROM wf.project_limits l WHERE l.project_id = o.project_id), 10) THEN
      skip := skip || o.id; CONTINUE;
    END IF;
    -- Spawn cap: agent executions over the objective's life. At the cap, stop
    -- and escalate: remaining READY work waits for a person.
    IF o.agents_spawned >= o.max_agent_spawns THEN
      UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated',
             blocked_detail = 'agent spawn cap (' || o.max_agent_spawns || ') reached'
       WHERE wf.tasks.objective_id = o.id AND status = 'READY';
      PERFORM wf._refresh_objective(o.id);
      INSERT INTO wf.audit_log (actor, action, subject, detail)
      VALUES (wf._actor(), 'agent_spawn_cap_reached', o.id::text, jsonb_build_object('cap', o.max_agent_spawns));
      skip := skip || o.id; CONTINUE;
    END IF;
    SELECT * INTO t FROM wf.tasks WHERE id = cand.id AND status = 'READY' FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    UPDATE wf.tasks x
       SET status = 'CLAIMED', lease_owner = p_worker,
           lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
           fence_token = nextval('wf.fence_token_seq'), provider_attempt = 0
     WHERE x.id = t.id
    RETURNING x.id, x.fence_token, x.objective_id, x.agent_definition_id, x.lease_expires_at
      INTO task_id, fence_token, objective_id, agent_definition_id, lease_expires_at;
    UPDATE wf.objectives SET agents_spawned = agents_spawned + 1 WHERE id = o.id;
    RETURN NEXT;
    RETURN;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION wf.start_task(p_task uuid, p_worker text, p_fence bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._set_actor('start_task', p_worker);
  PERFORM wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED']::wf.task_status[]);
  PERFORM wf._stop_guard((SELECT t.project_id FROM wf.tasks t WHERE t.id = p_task));
  UPDATE wf.tasks SET status = 'IN_PROGRESS' WHERE id = p_task;
END $$;

CREATE OR REPLACE FUNCTION wf.enforce_objective_limits() RETURNS TABLE (objective_id uuid, reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE o record;
BEGIN
  PERFORM wf._set_actor('enforce_objective_limits', NULL);
  FOR o IN SELECT x.id, x.project_id, x.deadline, x.max_cost_usd,
                  (SELECT COALESCE(sum(cost_usd), 0) FROM wf.usage_records u WHERE u.objective_id = x.id) AS spent
             FROM wf.objectives x WHERE x.status IN ('ACTIVE','PARTIAL') ORDER BY x.id LOOP
    IF o.deadline IS NOT NULL AND o.deadline <= clock_timestamp() AND NOT wf._stopped(o.project_id) THEN
      PERFORM wf._cancel_objective(o.id, 'deadline_reached');
      objective_id := o.id; reason := 'deadline_reached'; RETURN NEXT;
    ELSIF o.spent >= o.max_cost_usd THEN
      PERFORM wf._cancel_objective(o.id, 'budget_exhausted');
      objective_id := o.id; reason := 'budget_exhausted'; RETURN NEXT;
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION wf.spend_settle(p_reservation uuid, p_project text, p_objective uuid, p_task uuid, p_fence bigint, p_agent text, p_model text,
                                p_input integer, p_output integer, p_cache_read integer, p_cache_write integer,
                                p_cost numeric, p_correlation text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  -- 0042: while stopped, only the cost of a call reserved before the stop is recorded.
  IF wf._stopped(COALESCE((SELECT o.project_id FROM wf.objectives o WHERE o.id = p_objective), p_project))
     AND NOT EXISTS (SELECT 1 FROM wf.spend_reservations r WHERE r.id = p_reservation) THEN
    RAISE EXCEPTION 'agents are stopped' USING ERRCODE = 'WF190';
  END IF;
  IF p_objective IS NULL THEN
    IF p_task IS NOT NULL OR p_project IS NULL THEN
      RAISE EXCEPTION 'usage without an objective names a client and no task' USING ERRCODE = 'WF180';
    END IF;
    INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, correlation_id)
    VALUES (p_project, p_agent, p_model, p_input, p_output, p_cache_read, p_cache_write, p_cost, p_correlation);
  ELSE
    PERFORM wf.record_usage(p_objective, p_task, p_fence, p_agent, p_model, p_input, p_output, p_cache_read, p_cache_write, p_cost, p_correlation);
  END IF;
  DELETE FROM wf.spend_reservations WHERE id = p_reservation;
END $$;

CREATE OR REPLACE FUNCTION wf.wa_job_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs; i wf.ws_inbox_items; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock(); -- 0042: a stopped company's jobs stay in line
  UPDATE wf.ws_agent_jobs SET state = 'failed', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x WHERE x.state = 'running' AND x.lease_until <= clock_timestamp() AND x.attempts >= 3 FOR UPDATE SKIP LOCKED);
  -- A disabled person or company: their files wait, unread.
  UPDATE wf.ws_agent_jobs SET state = 'cancelled', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x JOIN wf.ws_inbox_items t ON t.id = x.item_id
                  JOIN wf.ws_users u ON u.id = t.owner JOIN wf.ws_companies c ON c.project_id = x.company
                 WHERE x.state = 'queued' AND (u.status = 'disabled' OR c.disabled_at IS NOT NULL) FOR UPDATE OF x SKIP LOCKED);
  SELECT * INTO j FROM wf.ws_agent_jobs x
   WHERE (x.state = 'queued' OR (x.state = 'running' AND x.lease_until <= clock_timestamp()))
     AND NOT EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL AND (s.project_id IS NULL OR s.project_id = x.company))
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

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_?stop|stops|is_stopped$|pause_task$|ws_stop|ws_start$|ws_left|_ws_left)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION wf.stop_set(text, text, text), wf.stop_lift(text, text, text, text) TO wf_human;
GRANT EXECUTE ON FUNCTION wf.stops_list() TO wf_human, wf_orchestrator;
GRANT EXECUTE ON FUNCTION wf.stop_activity(text, timestamptz) TO wf_human;
GRANT EXECUTE ON FUNCTION wf.is_stopped(text) TO wf_human, wf_worker, wf_orchestrator;
GRANT EXECUTE ON FUNCTION wf.pause_task(uuid, text, bigint) TO wf_worker;
