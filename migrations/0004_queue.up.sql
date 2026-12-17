-- 0004: durable queue (M2).
--   * versioned immutable task outputs and verdicts (ADR-0008)
--   * fenced transcript checkpoints that carry taint (ADR-0014)
--   * idempotency ledger for side-effecting tool calls (ADR-0018)
--   * usage records with an objective budget cap
--   * plans (mode, delegation reason) per objective
--   * SECURITY DEFINER queue functions: every write by a worker checks
--     status, lease owner, live lease (database clock) and fence token in the
--     same transaction (ADR-0003, ADR-0013)
--   * failure/cancel propagation, objective refresh, reaper (ADR-0004, ADR-0015)
-- Rollback: 0004_queue.down.sql drops everything created here and restores
-- the 0003 versions of the functions replaced below.

-- ---------------------------------------------------------------------------
-- Actor stamping for definer functions. Inside a SECURITY DEFINER function
-- current_user is the owner, so the function records who called it in a
-- transaction-local setting; the triggers trust that setting only when they
-- run as the schema owner (that is, inside one of these functions).
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf._actor() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT CASE
    WHEN current_user = (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'wf')
         AND COALESCE(current_setting('wf.actor', true), '') <> ''
      THEN current_setting('wf.actor', true)
    ELSE current_user::text
  END
$$;

CREATE FUNCTION wf._set_actor(p_fn text, p_worker text) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf AS $$
  SELECT set_config('wf.actor', session_user || '/' || p_fn || COALESCE('/' || p_worker, ''), true)::text IS NOT NULL;
$$;

-- Use the stamped actor in the task triggers (bodies otherwise identical to 0003).
CREATE OR REPLACE FUNCTION wf.task_stamp_actor() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  NEW.last_actor := wf._actor();
  RETURN NEW;
END $$;
-- Runs after tasks_before_insert/update (trigger names sort alphabetically).
CREATE TRIGGER tasks_z_stamp_actor BEFORE INSERT OR UPDATE ON wf.tasks
  FOR EACH ROW EXECUTE FUNCTION wf.task_stamp_actor();

-- The dependency trigger locks the dependent task FOR UPDATE (0003, R1). The
-- orchestrator inserts dependencies but has no UPDATE privilege on tasks, so
-- the trigger must run with the owner's rights.
ALTER FUNCTION wf.dependency_before_insert() SECURITY DEFINER;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
CREATE TABLE wf.plans (
  objective_id             uuid PRIMARY KEY REFERENCES wf.objectives(id),
  mode                     text NOT NULL CHECK (mode IN ('single_agent','sequential','fan_out_synthesis')),
  delegation_reason        text NOT NULL CHECK (delegation_reason IN
                             ('none','context_bloat','independent_parallel_work','conflicting_instructions_or_tool_overload')),
  estimated_token_multiple numeric(6,2),
  notes                    jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(notes) <= 65536),
  created_by               text NOT NULL DEFAULT current_user,
  created_at               timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((mode = 'single_agent') = (delegation_reason = 'none')),
  CHECK (mode = 'single_agent' OR estimated_token_multiple >= 1)
);

CREATE TABLE wf.task_outputs (
  task_id     uuid NOT NULL REFERENCES wf.tasks(id),
  version     integer NOT NULL CHECK (version >= 1),
  content     jsonb NOT NULL CHECK (pg_column_size(content) <= 262144),
  checksum    text NOT NULL,
  trust       text NOT NULL CHECK (trust IN ('trusted','untrusted')),
  fence_token bigint NOT NULL,
  worker      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, version)
);

CREATE TABLE wf.verdicts (
  id             bigserial PRIMARY KEY,
  task_id        uuid NOT NULL,
  output_version integer NOT NULL,
  method         wf.verification_method NOT NULL,
  passed         boolean NOT NULL,
  reasons        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(reasons) = 'array' AND pg_column_size(reasons) <= 65536),
  decided_by     text NOT NULL DEFAULT current_user,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (task_id, output_version) REFERENCES wf.task_outputs(task_id, version)
);

CREATE TABLE wf.task_checkpoints (
  task_id     uuid NOT NULL REFERENCES wf.tasks(id),
  seq         integer NOT NULL CHECK (seq >= 1),
  fence_token bigint NOT NULL,
  worker      text NOT NULL,
  state       jsonb NOT NULL CHECK (pg_column_size(state) <= 1048576),
  taint       jsonb NOT NULL DEFAULT '{"tainted": false}',
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, seq)
);

CREATE TYPE wf.op_status AS ENUM ('STARTED','SUCCEEDED','FAILED','AMBIGUOUS');
CREATE TABLE wf.tool_operations (
  op_key        text PRIMARY KEY CHECK (op_key ~ '^[0-9a-f]{64}$'),
  task_id       uuid NOT NULL REFERENCES wf.tasks(id),
  tool          text NOT NULL,
  args_hash     text NOT NULL,
  status        wf.op_status NOT NULL DEFAULT 'STARTED',
  result        jsonb CHECK (pg_column_size(result) <= 262144),
  error         text CHECK (length(error) <= 4000),
  started_fence bigint NOT NULL,
  started_by    text NOT NULL,
  attempts      integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE wf.usage_records (
  id            bigserial PRIMARY KEY,
  objective_id  uuid NOT NULL REFERENCES wf.objectives(id),
  task_id       uuid REFERENCES wf.tasks(id),
  fence_token   bigint,
  agent         text NOT NULL,
  model         text NOT NULL,
  input_tokens  integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL CHECK (output_tokens >= 0),
  cache_read_tokens  integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_usd      numeric(14,8) NOT NULL CHECK (cost_usd >= 0),
  correlation_id text,
  recorded_by   text NOT NULL DEFAULT current_user,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX usage_records_objective_idx ON wf.usage_records (objective_id);

CREATE TRIGGER plans_immutable BEFORE UPDATE OR DELETE ON wf.plans FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER task_outputs_immutable BEFORE UPDATE OR DELETE ON wf.task_outputs FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER verdicts_append_only BEFORE UPDATE OR DELETE ON wf.verdicts FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER task_checkpoints_append_only BEFORE UPDATE OR DELETE ON wf.task_checkpoints FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER usage_records_append_only BEFORE UPDATE OR DELETE ON wf.usage_records FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER tool_operations_no_delete BEFORE DELETE ON wf.tool_operations FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

-- Ledger rows move STARTED -> SUCCEEDED | FAILED | AMBIGUOUS, AMBIGUOUS -> anything
-- resolved, FAILED/AMBIGUOUS -> STARTED (a retry); SUCCEEDED is final.
CREATE FUNCTION wf.tool_operation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF NEW.op_key <> OLD.op_key OR NEW.task_id <> OLD.task_id OR NEW.tool <> OLD.tool OR NEW.args_hash <> OLD.args_hash THEN
    RAISE EXCEPTION 'tool operation % identity is immutable', OLD.op_key USING ERRCODE = 'WF080';
  END IF;
  IF OLD.status = 'SUCCEEDED' THEN
    RAISE EXCEPTION 'tool operation % already SUCCEEDED; its result is final', OLD.op_key USING ERRCODE = 'WF081';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER tool_operations_guard BEFORE UPDATE ON wf.tool_operations FOR EACH ROW EXECUTE FUNCTION wf.tool_operation_guard();

-- Objectives cannot exceed their task cap. Serialised per objective with an
-- advisory lock (the orchestrator has no UPDATE privilege for a row lock).
CREATE FUNCTION wf.task_cap_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE n integer; cap integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.taskcap:' || NEW.objective_id::text, 0));
  SELECT max_tasks INTO cap FROM wf.objectives WHERE id = NEW.objective_id;
  SELECT count(*) INTO n FROM wf.tasks WHERE objective_id = NEW.objective_id;
  IF n >= cap THEN
    RAISE EXCEPTION 'objective % already has its maximum of % tasks', NEW.objective_id, cap USING ERRCODE = 'WF023';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_a_cap BEFORE INSERT ON wf.tasks FOR EACH ROW EXECUTE FUNCTION wf.task_cap_guard();

-- ---------------------------------------------------------------------------
-- Internal helpers (not granted to anyone)
--
-- Lock order (prevents deadlocks; found by the diamond concurrency test):
--   1. the objective row, FOR NO KEY UPDATE (does not conflict with the
--      key-share locks that foreign keys from task_events/outputs take);
--      functions that span objectives take them in ascending id order;
--   2. then task rows, in ascending id order.
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf._lock_objective_of(p_task uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE obj uuid;
BEGIN
  SELECT objective_id INTO obj FROM wf.tasks WHERE id = p_task;
  IF obj IS NOT NULL THEN
    PERFORM 1 FROM wf.objectives WHERE id = obj FOR NO KEY UPDATE;
  END IF;
  RETURN obj;
END $$;

-- Lock a task and check the caller holds a live lease with this fence token.
CREATE FUNCTION wf._fenced(p_task uuid, p_worker text, p_fence bigint, p_statuses wf.task_status[])
RETURNS wf.tasks LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'task % not found', p_task USING ERRCODE = 'WF071';
  END IF;
  IF t.fence_token IS DISTINCT FROM p_fence OR t.lease_owner IS DISTINCT FROM p_worker
     OR NOT (t.status = ANY (p_statuses)) OR t.lease_expires_at IS NULL OR t.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'stale write rejected for task %: holder=% fence=% status=% (caller % with fence %)',
      p_task, t.lease_owner, t.fence_token, t.status, p_worker, p_fence USING ERRCODE = 'WF070';
  END IF;
  RETURN t;
END $$;

-- Bring an objective's status in line with its tasks.
CREATE FUNCTION wf._refresh_objective(p_objective uuid) RETURNS wf.objective_status
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE o wf.objectives%ROWTYPE; open_n integer; done_n integer; total integer; blocked_n integer;
BEGIN
  SELECT * INTO o FROM wf.objectives WHERE id = p_objective FOR NO KEY UPDATE;
  IF o.status IN ('COMPLETED','FAILED','CANCELLED') THEN RETURN o.status; END IF;
  SELECT count(*), count(*) FILTER (WHERE status NOT IN ('COMPLETED','FAILED','CANCELLED')),
         count(*) FILTER (WHERE status = 'COMPLETED'),
         count(*) FILTER (WHERE status = 'BLOCKED' AND blocked_reason IN ('upstream_failed','escalated'))
    INTO total, open_n, done_n, blocked_n FROM wf.tasks WHERE objective_id = p_objective;
  IF total > 0 AND open_n = 0 THEN
    UPDATE wf.objectives SET status = CASE WHEN done_n = total THEN 'COMPLETED' ELSE 'FAILED' END::wf.objective_status
     WHERE id = p_objective;
  ELSIF blocked_n > 0 AND o.status <> 'PARTIAL' THEN
    UPDATE wf.objectives SET status = 'PARTIAL' WHERE id = p_objective;
  ELSIF blocked_n = 0 AND o.status = 'PARTIAL' THEN
    UPDATE wf.objectives SET status = 'ACTIVE' WHERE id = p_objective;
  END IF;
  RETURN (SELECT status FROM wf.objectives WHERE id = p_objective);
END $$;

-- Promote dependents of a completed task. Dependents are locked in id order
-- before their dependencies are re-checked in a fresh statement, so two
-- concurrent completions cannot both miss the promotion (diamond graphs).
CREATE FUNCTION wf._promote_dependents(p_task uuid) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE d uuid; n integer := 0;
BEGIN
  FOR d IN SELECT t.id FROM wf.task_dependencies dep JOIN wf.tasks t ON t.id = dep.task_id
            WHERE dep.depends_on = p_task ORDER BY t.id LOOP
    PERFORM 1 FROM wf.tasks WHERE id = d FOR UPDATE;
    UPDATE wf.tasks t SET status = 'READY'
     WHERE t.id = d AND t.status = 'PENDING'
       AND NOT EXISTS (SELECT 1 FROM wf.task_dependencies x JOIN wf.tasks u ON u.id = x.depends_on
                        WHERE x.task_id = d AND u.status <> 'COMPLETED');
    IF FOUND THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- A failed task blocks everything downstream for a decision (ADR-0004).
CREATE FUNCTION wf._propagate_failure(p_task uuid) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE d uuid; n integer := 0;
BEGIN
  FOR d IN WITH RECURSIVE down(id) AS (
              SELECT task_id FROM wf.task_dependencies WHERE depends_on = p_task
              UNION SELECT x.task_id FROM wf.task_dependencies x JOIN down ON x.depends_on = down.id)
            SELECT id FROM down ORDER BY id LOOP
    UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'upstream_failed',
                        blocked_detail = 'upstream task ' || p_task || ' failed'
     WHERE id = d AND status = 'PENDING';
    IF FOUND THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- A cancelled task cancels everything downstream that has not finished.
CREATE FUNCTION wf._propagate_cancel(p_task uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE d uuid; n integer := 0;
BEGIN
  FOR d IN WITH RECURSIVE down(id) AS (
              SELECT task_id FROM wf.task_dependencies WHERE depends_on = p_task
              UNION SELECT x.task_id FROM wf.task_dependencies x JOIN down ON x.depends_on = down.id)
            SELECT id FROM down ORDER BY id LOOP
    UPDATE wf.tasks SET status = 'CANCELLED', lease_owner = NULL, lease_expires_at = NULL,
                        cancel_reason = 'upstream task ' || p_task || ' cancelled: ' || p_reason
     WHERE id = d AND status NOT IN ('COMPLETED','FAILED','CANCELLED');
    IF FOUND THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- Worker functions
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf.claim_task(p_worker text, p_lease_seconds numeric,
                              p_agents text[] DEFAULT NULL, p_project text DEFAULT NULL)
RETURNS TABLE (task_id uuid, fence_token bigint, objective_id uuid, agent_definition_id text, lease_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease must be between 0 and 3600 seconds' USING ERRCODE = 'WF072';
  END IF;
  PERFORM wf._set_actor('claim_task', p_worker);
  RETURN QUERY
  WITH c AS (
    SELECT t.id FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id
     WHERE t.status = 'READY' AND o.status IN ('ACTIVE','PARTIAL') AND o.cancel_requested_at IS NULL
       AND (p_agents IS NULL OR t.agent_definition_id = ANY (p_agents))
       AND (p_project IS NULL OR t.project_id = p_project)
     ORDER BY t.priority DESC, t.created_at, t.id
     FOR UPDATE OF t SKIP LOCKED
     LIMIT 1)
  UPDATE wf.tasks t
     SET status = 'CLAIMED', lease_owner = p_worker,
         lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
         fence_token = nextval('wf.fence_token_seq'), provider_attempt = 0
    FROM c WHERE t.id = c.id
  RETURNING t.id, t.fence_token, t.objective_id, t.agent_definition_id, t.lease_expires_at;
END $$;

CREATE FUNCTION wf.start_task(p_task uuid, p_worker text, p_fence bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('start_task', p_worker);
  PERFORM wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED']::wf.task_status[]);
  UPDATE wf.tasks SET status = 'IN_PROGRESS' WHERE id = p_task;
END $$;

-- Returns 'ok' (lease extended), 'cancelled' (stop: the task or objective was
-- cancelled), or 'lost' (stop: lease expired or taken over). Never raises for
-- these, because a heartbeat is how a worker finds out.
CREATE FUNCTION wf.heartbeat(p_task uuid, p_worker text, p_fence bigint, p_lease_seconds numeric) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; cancel_requested timestamptz;
BEGIN
  PERFORM wf._set_actor('heartbeat', p_worker);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lost'; END IF;
  SELECT o.cancel_requested_at INTO cancel_requested FROM wf.objectives o WHERE o.id = t.objective_id;
  IF t.status = 'CANCELLED' OR cancel_requested IS NOT NULL THEN RETURN 'cancelled'; END IF;
  IF t.fence_token IS DISTINCT FROM p_fence OR t.lease_owner IS DISTINCT FROM p_worker
     OR t.status NOT IN ('CLAIMED','IN_PROGRESS') OR t.lease_expires_at <= clock_timestamp() THEN
    RETURN 'lost';
  END IF;
  UPDATE wf.tasks SET lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds) WHERE id = p_task;
  RETURN 'ok';
END $$;

-- Everything a worker needs, and nothing else: the objective and its hard
-- constraints verbatim, the task, its criteria, the outputs of its
-- dependencies, the last verdict's reasons, and the latest checkpoint.
CREATE FUNCTION wf.task_context(p_task uuid, p_worker text, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; ctx jsonb;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  SELECT jsonb_build_object(
    'taskId', t.id, 'objectiveId', t.objective_id, 'projectId', t.project_id,
    'agent', t.agent_definition_id, 'idempotencyKey', t.idempotency_key,
    'objective', o.statement, 'hardConstraints', o.hard_constraints,
    'description', t.description, 'instructions', t.instructions,
    'taskAttempt', t.task_attempt, 'correctionRound', t.correction_round,
    'acceptanceCriteria', COALESCE((SELECT criteria FROM wf.acceptance_criteria WHERE task_id = t.id), '[]'),
    'inputs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('fromTask', u.id, 'description', u.description,
                                          'trust', op.trust, 'content', op.content) ORDER BY u.created_at, u.id)
        FROM wf.task_dependencies d JOIN wf.tasks u ON u.id = d.depends_on
        JOIN LATERAL (SELECT * FROM wf.task_outputs x WHERE x.task_id = u.id ORDER BY version DESC LIMIT 1) op ON true
       WHERE d.task_id = t.id), '[]'),
    'lastVerdict', (SELECT jsonb_build_object('outputVersion', v.output_version, 'passed', v.passed, 'reasons', v.reasons)
                      FROM wf.verdicts v WHERE v.task_id = t.id ORDER BY v.id DESC LIMIT 1),
    'checkpoint', (SELECT jsonb_build_object('seq', c.seq, 'state', c.state, 'taint', c.taint, 'fromFence', c.fence_token)
                     FROM wf.task_checkpoints c WHERE c.task_id = t.id ORDER BY c.seq DESC LIMIT 1))
    INTO ctx FROM wf.objectives o WHERE o.id = t.objective_id;
  RETURN ctx;
END $$;

CREATE FUNCTION wf.checkpoint(p_task uuid, p_worker text, p_fence bigint, p_state jsonb, p_taint jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE next_seq integer;
BEGIN
  PERFORM wf._set_actor('checkpoint', p_worker);
  PERFORM wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT COALESCE(max(seq), 0) + 1 INTO next_seq FROM wf.task_checkpoints WHERE task_id = p_task;
  INSERT INTO wf.task_checkpoints (task_id, seq, fence_token, worker, state, taint)
  VALUES (p_task, next_seq, p_fence, p_worker, p_state, COALESCE(p_taint, '{"tainted": false}'));
  RETURN next_seq;
END $$;

CREATE FUNCTION wf.submit_output(p_task uuid, p_worker text, p_fence bigint, p_content jsonb, p_trust text,
                                 p_provider_attempts integer DEFAULT 0) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE v integer; t wf.tasks%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('submit_output', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT COALESCE(max(version), 0) + 1 INTO v FROM wf.task_outputs WHERE task_id = p_task;
  INSERT INTO wf.task_outputs (task_id, version, content, checksum, trust, fence_token, worker)
  VALUES (p_task, v, p_content, md5(p_content::text), p_trust, p_fence, p_worker);
  UPDATE wf.tasks SET status = 'REVIEW', lease_owner = NULL, lease_expires_at = NULL,
         provider_attempt = LEAST(GREATEST(provider_attempt, p_provider_attempts), max_provider_attempts)
   WHERE id = p_task;
  RETURN v;
END $$;

-- An execution failed. Retryable failures requeue while task attempts remain;
-- otherwise the task fails and its downstream tasks are blocked.
CREATE FUNCTION wf.fail_attempt(p_task uuid, p_worker text, p_fence bigint, p_failure jsonb, p_retryable boolean,
                                p_provider_attempts integer DEFAULT 0) RETURNS wf.task_status
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; pa integer;
BEGIN
  PERFORM wf._set_actor('fail_attempt', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  pa := LEAST(GREATEST(t.provider_attempt, p_provider_attempts), t.max_provider_attempts);
  IF t.status = 'CLAIMED' THEN
    -- Never started; move it through IN_PROGRESS so the attempt is counted.
    UPDATE wf.tasks SET status = 'IN_PROGRESS' WHERE id = p_task;
  END IF;
  IF p_retryable AND t.task_attempt + 1 < t.max_task_attempts THEN
    UPDATE wf.tasks SET status = 'READY', task_attempt = task_attempt + 1, provider_attempt = pa,
                        lease_owner = NULL, lease_expires_at = NULL WHERE id = p_task;
    RETURN 'READY';
  END IF;
  UPDATE wf.tasks SET status = 'FAILED', task_attempt = LEAST(task_attempt + 1, max_task_attempts), provider_attempt = pa,
                      lease_owner = NULL, lease_expires_at = NULL,
                      failure = p_failure || jsonb_build_object('retryable', p_retryable, 'attempts_exhausted', p_retryable)
   WHERE id = p_task;
  PERFORM wf._propagate_failure(p_task);
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN 'FAILED';
END $$;

-- The worker cannot go on without outside help (provider down, ambiguous side
-- effect, approval needed). No task attempt is consumed.
CREATE FUNCTION wf.block_task(p_task uuid, p_worker text, p_fence bigint, p_reason wf.blocked_reason, p_detail text,
                              p_provider_attempts integer DEFAULT 0) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  IF p_reason IN ('upstream_failed','escalated') THEN
    RAISE EXCEPTION 'a worker cannot block a task with reason %', p_reason USING ERRCODE = 'WF073';
  END IF;
  PERFORM wf._set_actor('block_task', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = p_reason, blocked_detail = left(p_detail, 2000),
                      lease_owner = NULL, lease_expires_at = NULL,
                      provider_attempt = LEAST(GREATEST(provider_attempt, p_provider_attempts), max_provider_attempts)
   WHERE id = p_task;
  PERFORM wf._refresh_objective(t.objective_id);
END $$;

-- Idempotency ledger (ADR-0018). Starting an operation is fenced: a stale
-- worker can start nothing new. Returns:
--   'new'        first time: run it
--   'done'       already succeeded: use the recorded result, do not run again
--   'retry'      a previous attempt failed cleanly: safe to run again
--   'in_doubt'   a previous attempt may or may not have taken effect: reconcile first
CREATE FUNCTION wf.ledger_begin(p_op_key text, p_task uuid, p_worker text, p_fence bigint, p_tool text, p_args_hash text)
RETURNS TABLE (state text, result jsonb, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE op wf.tool_operations%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('ledger_begin', p_worker);
  PERFORM wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  INSERT INTO wf.tool_operations (op_key, task_id, tool, args_hash, started_fence, started_by)
  VALUES (p_op_key, p_task, p_tool, p_args_hash, p_fence, p_worker)
  ON CONFLICT (op_key) DO NOTHING;
  IF FOUND THEN RETURN QUERY SELECT 'new'::text, NULL::jsonb, 1; RETURN; END IF;
  SELECT * INTO op FROM wf.tool_operations WHERE op_key = p_op_key FOR UPDATE;
  IF op.task_id <> p_task OR op.tool <> p_tool THEN
    RAISE EXCEPTION 'operation key % belongs to another task or tool', p_op_key USING ERRCODE = 'WF080';
  END IF;
  IF op.args_hash <> p_args_hash THEN
    -- The same tool call came back with different arguments (M1 assumption A2).
    RAISE EXCEPTION 'operation % was replayed with different arguments; refusing to run it', p_op_key USING ERRCODE = 'WF082';
  END IF;
  IF op.status = 'SUCCEEDED' THEN RETURN QUERY SELECT 'done'::text, op.result, op.attempts; RETURN; END IF;
  UPDATE wf.tool_operations
     SET status = CASE WHEN op.status = 'FAILED' THEN 'STARTED' ELSE 'AMBIGUOUS' END::wf.op_status,
         started_fence = p_fence, started_by = p_worker, attempts = op.attempts + 1
   WHERE op_key = p_op_key;
  RETURN QUERY SELECT CASE WHEN op.status = 'FAILED' THEN 'retry' ELSE 'in_doubt' END, NULL::jsonb, op.attempts + 1;
END $$;

-- Record how an operation ended. Not fenced on purpose: an effect that
-- happened must be recorded even if the worker has since lost its lease,
-- otherwise the next attempt would repeat it. Only the worker that last
-- started the operation may record its outcome.
CREATE FUNCTION wf.ledger_finish(p_op_key text, p_worker text, p_status wf.op_status, p_result jsonb, p_error text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE op wf.tool_operations%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('ledger_finish', p_worker);
  IF p_status = 'STARTED' THEN
    RAISE EXCEPTION 'an operation cannot finish as STARTED' USING ERRCODE = 'WF083';
  END IF;
  SELECT * INTO op FROM wf.tool_operations WHERE op_key = p_op_key FOR UPDATE;
  IF NOT FOUND OR op.started_by <> p_worker THEN
    RAISE EXCEPTION 'operation % was not started by %', p_op_key, p_worker USING ERRCODE = 'WF083';
  END IF;
  UPDATE wf.tool_operations SET status = p_status, result = p_result, error = left(p_error, 4000) WHERE op_key = p_op_key;
END $$;

-- Usage is recorded even if the lease was lost: the money was spent. The
-- fence token must be one actually issued for this task. Spending reaches the
-- objective's cap -> the objective is cancelled (hard stop).
CREATE FUNCTION wf.record_usage(p_objective uuid, p_task uuid, p_fence bigint, p_agent text, p_model text,
                                p_input integer, p_output integer, p_cache_read integer, p_cache_write integer,
                                p_cost numeric, p_correlation text)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; spent numeric; cap numeric;
BEGIN
  PERFORM wf._set_actor('record_usage', p_agent);
  PERFORM 1 FROM wf.objectives WHERE id = p_objective FOR NO KEY UPDATE;
  IF p_task IS NOT NULL THEN
    SELECT * INTO t FROM wf.tasks WHERE id = p_task;
    IF t.objective_id IS DISTINCT FROM p_objective OR p_fence IS NULL OR t.fence_token IS NULL OR p_fence > t.fence_token THEN
      RAISE EXCEPTION 'usage for task % does not match an issued lease', p_task USING ERRCODE = 'WF074';
    END IF;
  END IF;
  INSERT INTO wf.usage_records (objective_id, task_id, fence_token, agent, model, input_tokens, output_tokens,
                                cache_read_tokens, cache_write_tokens, cost_usd, correlation_id)
  VALUES (p_objective, p_task, p_fence, p_agent, p_model, p_input, p_output, p_cache_read, p_cache_write, p_cost, p_correlation);
  SELECT COALESCE(sum(cost_usd), 0) INTO spent FROM wf.usage_records WHERE objective_id = p_objective;
  SELECT max_cost_usd INTO cap FROM wf.objectives WHERE id = p_objective;
  IF spent >= cap THEN
    PERFORM wf._cancel_objective(p_objective, 'budget_exhausted: spent ' || spent || ' of ' || cap || ' USD');
  END IF;
  RETURN cap - spent;
END $$;

CREATE FUNCTION wf.audit_event(p_action text, p_subject text, p_detail jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (session_user || '/' || current_setting('wf.actor', true), p_action, p_subject, COALESCE(p_detail, '{}'));
$$;

-- ---------------------------------------------------------------------------
-- Orchestrator functions
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf._cancel_objective(p_objective uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE n integer; o wf.objectives%ROWTYPE;
BEGIN
  SELECT * INTO o FROM wf.objectives WHERE id = p_objective FOR NO KEY UPDATE;
  IF o.status IN ('COMPLETED','FAILED','CANCELLED') THEN RETURN 0; END IF;
  IF o.cancel_requested_at IS NULL THEN
    UPDATE wf.objectives SET cancel_requested_at = clock_timestamp() WHERE id = p_objective;
  END IF;
  WITH c AS (SELECT id FROM wf.tasks WHERE objective_id = p_objective
               AND status NOT IN ('COMPLETED','FAILED','CANCELLED') ORDER BY id FOR UPDATE)
  UPDATE wf.tasks t SET status = 'CANCELLED', lease_owner = NULL, lease_expires_at = NULL, cancel_reason = left(p_reason, 2000)
    FROM c WHERE t.id = c.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE wf.objectives SET status = 'CANCELLED' WHERE id = p_objective;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'objective_cancelled', p_objective::text, jsonb_build_object('reason', p_reason, 'tasks_cancelled', n));
  RETURN n;
END $$;

CREATE FUNCTION wf.cancel_objective(p_objective uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('cancel_objective', NULL);
  RETURN wf._cancel_objective(p_objective, p_reason);
END $$;

CREATE FUNCTION wf.cancel_task(p_task uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; n integer;
BEGIN
  PERFORM wf._set_actor('cancel_task', NULL);
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status IN ('COMPLETED','FAILED','CANCELLED') THEN RETURN 0; END IF;
  UPDATE wf.tasks SET status = 'CANCELLED', lease_owner = NULL, lease_expires_at = NULL, cancel_reason = left(p_reason, 2000)
   WHERE id = p_task;
  n := 1 + wf._propagate_cancel(p_task, p_reason);
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN n;
END $$;

CREATE FUNCTION wf.promote_roots(p_objective uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE d uuid; n integer := 0;
BEGIN
  PERFORM wf._set_actor('promote_roots', NULL);
  PERFORM 1 FROM wf.objectives WHERE id = p_objective FOR NO KEY UPDATE;
  FOR d IN SELECT id FROM wf.tasks WHERE objective_id = p_objective AND status = 'PENDING' ORDER BY id LOOP
    PERFORM 1 FROM wf.tasks WHERE id = d FOR UPDATE;
    UPDATE wf.tasks t SET status = 'READY'
     WHERE t.id = d AND t.status = 'PENDING'
       AND NOT EXISTS (SELECT 1 FROM wf.task_dependencies x JOIN wf.tasks u ON u.id = x.depends_on
                        WHERE x.task_id = d AND u.status <> 'COMPLETED');
    IF FOUND THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- Record a verdict on the latest output and act on it:
--   pass                       -> COMPLETED (verified, or policy_pass for method none), promote dependents
--   fail, corrections remain   -> READY with one more correction round
--   fail, no corrections left  -> BLOCKED (escalated) for a human decision
--   escalate                   -> BLOCKED (escalated) now, e.g. the worker reported the task infeasible
CREATE FUNCTION wf.review_task(p_task uuid, p_decision text, p_method wf.verification_method, p_reasons jsonb)
RETURNS wf.task_status LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; v integer; result wf.task_status;
BEGIN
  PERFORM wf._set_actor('review_task', NULL);
  IF p_decision NOT IN ('pass','fail','escalate') THEN
    RAISE EXCEPTION 'decision must be pass, fail or escalate' USING ERRCODE = 'WF075';
  END IF;
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status <> 'REVIEW' THEN
    RAISE EXCEPTION 'task % is %, not REVIEW', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_method <> t.verification_method THEN
    RAISE EXCEPTION 'task % is verified by %, not %', p_task, t.verification_method, p_method USING ERRCODE = 'WF077';
  END IF;
  SELECT max(version) INTO v FROM wf.task_outputs WHERE task_id = p_task;
  INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decided_by)
  VALUES (p_task, v, p_method, p_decision = 'pass', COALESCE(p_reasons, '[]'), wf._actor());
  IF p_decision = 'pass' THEN
    UPDATE wf.tasks SET status = 'COMPLETED',
           completion_kind = CASE WHEN t.verification_method = 'none' THEN 'policy_pass' ELSE 'verified' END::wf.completion_kind
     WHERE id = p_task;
    PERFORM wf._promote_dependents(p_task);
    result := 'COMPLETED';
  ELSIF p_decision = 'fail' AND t.correction_round < t.max_correction_rounds THEN
    UPDATE wf.tasks SET status = 'READY', correction_round = correction_round + 1 WHERE id = p_task;
    result := 'READY';
  ELSE
    UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated',
           blocked_detail = left(CASE WHEN p_decision = 'escalate' THEN 'escalated: ' ELSE 'correction limit reached: ' END
                                 || COALESCE(p_reasons::text, ''), 2000)
     WHERE id = p_task;
    result := 'BLOCKED';
  END IF;
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN result;
END $$;

-- Reclaim expired leases (ADR-0015). Expired before start: back to READY
-- without using a task attempt, until max_unstarted_expiries. Expired during
-- execution: back to READY using one task attempt, until max_task_attempts.
-- At either limit the task fails (poison-pill guard) and its downstream is blocked.
CREATE FUNCTION wf.reap_expired(p_limit integer DEFAULT 100)
RETURNS TABLE (task_id uuid, outcome text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('reap_expired', NULL);
  FOR t IN SELECT * FROM wf.tasks x WHERE x.status IN ('CLAIMED','IN_PROGRESS') AND x.lease_expires_at <= clock_timestamp()
            ORDER BY x.objective_id, x.id LIMIT p_limit LOOP
    PERFORM 1 FROM wf.objectives WHERE id = t.objective_id FOR NO KEY UPDATE;
    SELECT * INTO t FROM wf.tasks x WHERE x.id = t.id AND x.status IN ('CLAIMED','IN_PROGRESS')
       AND x.lease_expires_at <= clock_timestamp() FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;  -- renewed, finished or being handled by someone else
    IF t.status = 'CLAIMED' THEN
      IF t.unstarted_expiries + 1 < t.max_unstarted_expiries THEN
        UPDATE wf.tasks SET status = 'READY', unstarted_expiries = unstarted_expiries + 1,
                            lease_owner = NULL, lease_expires_at = NULL WHERE id = t.id;
        task_id := t.id; outcome := 'requeued_unstarted'; RETURN NEXT;
      ELSE
        UPDATE wf.tasks SET status = 'FAILED', unstarted_expiries = unstarted_expiries + 1, lease_owner = NULL, lease_expires_at = NULL,
                            failure = jsonb_build_object('reason', 'poison_pill_unstarted', 'lease_owner', t.lease_owner)
         WHERE id = t.id;
        PERFORM wf._propagate_failure(t.id);
        PERFORM wf._refresh_objective(t.objective_id);
        task_id := t.id; outcome := 'failed_unstarted_limit'; RETURN NEXT;
      END IF;
    ELSE
      IF t.task_attempt + 1 < t.max_task_attempts THEN
        UPDATE wf.tasks SET status = 'READY', task_attempt = task_attempt + 1,
                            lease_owner = NULL, lease_expires_at = NULL WHERE id = t.id;
        task_id := t.id; outcome := 'requeued_after_crash'; RETURN NEXT;
      ELSE
        UPDATE wf.tasks SET status = 'FAILED', task_attempt = task_attempt + 1, lease_owner = NULL, lease_expires_at = NULL,
                            failure = jsonb_build_object('reason', 'poison_pill_crashes', 'lease_owner', t.lease_owner)
         WHERE id = t.id;
        PERFORM wf._propagate_failure(t.id);
        PERFORM wf._refresh_objective(t.objective_id);
        task_id := t.id; outcome := 'failed_attempt_limit'; RETURN NEXT;
      END IF;
    END IF;
  END LOOP;
END $$;

-- Deadline and budget end an objective (ADR-0004).
CREATE FUNCTION wf.enforce_objective_limits() RETURNS TABLE (objective_id uuid, reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE o record;
BEGIN
  PERFORM wf._set_actor('enforce_objective_limits', NULL);
  FOR o IN SELECT x.id, x.deadline, x.max_cost_usd,
                  (SELECT COALESCE(sum(cost_usd), 0) FROM wf.usage_records u WHERE u.objective_id = x.id) AS spent
             FROM wf.objectives x WHERE x.status IN ('ACTIVE','PARTIAL') ORDER BY x.id LOOP
    IF o.deadline IS NOT NULL AND o.deadline <= clock_timestamp() THEN
      PERFORM wf._cancel_objective(o.id, 'deadline_reached');
      objective_id := o.id; reason := 'deadline_reached'; RETURN NEXT;
    ELSIF o.spent >= o.max_cost_usd THEN
      PERFORM wf._cancel_objective(o.id, 'budget_exhausted');
      objective_id := o.id; reason := 'budget_exhausted'; RETURN NEXT;
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION wf.objective_budget(p_objective uuid) RETURNS TABLE (spent_usd numeric, cap_usd numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT COALESCE((SELECT sum(cost_usd) FROM wf.usage_records WHERE objective_id = p_objective), 0), o.max_cost_usd
    FROM wf.objectives o WHERE o.id = p_objective;
$$;

-- ---------------------------------------------------------------------------
-- Human decisions on blocked tasks
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf.resolve_blocked(p_task uuid, p_decision text, p_note text) RETURNS wf.task_status
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; caller text := session_user;
BEGIN
  PERFORM wf._set_actor('resolve_blocked', NULL);
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status <> 'BLOCKED' THEN
    RAISE EXCEPTION 'task % is %, not BLOCKED', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_decision = 'retry' THEN
    UPDATE wf.tasks SET status = 'READY' WHERE id = p_task;  -- trigger refuses upstream_failed (WF031/WF030)
  ELSIF p_decision = 'cancel' THEN
    UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = left('decision: ' || COALESCE(p_note, ''), 2000) WHERE id = p_task;
    PERFORM wf._propagate_cancel(p_task, 'decision on ' || p_task);
  ELSIF p_decision = 'fail' THEN
    UPDATE wf.tasks SET status = 'FAILED', failure = jsonb_build_object('reason', 'decision', 'note', p_note) WHERE id = p_task;
    PERFORM wf._propagate_failure(p_task);
  ELSIF p_decision = 'accept_with_caveats' THEN
    UPDATE wf.tasks SET status = 'COMPLETED', completion_kind = 'accepted_with_caveats' WHERE id = p_task; -- needs an APPROVED approval (WF040)
    PERFORM wf._promote_dependents(p_task);
  ELSE
    RAISE EXCEPTION 'decision must be retry, cancel, fail or accept_with_caveats' USING ERRCODE = 'WF075';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'blocked_task_resolved', p_task::text, jsonb_build_object('decision', p_decision, 'note', p_note, 'session_user', caller));
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN (SELECT status FROM wf.tasks WHERE id = p_task);
END $$;

-- ---------------------------------------------------------------------------
-- Privileges. Nothing is executable by PUBLIC; each role gets exactly its calls.
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA wf FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  wf.claim_task(text, numeric, text[], text), wf.start_task(uuid, text, bigint),
  wf.heartbeat(uuid, text, bigint, numeric), wf.task_context(uuid, text, bigint),
  wf.checkpoint(uuid, text, bigint, jsonb, jsonb), wf.submit_output(uuid, text, bigint, jsonb, text, integer),
  wf.fail_attempt(uuid, text, bigint, jsonb, boolean, integer),
  wf.block_task(uuid, text, bigint, wf.blocked_reason, text, integer),
  wf.ledger_begin(text, uuid, text, bigint, text, text), wf.ledger_finish(text, text, wf.op_status, jsonb, text),
  wf.record_usage(uuid, uuid, bigint, text, text, integer, integer, integer, integer, numeric, text),
  wf.audit_event(text, text, jsonb)
TO wf_worker;

GRANT EXECUTE ON FUNCTION
  wf.promote_roots(uuid), wf.review_task(uuid, text, wf.verification_method, jsonb),
  wf.cancel_task(uuid, text), wf.cancel_objective(uuid, text), wf.reap_expired(integer),
  wf.enforce_objective_limits(), wf.objective_budget(uuid),
  wf.record_usage(uuid, uuid, bigint, text, text, integer, integer, integer, integer, numeric, text),
  wf.audit_event(text, text, jsonb)
TO wf_orchestrator;

GRANT EXECUTE ON FUNCTION wf.resolve_blocked(uuid, text, text), wf.cancel_objective(uuid, text) TO wf_human;

-- Read-only; called by the actor-stamping trigger, which runs with the caller's rights.
GRANT EXECUTE ON FUNCTION wf._actor() TO wf_worker, wf_orchestrator, wf_verifier, wf_human;

GRANT SELECT ON wf.plans, wf.task_outputs, wf.verdicts, wf.usage_records, wf.tool_operations TO wf_orchestrator, wf_human;
GRANT INSERT ON wf.plans TO wf_orchestrator;
GRANT SELECT ON wf.task_outputs TO wf_verifier;
