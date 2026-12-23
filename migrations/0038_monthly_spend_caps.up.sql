-- 0038: a monthly AI spending cap per client that works (ADR-0045).
--   * every model call is reserved at its worst case before it is made, under a
--     per-client lock, then settled to its real cost; a reservation that is
--     never settled (a crash) expires on its own.
--   * the cap is set by a person, with a reason and an audit row. None set:
--     wf.default_spend_cap_usd() (a proposed default).
--   * the gate "spend_caps" (0018) decides: observe records what would have
--     been stopped; enforce refuses the call.
--   * usage_records also holds calls that have no objective (the Sales,
--     Inbound and Diagnosis pipelines), under their client.
-- Rollback: 0036_monthly_spend_caps.down.sql.

ALTER TYPE wf.blocked_reason ADD VALUE IF NOT EXISTS 'spend_cap';

ALTER TABLE wf.usage_records ALTER COLUMN objective_id DROP NOT NULL;
ALTER TABLE wf.usage_records ADD COLUMN project_id text CHECK (length(project_id) BETWEEN 1 AND 200);
ALTER TABLE wf.usage_records ADD CONSTRAINT usage_records_owner CHECK (objective_id IS NOT NULL OR project_id IS NOT NULL);
CREATE INDEX usage_records_month_idx ON wf.usage_records (created_at);

CREATE FUNCTION wf.usage_project_fill() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NEW.objective_id IS NOT NULL THEN
    SELECT o.project_id INTO NEW.project_id FROM wf.objectives o WHERE o.id = NEW.objective_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER usage_records_project BEFORE INSERT ON wf.usage_records FOR EACH ROW EXECUTE FUNCTION wf.usage_project_fill();

CREATE TABLE wf.project_spend_caps (
  project_id      text PRIMARY KEY CHECK (length(project_id) BETWEEN 1 AND 200),
  monthly_cap_usd numeric(12,2) NOT NULL CHECK (monthly_cap_usd BETWEEN 0 AND 1000000),
  reason          text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  set_by          text NOT NULL,
  set_at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE wf.spend_reservations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  agent      text NOT NULL CHECK (length(agent) <= 200),
  model      text NOT NULL CHECK (length(model) <= 200),
  amount_usd numeric(14,8) NOT NULL CHECK (amount_usd >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX spend_reservations_project_idx ON wf.spend_reservations (project_id, expires_at);
CREATE TABLE wf.spend_warnings (
  project_id text NOT NULL,
  month      timestamptz NOT NULL,
  cap_usd    numeric(12,2) NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, month, cap_usd)
);
-- A review the cap stopped: the task stays in REVIEW and is not tried again until the cap is raised.
CREATE TABLE wf.spend_review_holds (
  task_id    uuid PRIMARY KEY REFERENCES wf.tasks(id),
  project_id text NOT NULL,
  month      timestamptz NOT NULL,
  cap_usd    numeric(12,2) NOT NULL,
  detail     text NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- A PROPOSED default, in USD per client per calendar month (UTC).
CREATE FUNCTION wf.default_spend_cap_usd() RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT 100.00::numeric $$;

CREATE FUNCTION wf._month_start() RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS
$$ SELECT date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' $$;

CREATE FUNCTION wf._spend_cap(p_project text) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS
$$ SELECT COALESCE((SELECT c.monthly_cap_usd FROM wf.project_spend_caps c WHERE c.project_id = p_project), wf.default_spend_cap_usd()) $$;

-- Rows from before 0038 have no project_id: their objective says whose they are.
CREATE FUNCTION wf._month_spent(p_project text) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(sum(u.cost_usd), 0) FROM wf.usage_records u LEFT JOIN wf.objectives o ON o.id = u.objective_id
   WHERE u.created_at >= wf._month_start() AND COALESCE(u.project_id, o.project_id) = p_project
$$;

-- Under the client's lock: what is spent plus what is reserved plus this call's
-- worst case may not pass the cap (enforce), or is recorded (observe).
CREATE FUNCTION wf.spend_reserve(p_project text, p_agent text, p_model text, p_worst numeric, p_ttl_seconds integer)
RETURNS TABLE (reservation uuid, allowed boolean, caps_mode text, used_usd numeric, cap_usd numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_mode text; v_used numeric; v_cap numeric; v_id uuid; v_detail jsonb; n integer;
BEGIN
  IF p_project IS NULL OR p_worst IS NULL OR p_worst < 0 OR p_worst > 1000000 OR p_ttl_seconds IS NULL THEN
    RAISE EXCEPTION 'a reservation needs a client, a worst-case cost and a lifetime' USING ERRCODE = 'WF180';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.spend:' || p_project, 0));
  DELETE FROM wf.spend_reservations r WHERE r.project_id = p_project AND r.expires_at <= clock_timestamp();
  -- One statement, one snapshot: a call settled meanwhile is counted once, not zero times.
  SELECT wf._month_spent(p_project) + COALESCE((SELECT sum(r.amount_usd) FROM wf.spend_reservations r WHERE r.project_id = p_project), 0)
    INTO v_used;
  v_cap := wf._spend_cap(p_project);
  -- A missing gate reads as enforce: the safe reading.
  v_mode := COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps'), 'enforce');
  v_detail := jsonb_build_object('project', p_project, 'agent', p_agent, 'model', p_model, 'mode', v_mode,
                                 'usedUsd', v_used, 'worstUsd', p_worst, 'capUsd', v_cap);
  IF v_used + p_worst > v_cap THEN
    INSERT INTO wf.audit_log (actor, action, subject, detail)
    VALUES (session_user || '/spend_reserve', CASE WHEN v_mode = 'enforce' THEN 'month_cap_stopped' ELSE 'month_cap_would_stop' END, p_project, v_detail);
    IF v_mode = 'enforce' THEN
      RETURN QUERY SELECT NULL::uuid, false, v_mode, v_used, v_cap;
      RETURN;
    END IF;
  END IF;
  IF v_used + p_worst >= 0.8 * v_cap THEN
    INSERT INTO wf.spend_warnings (project_id, month, cap_usd) VALUES (p_project, wf._month_start(), v_cap) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (session_user || '/spend_reserve', 'month_cap_warning', p_project, v_detail);
    END IF;
  END IF;
  INSERT INTO wf.spend_reservations (project_id, agent, model, amount_usd, expires_at)
  VALUES (p_project, p_agent, p_model, p_worst, clock_timestamp() + make_interval(secs => LEAST(GREATEST(p_ttl_seconds, 1), 7200)))
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, true, v_mode, v_used, v_cap;
END $$;

CREATE FUNCTION wf.spend_release(p_reservation uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS
$$ DELETE FROM wf.spend_reservations WHERE id = p_reservation $$;

-- The one way a paid call is recorded: the usage row and the end of its
-- reservation in one transaction. The money was spent, so it is recorded
-- whether or not the reservation is still there.
CREATE FUNCTION wf.spend_settle(p_reservation uuid, p_project text, p_objective uuid, p_task uuid, p_fence bigint, p_agent text, p_model text,
                                p_input integer, p_output integer, p_cache_read integer, p_cache_write integer,
                                p_cost numeric, p_correlation text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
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

CREATE OR REPLACE FUNCTION wf.spend_totals(p_task uuid) RETURNS TABLE (task_usd numeric, project_month_usd numeric, caps_mode text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT sum(u.cost_usd) FROM wf.usage_records u WHERE u.task_id = p_task), 0),
         wf._month_spent((SELECT o2.project_id FROM wf.tasks t JOIN wf.objectives o2 ON o2.id = t.objective_id WHERE t.id = p_task)),
         (SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps')
$$;

-- A task stopped by the cap waits for a person. Unlike block_task it does NOT
-- end the execution cleanly, so the run resumes from its checkpoint.
CREATE FUNCTION wf.block_task_spend_cap(p_task uuid, p_worker text, p_fence bigint, p_detail text, p_provider_attempts integer DEFAULT 0) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('block_task_spend_cap', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'spend_cap', blocked_detail = left(p_detail, 2000),
                      lease_owner = NULL, lease_expires_at = NULL,
                      provider_attempt = LEAST(GREATEST(provider_attempt, p_provider_attempts), max_provider_attempts)
   WHERE id = p_task;
  PERFORM wf._refresh_objective(t.objective_id);
END $$;

-- Only a person sets a cap. A raised cap releases the tasks it stopped.
CREATE FUNCTION wf.set_project_spend_cap(p_project text, p_cap numeric, p_reason text, p_operator text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_old numeric; r record; n integer := 0;
BEGIN
  IF p_project IS NULL OR length(p_project) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'name the client' USING ERRCODE = 'WF181';
  END IF;
  IF p_cap IS NULL OR p_cap = 'NaN'::numeric OR p_cap NOT BETWEEN 0 AND 1000000 THEN
    RAISE EXCEPTION 'a monthly cap is between 0 and 1000000 USD' USING ERRCODE = 'WF181';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) = 0 OR length(btrim(COALESCE(p_operator, ''))) = 0 THEN
    RAISE EXCEPTION 'a cap is set by a named person, with a reason' USING ERRCODE = 'WF181';
  END IF;
  PERFORM wf._set_actor('set_project_spend_cap', p_operator);
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.spend:' || p_project, 0));
  v_old := wf._spend_cap(p_project);
  INSERT INTO wf.project_spend_caps (project_id, monthly_cap_usd, reason, set_by) VALUES (p_project, p_cap, left(btrim(p_reason), 500), wf._actor())
  ON CONFLICT (project_id) DO UPDATE SET monthly_cap_usd = EXCLUDED.monthly_cap_usd, reason = EXCLUDED.reason, set_by = EXCLUDED.set_by, set_at = clock_timestamp();
  IF p_cap > v_old THEN
    FOR r IN SELECT id, objective_id FROM wf.tasks WHERE project_id = p_project AND status = 'BLOCKED' AND blocked_reason = 'spend_cap' ORDER BY objective_id, id LOOP
      PERFORM wf._lock_objective_of(r.id);
      UPDATE wf.tasks SET status = 'READY' WHERE id = r.id AND status = 'BLOCKED' AND blocked_reason = 'spend_cap';
      IF FOUND THEN n := n + 1; END IF;
      PERFORM wf._refresh_objective(r.objective_id);
    END LOOP;
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'project_spend_cap_set', p_project,
          jsonb_build_object('capUsd', p_cap, 'wasUsd', v_old, 'reason', p_reason, 'operator', p_operator, 'tasksReleased', n));
  RETURN n;
END $$;

CREATE FUNCTION wf.spend_month_overview(p_projects text[] DEFAULT '{}')
RETURNS TABLE (project_id text, used_usd numeric, reserved_usd numeric, cap_usd numeric, set_by text, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH p AS (
    SELECT unnest(p_projects) AS id
    UNION SELECT c.project_id FROM wf.project_spend_caps c
    UNION SELECT r.project_id FROM wf.spend_reservations r
    UNION SELECT COALESCE(u.project_id, o.project_id) FROM wf.usage_records u LEFT JOIN wf.objectives o ON o.id = u.objective_id
           WHERE u.created_at >= wf._month_start())
  SELECT p.id, wf._month_spent(p.id),
         COALESCE((SELECT sum(r.amount_usd) FROM wf.spend_reservations r WHERE r.project_id = p.id AND r.expires_at > clock_timestamp()), 0),
         wf._spend_cap(p.id), c.set_by, c.reason
    FROM p LEFT JOIN wf.project_spend_caps c ON c.project_id = p.id
   ORDER BY p.id
$$;

CREATE VIEW wf.spend_month_events AS
  SELECT id, action, subject AS project_id, detail, at FROM wf.audit_log
   WHERE action IN ('month_cap_warning', 'month_cap_would_stop', 'month_cap_stopped');

CREATE FUNCTION wf.spend_review_hold(p_task uuid, p_detail text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.spend_review_holds (task_id, project_id, month, cap_usd, detail)
  SELECT t.id, t.project_id, wf._month_start(), wf._spend_cap(t.project_id), left(p_detail, 2000) FROM wf.tasks t WHERE t.id = p_task
  ON CONFLICT (task_id) DO UPDATE SET month = EXCLUDED.month, cap_usd = EXCLUDED.cap_usd, detail = EXCLUDED.detail, at = clock_timestamp()
$$;

-- Held while the month, the cap and enforcement are all as they were.
CREATE FUNCTION wf.spend_review_held(p_task uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.spend_review_holds h WHERE h.task_id = p_task AND h.month = wf._month_start()
                    AND wf._spend_cap(h.project_id) <= h.cap_usd
                    AND COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps'), 'enforce') = 'enforce')
$$;
CREATE FUNCTION wf.spend_held_reviews(p_objective uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT count(*)::int FROM wf.tasks t WHERE t.objective_id = p_objective AND t.status = 'REVIEW' AND wf.spend_review_held(t.id)
$$;

REVOKE EXECUTE ON FUNCTION wf.usage_project_fill(), wf.default_spend_cap_usd(), wf._month_start(), wf._spend_cap(text), wf._month_spent(text),
  wf.spend_reserve(text, text, text, numeric, integer), wf.spend_release(uuid),
  wf.spend_settle(uuid, text, uuid, uuid, bigint, text, text, integer, integer, integer, integer, numeric, text),
  wf.block_task_spend_cap(uuid, text, bigint, text, integer), wf.set_project_spend_cap(text, numeric, text, text),
  wf.spend_month_overview(text[]), wf.spend_review_hold(uuid, text), wf.spend_review_held(uuid), wf.spend_held_reviews(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.spend_reserve(text, text, text, numeric, integer), wf.spend_release(uuid),
  wf.spend_settle(uuid, text, uuid, uuid, bigint, text, text, integer, integer, integer, integer, numeric, text) TO wf_worker, wf_orchestrator;
GRANT EXECUTE ON FUNCTION wf.block_task_spend_cap(uuid, text, bigint, text, integer) TO wf_worker;
GRANT EXECUTE ON FUNCTION wf.set_project_spend_cap(text, numeric, text, text) TO wf_human;
GRANT EXECUTE ON FUNCTION wf.spend_month_overview(text[]) TO wf_human, wf_orchestrator;
GRANT EXECUTE ON FUNCTION wf.spend_review_hold(uuid, text), wf.spend_review_held(uuid), wf.spend_held_reviews(uuid) TO wf_orchestrator;
GRANT SELECT ON wf.project_spend_caps, wf.spend_month_events TO wf_human, wf_orchestrator;
