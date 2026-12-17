-- 0001: objectives, tasks, dependencies, events, acceptance criteria,
-- approvals, audit log, and the task state machine enforced in the database.
-- Rollback: 0001_core_schema.down.sql drops schema wf and everything in it.

CREATE SCHEMA wf;
REVOKE ALL ON SCHEMA wf FROM PUBLIC;

CREATE TYPE wf.task_status AS ENUM
  ('PENDING','READY','CLAIMED','IN_PROGRESS','BLOCKED','REVIEW','COMPLETED','FAILED','CANCELLED');
CREATE TYPE wf.objective_status AS ENUM ('ACTIVE','PARTIAL','COMPLETED','FAILED','CANCELLED');
-- Recorded on every task, including 'none' (ADR-0005).
CREATE TYPE wf.verification_method AS ENUM ('none','schema','acceptance_checks','verifier_agent','human');
-- 'policy_pass' = REVIEW with method 'none'; never counted as verified (ADR-0005).
-- 'accepted_with_caveats' needs a human approval row (ADR-0010).
CREATE TYPE wf.completion_kind AS ENUM ('verified','policy_pass','accepted_with_caveats');
CREATE TYPE wf.blocked_reason AS ENUM
  ('upstream_failed','provider_unavailable','ambiguous_side_effect','awaiting_approval','escalated');
CREATE TYPE wf.approval_kind AS ENUM ('accept_with_caveats','irreversible_action','deployment');
CREATE TYPE wf.approval_status AS ENUM ('PENDING','APPROVED','REJECTED');

CREATE SEQUENCE wf.fence_token_seq AS bigint;

CREATE TABLE wf.objectives (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id            text NOT NULL CHECK (project_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  statement             text NOT NULL CHECK (length(statement) BETWEEN 1 AND 8000),
  hard_constraints      jsonb NOT NULL DEFAULT '[]'
                        CHECK (jsonb_typeof(hard_constraints) = 'array' AND pg_column_size(hard_constraints) <= 65536),
  status                wf.objective_status NOT NULL DEFAULT 'ACTIVE',
  deadline              timestamptz,
  max_cost_usd          numeric(12,4) NOT NULL CHECK (max_cost_usd > 0),
  max_tasks             integer NOT NULL DEFAULT 50 CHECK (max_tasks > 0),
  max_agents            integer NOT NULL DEFAULT 5 CHECK (max_agents > 0),
  max_approval_requests integer NOT NULL DEFAULT 5 CHECK (max_approval_requests >= 0),
  cancel_requested_at   timestamptz,
  created_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at            timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE wf.tasks (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  objective_id           uuid NOT NULL REFERENCES wf.objectives(id),
  project_id             text NOT NULL,
  idempotency_key        text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  description            text NOT NULL CHECK (length(description) BETWEEN 1 AND 8000),
  instructions           text NOT NULL DEFAULT '' CHECK (length(instructions) <= 32000),
  agent_definition_id    text NOT NULL CHECK (agent_definition_id ~ '^[a-z][a-z0-9-]{1,63}$'),
  priority               integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -1000 AND 1000),
  status                 wf.task_status NOT NULL DEFAULT 'PENDING',
  input_refs             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(input_refs) = 'array' AND pg_column_size(input_refs) <= 65536),
  output_refs            jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(output_refs) = 'array' AND pg_column_size(output_refs) <= 65536),
  -- Three separate retry counters (ADR-0012) plus the unstarted-expiry guard (ADR-0015).
  task_attempt           integer NOT NULL DEFAULT 0,
  max_task_attempts      integer NOT NULL DEFAULT 3 CHECK (max_task_attempts > 0),
  provider_attempt       integer NOT NULL DEFAULT 0,
  max_provider_attempts  integer NOT NULL DEFAULT 5 CHECK (max_provider_attempts > 0),
  correction_round       integer NOT NULL DEFAULT 0,
  max_correction_rounds  integer NOT NULL DEFAULT 3 CHECK (max_correction_rounds >= 0),
  unstarted_expiries     integer NOT NULL DEFAULT 0,
  max_unstarted_expiries integer NOT NULL DEFAULT 3 CHECK (max_unstarted_expiries > 0),
  lease_owner            text,
  lease_expires_at       timestamptz,
  fence_token            bigint,
  verification_method    wf.verification_method NOT NULL,
  completion_kind        wf.completion_kind,
  blocked_reason         wf.blocked_reason,
  blocked_detail         text CHECK (length(blocked_detail) <= 2000),
  failure                jsonb CHECK (pg_column_size(failure) <= 16384),
  cancel_reason          text CHECK (length(cancel_reason) <= 2000),
  created_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at             timestamptz,
  finished_at            timestamptz,
  UNIQUE (objective_id, idempotency_key),
  CHECK (task_attempt BETWEEN 0 AND max_task_attempts),
  CHECK (provider_attempt BETWEEN 0 AND max_provider_attempts),
  CHECK (correction_round BETWEEN 0 AND max_correction_rounds),
  CHECK (unstarted_expiries BETWEEN 0 AND max_unstarted_expiries),
  -- A lease exists exactly while a worker holds the task.
  CHECK ((status IN ('CLAIMED','IN_PROGRESS')) = (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK (status NOT IN ('CLAIMED','IN_PROGRESS') OR fence_token IS NOT NULL),
  CHECK ((status = 'BLOCKED') = (blocked_reason IS NOT NULL)),
  CHECK ((status = 'COMPLETED') = (completion_kind IS NOT NULL)),
  CHECK (status <> 'FAILED' OR failure IS NOT NULL),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
);
CREATE INDEX tasks_ready_idx ON wf.tasks (priority DESC, created_at) WHERE status = 'READY';
CREATE INDEX tasks_objective_idx ON wf.tasks (objective_id);
CREATE INDEX tasks_lease_idx ON wf.tasks (lease_expires_at) WHERE status IN ('CLAIMED','IN_PROGRESS');

CREATE TABLE wf.task_dependencies (
  task_id     uuid NOT NULL REFERENCES wf.tasks(id),
  depends_on  uuid NOT NULL REFERENCES wf.tasks(id),
  PRIMARY KEY (task_id, depends_on),
  CHECK (task_id <> depends_on)
);
CREATE INDEX task_dependencies_rev_idx ON wf.task_dependencies (depends_on);

-- Static: which status changes exist at all. Guards for each live in the trigger.
CREATE TABLE wf.task_transition_rules (
  from_status wf.task_status NOT NULL,
  to_status   wf.task_status NOT NULL,
  note        text NOT NULL,
  PRIMARY KEY (from_status, to_status)
);
INSERT INTO wf.task_transition_rules VALUES
  ('PENDING','READY','all dependencies COMPLETED'),
  ('PENDING','BLOCKED','upstream failed (ADR-0004)'),
  ('READY','CLAIMED','atomic claim with a new fence token'),
  ('CLAIMED','IN_PROGRESS','execution begins under a live lease'),
  ('CLAIMED','READY','lease expired before start; counts toward max_unstarted_expiries (ADR-0015)'),
  ('IN_PROGRESS','REVIEW','deliverable submitted under a live lease'),
  ('IN_PROGRESS','READY','crash or retryable failure; consumes one task_attempt (ADR-0015)'),
  ('IN_PROGRESS','BLOCKED','provider exhausted, ambiguous side effect, or awaiting approval'),
  ('REVIEW','COMPLETED','accepted: verified, policy pass, or human-approved with caveats'),
  ('REVIEW','READY','correction required and correction budget remains'),
  ('REVIEW','BLOCKED','escalated for a human decision'),
  ('BLOCKED','READY','blocking cause cleared (never for upstream_failed)'),
  ('BLOCKED','COMPLETED','escalated task accepted with caveats by a human (ADR-0010)'),
  ('PENDING','FAILED','explicit failure'),     ('PENDING','CANCELLED','cancellation'),
  ('READY','FAILED','explicit failure'),       ('READY','CANCELLED','cancellation'),
  ('CLAIMED','FAILED','explicit failure'),     ('CLAIMED','CANCELLED','cancellation'),
  ('IN_PROGRESS','FAILED','explicit failure'), ('IN_PROGRESS','CANCELLED','cancellation'),
  ('REVIEW','FAILED','explicit failure'),      ('REVIEW','CANCELLED','cancellation'),
  ('BLOCKED','FAILED','explicit failure'),     ('BLOCKED','CANCELLED','cancellation');

CREATE TABLE wf.task_events (
  id           bigserial PRIMARY KEY,
  task_id      uuid NOT NULL REFERENCES wf.tasks(id),
  objective_id uuid NOT NULL REFERENCES wf.objectives(id),
  event        text NOT NULL,
  from_status  wf.task_status,
  to_status    wf.task_status,
  actor        text NOT NULL DEFAULT current_user,
  at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  detail       jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(detail) <= 16384)
);
CREATE INDEX task_events_task_idx ON wf.task_events (task_id, id);

-- Stored where the producer cannot change it: no producer role has write
-- privileges, and rows are immutable once written.
CREATE TABLE wf.acceptance_criteria (
  task_id    uuid PRIMARY KEY REFERENCES wf.tasks(id),
  criteria   jsonb NOT NULL CHECK (jsonb_typeof(criteria) = 'array' AND jsonb_array_length(criteria) > 0
                                   AND pg_column_size(criteria) <= 32768),
  created_by text NOT NULL DEFAULT current_user,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE wf.approvals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  objective_id uuid NOT NULL REFERENCES wf.objectives(id),
  task_id      uuid REFERENCES wf.tasks(id),
  kind         wf.approval_kind NOT NULL,
  status       wf.approval_status NOT NULL DEFAULT 'PENDING',
  summary      text NOT NULL CHECK (length(summary) BETWEEN 1 AND 4000),
  requested_by text NOT NULL DEFAULT current_user,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by   text,
  decided_at   timestamptz,
  rationale    text CHECK (length(rationale) <= 4000),
  CHECK ((status = 'PENDING') = (decided_by IS NULL AND decided_at IS NULL))
);

CREATE TABLE wf.audit_log (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor   text NOT NULL DEFAULT current_user,
  action  text NOT NULL CHECK (length(action) BETWEEN 1 AND 200),
  subject text CHECK (length(subject) <= 400),
  detail  jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(detail) <= 16384)
);

-- ---------------------------------------------------------------------------
-- Append-only tables
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf.reject_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'WF010';
END $$;

CREATE TRIGGER task_events_append_only BEFORE UPDATE OR DELETE ON wf.task_events
  FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON wf.audit_log
  FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER acceptance_criteria_immutable BEFORE UPDATE OR DELETE ON wf.acceptance_criteria
  FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER task_dependencies_immutable BEFORE UPDATE OR DELETE ON wf.task_dependencies
  FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER tasks_no_delete BEFORE DELETE ON wf.tasks
  FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER transition_rules_static BEFORE INSERT OR UPDATE OR DELETE ON wf.task_transition_rules
  FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

-- ---------------------------------------------------------------------------
-- Task insert: every task starts PENDING with clean counters, in its
-- objective's project.
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf.task_before_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE obj wf.objectives%ROWTYPE;
BEGIN
  SELECT * INTO obj FROM wf.objectives WHERE id = NEW.objective_id;
  IF obj.project_id IS DISTINCT FROM NEW.project_id THEN
    RAISE EXCEPTION 'task project_id % does not match its objective''s project %', NEW.project_id, obj.project_id USING ERRCODE = 'WF020';
  END IF;
  IF obj.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'objective % is %, so no tasks can be added', obj.id, obj.status USING ERRCODE = 'WF021';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.task_attempt <> 0 OR NEW.provider_attempt <> 0 OR NEW.correction_round <> 0
     OR NEW.unstarted_expiries <> 0 OR NEW.lease_owner IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
     OR NEW.fence_token IS NOT NULL OR NEW.completion_kind IS NOT NULL OR NEW.failure IS NOT NULL THEN
    RAISE EXCEPTION 'tasks must be inserted as PENDING with clean counters, no lease and no outcome' USING ERRCODE = 'WF022';
  END IF;
  NEW.created_at := clock_timestamp();
  NEW.updated_at := NEW.created_at;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_before_insert BEFORE INSERT ON wf.tasks FOR EACH ROW EXECUTE FUNCTION wf.task_before_insert();

-- ---------------------------------------------------------------------------
-- The state machine. Every UPDATE of a task passes through here, whatever
-- code issued it.
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf.task_before_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE
  now_ts timestamptz := clock_timestamp();
  pending_deps integer;
BEGIN
  IF OLD.status IN ('COMPLETED','FAILED','CANCELLED') THEN
    RAISE EXCEPTION 'task % is % (terminal) and cannot change', OLD.id, OLD.status USING ERRCODE = 'WF001';
  END IF;

  IF NEW.status <> OLD.status AND NOT EXISTS (
       SELECT 1 FROM wf.task_transition_rules r WHERE r.from_status = OLD.status AND r.to_status = NEW.status) THEN
    RAISE EXCEPTION 'illegal task transition % -> % for task %', OLD.status, NEW.status, OLD.id USING ERRCODE = 'WF000';
  END IF;

  -- Identity, scope and limits are fixed at creation.
  IF NEW.id <> OLD.id OR NEW.objective_id <> OLD.objective_id OR NEW.project_id <> OLD.project_id
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.agent_definition_id <> OLD.agent_definition_id
     OR NEW.verification_method <> OLD.verification_method OR NEW.created_at <> OLD.created_at
     OR NEW.max_task_attempts <> OLD.max_task_attempts OR NEW.max_provider_attempts <> OLD.max_provider_attempts
     OR NEW.max_correction_rounds <> OLD.max_correction_rounds OR NEW.max_unstarted_expiries <> OLD.max_unstarted_expiries THEN
    RAISE EXCEPTION 'task % identity, scope, verification method and limits are immutable', OLD.id USING ERRCODE = 'WF002';
  END IF;

  -- Counters only move forward. provider_attempt restarts with each new claim.
  IF NEW.task_attempt < OLD.task_attempt OR NEW.correction_round < OLD.correction_round
     OR NEW.unstarted_expiries < OLD.unstarted_expiries
     OR (NEW.provider_attempt < OLD.provider_attempt AND NOT (OLD.status = 'READY' AND NEW.status = 'CLAIMED')) THEN
    RAISE EXCEPTION 'task % retry counters cannot decrease', OLD.id USING ERRCODE = 'WF003';
  END IF;

  -- Fence tokens never go back and change only on claim.
  IF OLD.fence_token IS NOT NULL AND (NEW.fence_token IS NULL OR NEW.fence_token < OLD.fence_token) THEN
    RAISE EXCEPTION 'task % fence token cannot decrease or be cleared', OLD.id USING ERRCODE = 'WF004';
  END IF;
  IF NEW.fence_token IS DISTINCT FROM OLD.fence_token AND NOT (OLD.status = 'READY' AND NEW.status = 'CLAIMED') THEN
    RAISE EXCEPTION 'task % fence token can only change when it is claimed', OLD.id USING ERRCODE = 'WF004';
  END IF;

  IF NEW.completion_kind IS DISTINCT FROM OLD.completion_kind AND NEW.status <> 'COMPLETED' THEN
    RAISE EXCEPTION 'completion_kind is set only on completion' USING ERRCODE = 'WF005';
  END IF;

  IF NEW.status = OLD.status THEN
    -- Same-status updates: heartbeat, counters, refs, priority. The holder
    -- and token cannot change, and an expired lease cannot be revived.
    IF NEW.lease_owner IS DISTINCT FROM OLD.lease_owner THEN
      RAISE EXCEPTION 'task % lease owner can only change through a claim', OLD.id USING ERRCODE = 'WF006';
    END IF;
    IF NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at AND OLD.lease_expires_at <= now_ts THEN
      RAISE EXCEPTION 'task % lease has expired and cannot be extended', OLD.id USING ERRCODE = 'WF006';
    END IF;
    IF NEW.blocked_reason IS DISTINCT FROM OLD.blocked_reason OR NEW.failure IS DISTINCT FROM OLD.failure
       OR NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason THEN
      RAISE EXCEPTION 'task % outcome fields change only with a status change', OLD.id USING ERRCODE = 'WF005';
    END IF;
    NEW.updated_at := now_ts;
    RETURN NEW;
  END IF;

  -- Guards per transition.
  IF NEW.status = 'READY' AND OLD.status IN ('PENDING','BLOCKED') THEN
    SELECT count(*) INTO pending_deps
      FROM wf.task_dependencies d JOIN wf.tasks u ON u.id = d.depends_on
     WHERE d.task_id = OLD.id AND u.status <> 'COMPLETED';
    IF pending_deps > 0 THEN
      RAISE EXCEPTION 'task % has % dependencies not COMPLETED', OLD.id, pending_deps USING ERRCODE = 'WF030';
    END IF;
    IF OLD.status = 'BLOCKED' AND OLD.blocked_reason = 'upstream_failed' THEN
      RAISE EXCEPTION 'task % is blocked by a failed upstream task; it can only be cancelled or failed', OLD.id USING ERRCODE = 'WF031';
    END IF;
  END IF;

  IF OLD.status = 'READY' AND NEW.status = 'CLAIMED' THEN
    IF NEW.fence_token IS NULL OR NEW.fence_token <= COALESCE(OLD.fence_token, 0) THEN
      RAISE EXCEPTION 'claim of task % needs a fence token greater than %', OLD.id, OLD.fence_token USING ERRCODE = 'WF032';
    END IF;
    IF NEW.lease_expires_at <= now_ts THEN
      RAISE EXCEPTION 'claim of task % has a lease that is already expired', OLD.id USING ERRCODE = 'WF032';
    END IF;
  END IF;

  IF OLD.status = 'CLAIMED' AND NEW.status = 'IN_PROGRESS' THEN
    IF NEW.lease_owner <> OLD.lease_owner OR OLD.lease_expires_at <= now_ts THEN
      RAISE EXCEPTION 'task % can only start under the live lease of its claimant', OLD.id USING ERRCODE = 'WF033';
    END IF;
    NEW.started_at := now_ts;
  END IF;

  IF OLD.status = 'CLAIMED' AND NEW.status = 'READY' THEN
    IF OLD.lease_expires_at > now_ts THEN
      RAISE EXCEPTION 'task % lease has not expired; it cannot be reclaimed', OLD.id USING ERRCODE = 'WF034';
    END IF;
    IF NEW.unstarted_expiries <> OLD.unstarted_expiries + 1 OR NEW.task_attempt <> OLD.task_attempt THEN
      RAISE EXCEPTION 'unstarted reclaim of task % must add one unstarted expiry and no task attempt', OLD.id USING ERRCODE = 'WF034';
    END IF;
    IF NEW.unstarted_expiries >= NEW.max_unstarted_expiries THEN
      RAISE EXCEPTION 'task % reached max unstarted expiries (%); it must be FAILED', OLD.id, NEW.max_unstarted_expiries USING ERRCODE = 'WF035';
    END IF;
  END IF;

  IF OLD.status = 'IN_PROGRESS' AND NEW.status = 'READY' THEN
    IF NEW.task_attempt <> OLD.task_attempt + 1 THEN
      RAISE EXCEPTION 'requeue of task % must consume exactly one task attempt', OLD.id USING ERRCODE = 'WF036';
    END IF;
    IF NEW.task_attempt >= NEW.max_task_attempts THEN
      RAISE EXCEPTION 'task % reached max task attempts (%); it must be FAILED', OLD.id, NEW.max_task_attempts USING ERRCODE = 'WF035';
    END IF;
  END IF;

  IF OLD.status = 'IN_PROGRESS' AND NEW.status = 'REVIEW' AND OLD.lease_expires_at <= now_ts THEN
    RAISE EXCEPTION 'task % lease expired; the deliverable is rejected as a stale write', OLD.id USING ERRCODE = 'WF037';
  END IF;

  IF OLD.status = 'REVIEW' AND NEW.status = 'READY' THEN
    IF NEW.correction_round <> OLD.correction_round + 1 THEN
      RAISE EXCEPTION 'correction of task % must add exactly one correction round', OLD.id USING ERRCODE = 'WF038';
    END IF;
  END IF;

  IF NEW.status = 'COMPLETED' THEN
    IF NEW.completion_kind = 'verified' AND NEW.verification_method = 'none' THEN
      RAISE EXCEPTION 'task % has verification method none; completion must be policy_pass, not verified', OLD.id USING ERRCODE = 'WF039';
    END IF;
    IF NEW.completion_kind = 'policy_pass' AND NEW.verification_method <> 'none' THEN
      RAISE EXCEPTION 'task % has verification method %; policy_pass applies only to method none', OLD.id, NEW.verification_method USING ERRCODE = 'WF039';
    END IF;
    IF NEW.completion_kind = 'accepted_with_caveats' AND NOT EXISTS (
         SELECT 1 FROM wf.approvals a
          WHERE a.task_id = OLD.id AND a.kind = 'accept_with_caveats' AND a.status = 'APPROVED') THEN
      RAISE EXCEPTION 'task % can be accepted with caveats only after a recorded human approval', OLD.id USING ERRCODE = 'WF040';
    END IF;
    IF OLD.status = 'BLOCKED' AND (OLD.blocked_reason <> 'escalated' OR NEW.completion_kind <> 'accepted_with_caveats') THEN
      RAISE EXCEPTION 'a blocked task completes only when escalated and accepted with caveats' USING ERRCODE = 'WF040';
    END IF;
  END IF;

  IF NEW.status IN ('COMPLETED','FAILED','CANCELLED') THEN
    NEW.finished_at := now_ts;
  END IF;
  IF NEW.status <> 'BLOCKED' THEN
    NEW.blocked_reason := NULL;
    NEW.blocked_detail := NULL;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_before_update BEFORE UPDATE ON wf.tasks FOR EACH ROW EXECUTE FUNCTION wf.task_before_update();

-- Full event history: every insert and status change. SECURITY DEFINER so the
-- history is written whichever role changed the task (no caller can skip it,
-- and no caller needs INSERT on task_events). search_path is pinned and
-- PUBLIC execute is revoked in 0002 (ADR-0013).
CREATE FUNCTION wf.task_after_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO wf.task_events (task_id, objective_id, event, to_status, detail)
    VALUES (NEW.id, NEW.objective_id, 'created', NEW.status, jsonb_build_object('agent', NEW.agent_definition_id));
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO wf.task_events (task_id, objective_id, event, from_status, to_status, detail)
    VALUES (NEW.id, NEW.objective_id, 'transition', OLD.status, NEW.status, jsonb_build_object(
      'fence_token', NEW.fence_token, 'lease_owner', COALESCE(NEW.lease_owner, OLD.lease_owner),
      'task_attempt', NEW.task_attempt, 'provider_attempt', NEW.provider_attempt,
      'correction_round', NEW.correction_round, 'unstarted_expiries', NEW.unstarted_expiries,
      'blocked_reason', NEW.blocked_reason, 'completion_kind', NEW.completion_kind));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_after_change AFTER INSERT OR UPDATE ON wf.tasks FOR EACH ROW EXECUTE FUNCTION wf.task_after_change();

-- ---------------------------------------------------------------------------
-- Dependencies: same objective, added only while the dependent is PENDING,
-- and never forming a cycle. Inserts per objective are serialised so two
-- concurrent edges cannot together form a cycle.
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf.dependency_before_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; u wf.tasks%ROWTYPE;
BEGIN
  SELECT * INTO t FROM wf.tasks WHERE id = NEW.task_id;
  SELECT * INTO u FROM wf.tasks WHERE id = NEW.depends_on;
  IF t.objective_id IS DISTINCT FROM u.objective_id THEN
    RAISE EXCEPTION 'dependencies must stay within one objective' USING ERRCODE = 'WF050';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.deps:' || t.objective_id::text, 0));
  IF t.status <> 'PENDING' THEN
    RAISE EXCEPTION 'dependencies can only be added to a PENDING task (task % is %)', t.id, t.status USING ERRCODE = 'WF051';
  END IF;
  IF EXISTS (
    WITH RECURSIVE reach(id) AS (
      SELECT d.depends_on FROM wf.task_dependencies d WHERE d.task_id = NEW.depends_on
      UNION
      SELECT d.depends_on FROM wf.task_dependencies d JOIN reach r ON d.task_id = r.id
    )
    SELECT 1 FROM reach WHERE id = NEW.task_id
  ) THEN
    RAISE EXCEPTION 'dependency % -> % would create a cycle', NEW.task_id, NEW.depends_on USING ERRCODE = 'WF052';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_dependencies_before_insert BEFORE INSERT ON wf.task_dependencies
  FOR EACH ROW EXECUTE FUNCTION wf.dependency_before_insert();

-- ---------------------------------------------------------------------------
-- Approvals: requested as PENDING; decided once, only by a member of
-- wf_human, and the decider is stamped by the database, not by the caller.
-- ---------------------------------------------------------------------------
CREATE FUNCTION wf.approval_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approvals cannot be deleted' USING ERRCODE = 'WF060';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'approvals are created PENDING; nothing is approved at creation' USING ERRCODE = 'WF061';
    END IF;
    NEW.requested_by := current_user;
    NEW.requested_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'approval % was already decided' , OLD.id USING ERRCODE = 'WF062';
  END IF;
  IF NEW.id <> OLD.id OR NEW.objective_id <> OLD.objective_id OR NEW.task_id IS DISTINCT FROM OLD.task_id
     OR NEW.kind <> OLD.kind OR NEW.summary <> OLD.summary OR NEW.requested_by <> OLD.requested_by
     OR NEW.requested_at <> OLD.requested_at THEN
    RAISE EXCEPTION 'only the decision of an approval can change' USING ERRCODE = 'WF063';
  END IF;
  IF NEW.status NOT IN ('APPROVED','REJECTED') THEN
    RAISE EXCEPTION 'an approval decision is APPROVED or REJECTED' USING ERRCODE = 'WF063';
  END IF;
  IF NOT pg_has_role(current_user, 'wf_human', 'MEMBER') THEN
    RAISE EXCEPTION 'only a human approver (wf_human) can decide approvals; % cannot', current_user USING ERRCODE = 'WF064';
  END IF;
  IF current_user = OLD.requested_by THEN
    RAISE EXCEPTION 'the requester cannot decide their own approval' USING ERRCODE = 'WF065';
  END IF;
  NEW.decided_by := current_user;
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER approvals_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.approvals
  FOR EACH ROW EXECUTE FUNCTION wf.approval_guard();
