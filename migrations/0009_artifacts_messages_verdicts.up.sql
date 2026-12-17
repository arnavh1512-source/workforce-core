-- 0009: M4 shared artifacts, structured messages, artifact-bound verdicts,
-- verification gates (observe mode), correction loops with oscillation and
-- repeated-failure detection, and escalation with a proposed best attempt.
-- See ADR-0022.
--   * artifacts: named per objective, versioned, immutable versions. Writes
--     name the version they expect; a mismatch is a conflict (WF091), never a
--     silent overwrite. Access: the creating task (owner) plus explicit grants.
--   * messages: typed (no free-form chatter), payload shape checked by the
--     database, sender stamped by the database, correlation ids, a cap per
--     objective, append-only.
--   * verdicts bind to an output version, and through it to the artifact
--     versions that deliverable included. A verdict on anything but the
--     current version is refused (WF094); a deliverable whose artifacts moved
--     after submission is voided and sent back for correction.
--   * gates: every verdict names a gate. New gates start in observe mode and
--     only record observations; only a person can switch a gate to enforce.
--   * fail decisions are checked for oscillation (the same deliverable as an
--     earlier failed one) and repeated failure (the same failed criteria two
--     rounds running); both escalate at once instead of using more rounds.
-- Rollback: 0009_artifacts_messages_verdicts.down.sql.

-- ---------------------------------------------------------------------------
-- Objectives: message cap
-- ---------------------------------------------------------------------------
ALTER TABLE wf.objectives ADD COLUMN max_messages integer NOT NULL DEFAULT 200 CHECK (max_messages > 0);
COMMENT ON COLUMN wf.objectives.max_messages IS 'messages agents may send over the objective''s life (no unbounded chatter)';

CREATE OR REPLACE FUNCTION wf.objective_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'objectives cannot be deleted' USING ERRCODE = 'WF010';
  END IF;
  IF OLD.status IN ('COMPLETED','FAILED','CANCELLED') THEN
    RAISE EXCEPTION 'objective % is % (terminal) and cannot change', OLD.id, OLD.status USING ERRCODE = 'WF001';
  END IF;
  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.statement <> OLD.statement
     OR NEW.hard_constraints <> OLD.hard_constraints OR NEW.max_cost_usd <> OLD.max_cost_usd
     OR NEW.max_tasks <> OLD.max_tasks OR NEW.max_agents <> OLD.max_agents
     OR NEW.max_approval_requests <> OLD.max_approval_requests OR NEW.created_at <> OLD.created_at
     OR NEW.max_agent_spawns <> OLD.max_agent_spawns OR NEW.agents_spawned < OLD.agents_spawned
     OR NEW.max_messages <> OLD.max_messages THEN
    RAISE EXCEPTION 'objective % statement, hard constraints, scope and budgets are immutable', OLD.id USING ERRCODE = 'WF002';
  END IF;
  IF OLD.cancel_requested_at IS NOT NULL AND NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at THEN
    RAISE EXCEPTION 'objective % cancellation request cannot be withdrawn or changed', OLD.id USING ERRCODE = 'WF002';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Verification gates
-- ---------------------------------------------------------------------------
CREATE TABLE wf.gates (
  id          text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_-]{0,63}$'),
  method      wf.verification_method NOT NULL,
  mode        text NOT NULL DEFAULT 'observe' CHECK (mode IN ('observe','enforce')),
  created_by  text NOT NULL DEFAULT current_user,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by  text,
  changed_at  timestamptz,
  change_note text
);
-- Existing deterministic gates keep enforcing (the M2/M3 behaviour). The
-- model-based verifier gate starts in observe mode: it has never been
-- measured against a real model (ADR-0019).
INSERT INTO wf.gates (id, method, mode, created_by) VALUES
  ('none', 'none', 'enforce', 'migration 0009'),
  ('schema', 'schema', 'enforce', 'migration 0009'),
  ('acceptance_checks', 'acceptance_checks', 'enforce', 'migration 0009'),
  ('human', 'human', 'enforce', 'migration 0009'),
  ('verifier_agent', 'verifier_agent', 'observe', 'migration 0009');

CREATE FUNCTION wf.gate_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'gates cannot be deleted' USING ERRCODE = 'WF010';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.mode <> 'observe' AND NEW.created_by <> 'migration 0009' THEN
      RAISE EXCEPTION 'a new gate starts in observe mode' USING ERRCODE = 'WF095';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.method <> OLD.method OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'only a gate''s mode can change' USING ERRCODE = 'WF095';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gates_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.gates FOR EACH ROW EXECUTE FUNCTION wf.gate_guard();

CREATE FUNCTION wf.register_gate(p_id text, p_method wf.verification_method) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('register_gate', NULL);
  INSERT INTO wf.gates (id, method, mode, created_by) VALUES (p_id, p_method, 'observe', wf._actor());
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'gate_registered', p_id, jsonb_build_object('method', p_method, 'mode', 'observe'));
END $$;

-- Only a person switches a gate between observe and enforce.
CREATE FUNCTION wf.set_gate_mode(p_id text, p_mode text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('set_gate_mode', NULL);
  IF COALESCE(length(trim(p_note)), 0) = 0 THEN
    RAISE EXCEPTION 'changing a gate''s mode needs a note (for example the measured recall)' USING ERRCODE = 'WF095';
  END IF;
  UPDATE wf.gates SET mode = p_mode, changed_by = wf._actor(), changed_at = clock_timestamp(), change_note = left(p_note, 2000)
   WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown gate %', p_id USING ERRCODE = 'WF095';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'gate_mode_changed', p_id, jsonb_build_object('mode', p_mode, 'note', p_note, 'session_user', session_user));
END $$;

-- Outputs and verdicts record the versions they are bound to.
ALTER TABLE wf.task_outputs
  ADD COLUMN artifact_versions jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(artifact_versions) = 'object'),
  ADD COLUMN deliverable_checksum text;

ALTER TABLE wf.verdicts
  ADD COLUMN gate text REFERENCES wf.gates(id),
  ADD COLUMN enforced boolean NOT NULL DEFAULT true,
  ADD COLUMN decision text CHECK (decision IN ('pass','fail','escalate','void','accepted_with_caveats')),
  ADD COLUMN failed_criteria text[] NOT NULL DEFAULT '{}',
  ADD COLUMN artifact_versions jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(artifact_versions) = 'object');

-- ---------------------------------------------------------------------------
-- Shared artifacts
-- ---------------------------------------------------------------------------
CREATE TABLE wf.artifacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  objective_id uuid NOT NULL REFERENCES wf.objectives(id),
  name         text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9._/-]{0,127}$'),
  owner_task   uuid NOT NULL REFERENCES wf.tasks(id),
  head_version integer NOT NULL CHECK (head_version >= 1),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (objective_id, name)
);

CREATE TABLE wf.artifact_versions (
  artifact_id uuid NOT NULL REFERENCES wf.artifacts(id),
  version     integer NOT NULL CHECK (version >= 1),
  content     jsonb NOT NULL CHECK (pg_column_size(content) <= 262144),
  checksum    text NOT NULL,
  -- untrusted when written by a task that worked from untrusted content;
  -- reading an untrusted version taints the reader (ADR-0007)
  trust       text NOT NULL CHECK (trust IN ('trusted','untrusted')),
  source_task uuid NOT NULL REFERENCES wf.tasks(id),
  fence_token bigint NOT NULL,
  worker      text NOT NULL,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (artifact_id, version)
);
CREATE INDEX artifact_versions_source_idx ON wf.artifact_versions (source_task);

-- Grants are by name, so a plan can grant access before the artifact exists.
CREATE TABLE wf.artifact_grants (
  objective_id  uuid NOT NULL REFERENCES wf.objectives(id),
  artifact_name text NOT NULL CHECK (artifact_name ~ '^[a-z0-9][a-z0-9._/-]{0,127}$'),
  task_id       uuid NOT NULL REFERENCES wf.tasks(id),
  access        text NOT NULL CHECK (access IN ('read','write')),
  granted_by    text NOT NULL,
  granted_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (objective_id, artifact_name, task_id)
);

CREATE TRIGGER artifact_versions_immutable BEFORE UPDATE OR DELETE ON wf.artifact_versions FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
CREATE TRIGGER artifact_grants_immutable BEFORE UPDATE OR DELETE ON wf.artifact_grants FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

CREATE FUNCTION wf.artifact_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'artifacts cannot be deleted' USING ERRCODE = 'WF010';
  END IF;
  IF NEW.id <> OLD.id OR NEW.objective_id <> OLD.objective_id OR NEW.name <> OLD.name
     OR NEW.owner_task <> OLD.owner_task OR NEW.created_at <> OLD.created_at
     OR NEW.head_version <> OLD.head_version + 1 THEN
    RAISE EXCEPTION 'an artifact only moves forward one version at a time' USING ERRCODE = 'WF091';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER artifacts_guard BEFORE UPDATE OR DELETE ON wf.artifacts FOR EACH ROW EXECUTE FUNCTION wf.artifact_guard();

-- 'write', 'read' or NULL. The owner (creating task) may write.
CREATE FUNCTION wf._artifact_access(p_task uuid, p_objective uuid, p_name text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM wf.artifacts a WHERE a.objective_id = p_objective AND a.name = p_name AND a.owner_task = p_task) THEN 'write'
    ELSE (SELECT g.access FROM wf.artifact_grants g
           WHERE g.objective_id = p_objective AND g.artifact_name = p_name AND g.task_id = p_task)
  END
$$;

-- The output version that counts as a task's deliverable: the latest one a
-- person accepted or an enforcing gate passed; otherwise the latest output.
CREATE FUNCTION wf._delivered_version(p_task uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT COALESCE(
    (SELECT v.output_version FROM wf.verdicts v
      WHERE v.task_id = p_task AND v.enforced AND v.decision IN ('pass','accepted_with_caveats')
      ORDER BY v.id DESC LIMIT 1),
    (SELECT max(version) FROM wf.task_outputs WHERE task_id = p_task))
$$;

-- A task may read an artifact it owns or was granted, and also the exact
-- version bound into the delivered output of one of its direct dependencies.
CREATE FUNCTION wf._can_read_artifact(p_task uuid, p_artifact uuid, p_version integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT EXISTS (SELECT 1 FROM wf.artifacts a JOIN wf.tasks t ON t.id = p_task
                  WHERE a.id = p_artifact AND wf._artifact_access(p_task, t.objective_id, a.name) IS NOT NULL)
      OR (p_version IS NOT NULL AND EXISTS (
            SELECT 1 FROM wf.task_dependencies d
              JOIN wf.task_outputs o ON o.task_id = d.depends_on AND o.version = wf._delivered_version(d.depends_on)
             WHERE d.task_id = p_task AND (o.artifact_versions ->> p_artifact::text)::integer = p_version))
$$;

-- Create an artifact (version 1). Needs a write grant on the name; the
-- creating task becomes its owner. An existing name is never overwritten.
CREATE FUNCTION wf.artifact_create(p_task uuid, p_worker text, p_fence bigint, p_name text, p_content jsonb, p_trust text)
RETURNS TABLE (artifact_id uuid, version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; aid uuid;
BEGIN
  PERFORM wf._set_actor('artifact_create', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  IF COALESCE((SELECT g.access FROM wf.artifact_grants g
                WHERE g.objective_id = t.objective_id AND g.artifact_name = p_name AND g.task_id = p_task), '') <> 'write' THEN
    RAISE EXCEPTION 'task % has no write grant for artifact "%"', p_task, p_name USING ERRCODE = 'WF092';
  END IF;
  INSERT INTO wf.artifacts (objective_id, name, owner_task, head_version)
  VALUES (t.objective_id, p_name, p_task, 1)
  ON CONFLICT (objective_id, name) DO NOTHING
  RETURNING id INTO aid;
  IF aid IS NULL THEN
    RAISE EXCEPTION 'artifact "%" already exists in this objective; write a new version instead', p_name USING ERRCODE = 'WF090';
  END IF;
  INSERT INTO wf.artifact_versions (artifact_id, version, content, checksum, trust, source_task, fence_token, worker, created_by)
  VALUES (aid, 1, p_content, md5(p_content::text), p_trust, p_task, p_fence, p_worker, wf._actor());
  RETURN QUERY SELECT aid, 1;
END $$;

-- Write a new version. The caller names the version it read; if another
-- writer got there first the write is refused with the current version.
CREATE FUNCTION wf.artifact_write(p_task uuid, p_worker text, p_fence bigint, p_name text, p_expected_version integer, p_content jsonb, p_trust text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; a wf.artifacts%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('artifact_write', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO a FROM wf.artifacts WHERE objective_id = t.objective_id AND name = p_name FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'artifact "%" does not exist', p_name USING ERRCODE = 'WF093';
  END IF;
  IF COALESCE(wf._artifact_access(p_task, t.objective_id, p_name), '') <> 'write' THEN
    RAISE EXCEPTION 'task % may not write artifact "%"', p_task, p_name USING ERRCODE = 'WF092';
  END IF;
  IF a.head_version <> p_expected_version THEN
    RAISE EXCEPTION 'write conflict on artifact "%": expected version %, current version %', p_name, p_expected_version, a.head_version
      USING ERRCODE = 'WF091', DETAIL = json_build_object('current_version', a.head_version)::text;
  END IF;
  INSERT INTO wf.artifact_versions (artifact_id, version, content, checksum, trust, source_task, fence_token, worker, created_by)
  VALUES (a.id, a.head_version + 1, p_content, md5(p_content::text), p_trust, p_task, p_fence, p_worker, wf._actor());
  UPDATE wf.artifacts SET head_version = a.head_version + 1 WHERE id = a.id;
  RETURN a.head_version + 1;
END $$;

-- Read one version (default: the current one).
CREATE FUNCTION wf.artifact_read(p_task uuid, p_worker text, p_fence bigint, p_name text, p_version integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; a wf.artifacts%ROWTYPE; v wf.artifact_versions%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO a FROM wf.artifacts WHERE objective_id = t.objective_id AND name = p_name;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'artifact "%" does not exist', p_name USING ERRCODE = 'WF093';
  END IF;
  IF NOT wf._can_read_artifact(p_task, a.id, COALESCE(p_version, -1)) THEN
    RAISE EXCEPTION 'task % may not read artifact "%"%', p_task, p_name,
      CASE WHEN p_version IS NULL THEN '' ELSE ' version ' || p_version END USING ERRCODE = 'WF092';
  END IF;
  SELECT * INTO v FROM wf.artifact_versions WHERE artifact_id = a.id AND version = COALESCE(p_version, a.head_version);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'artifact "%" has no version %', p_name, p_version USING ERRCODE = 'WF093';
  END IF;
  RETURN jsonb_build_object('artifactId', a.id, 'name', a.name, 'version', v.version, 'headVersion', a.head_version,
                            'content', v.content, 'checksum', v.checksum, 'trust', v.trust, 'sourceTask', v.source_task,
                            'owner', a.owner_task, 'createdAt', v.created_at);
END $$;

-- Grant a task access to an artifact name in its objective (orchestrator).
CREATE FUNCTION wf.artifact_grant(p_task uuid, p_name text, p_access text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE obj uuid;
BEGIN
  PERFORM wf._set_actor('artifact_grant', NULL);
  SELECT objective_id INTO obj FROM wf.tasks WHERE id = p_task;
  IF obj IS NULL THEN
    RAISE EXCEPTION 'task % not found', p_task USING ERRCODE = 'WF071';
  END IF;
  INSERT INTO wf.artifact_grants (objective_id, artifact_name, task_id, access, granted_by)
  VALUES (obj, p_name, p_task, p_access, wf._actor());
END $$;

-- ---------------------------------------------------------------------------
-- Structured messages
-- ---------------------------------------------------------------------------
CREATE TYPE wf.message_type AS ENUM ('question','answer','handoff','artifact_notice','correction_request','escalation');

-- Exact payload shapes. Unknown keys are refused, so a message cannot carry
-- free-form chatter alongside its typed fields.
CREATE FUNCTION wf._message_payload_ok(p_type wf.message_type, p_payload jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf AS $$
DECLARE req text[]; allowed text[]; k text;
BEGIN
  IF jsonb_typeof(p_payload) <> 'object' THEN RETURN false; END IF;
  CASE p_type
    WHEN 'question' THEN req := ARRAY['question']; allowed := ARRAY['question','options'];
    WHEN 'answer' THEN req := ARRAY['answer']; allowed := req;
    WHEN 'handoff' THEN req := ARRAY['summary']; allowed := ARRAY['summary','artifacts'];
    WHEN 'artifact_notice' THEN req := ARRAY['artifact','version']; allowed := req;
    WHEN 'correction_request' THEN req := ARRAY['outputVersion','round','reasons','failedCriteria']; allowed := req;
    WHEN 'escalation' THEN req := ARRAY['kind','reasons','bestVersion']; allowed := req;
  END CASE;
  IF NOT (p_payload ?& req) THEN RETURN false; END IF;
  FOR k IN SELECT jsonb_object_keys(p_payload) LOOP
    IF NOT (k = ANY (allowed)) THEN RETURN false; END IF;
  END LOOP;
  RETURN CASE p_type
    WHEN 'question' THEN jsonb_typeof(p_payload->'question') = 'string' AND length(p_payload->>'question') BETWEEN 1 AND 2000
                         AND (NOT p_payload ? 'options' OR (jsonb_typeof(p_payload->'options') = 'array' AND jsonb_array_length(p_payload->'options') <= 20))
    WHEN 'answer' THEN jsonb_typeof(p_payload->'answer') = 'string' AND length(p_payload->>'answer') BETWEEN 1 AND 4000
    WHEN 'handoff' THEN jsonb_typeof(p_payload->'summary') = 'string' AND length(p_payload->>'summary') BETWEEN 1 AND 4000
                        AND (NOT p_payload ? 'artifacts' OR jsonb_typeof(p_payload->'artifacts') = 'array')
    WHEN 'artifact_notice' THEN jsonb_typeof(p_payload->'artifact') = 'string' AND jsonb_typeof(p_payload->'version') = 'number'
    WHEN 'correction_request' THEN jsonb_typeof(p_payload->'outputVersion') = 'number' AND jsonb_typeof(p_payload->'round') = 'number'
                                   AND jsonb_typeof(p_payload->'reasons') = 'array' AND jsonb_typeof(p_payload->'failedCriteria') = 'array'
    WHEN 'escalation' THEN p_payload->>'kind' IN ('oscillation','repeated_failure','correction_limit','infeasible','gate_in_observe_mode','manual')
                           AND jsonb_typeof(p_payload->'reasons') = 'array'
                           AND jsonb_typeof(p_payload->'bestVersion') IN ('number','null')
  END;
END $$;

CREATE TABLE wf.messages (
  id             bigserial PRIMARY KEY,
  objective_id   uuid NOT NULL REFERENCES wf.objectives(id),
  task_id        uuid REFERENCES wf.tasks(id),
  sender         text NOT NULL CHECK (sender ~ '^(task:[0-9a-f-]{36}|orchestrator|human:.+)$'),
  recipient      text NOT NULL CHECK (recipient ~ '^(task:[0-9a-f-]{36}|orchestrator|human)$'),
  type           wf.message_type NOT NULL,
  payload        jsonb NOT NULL CHECK (pg_column_size(payload) <= 16384),
  correlation_id text NOT NULL CHECK (length(correlation_id) BETWEEN 1 AND 200),
  in_reply_to    bigint REFERENCES wf.messages(id),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (wf._message_payload_ok(type, payload)),
  CHECK ((type = 'answer') = (in_reply_to IS NOT NULL))
);
CREATE INDEX messages_recipient_idx ON wf.messages (objective_id, recipient, id);
CREATE TRIGGER messages_append_only BEFORE UPDATE OR DELETE ON wf.messages FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

-- Shared insert path: cap, recipient in the same objective, reply threading.
CREATE FUNCTION wf._post_message(p_objective uuid, p_task uuid, p_sender text, p_recipient text, p_type wf.message_type,
                                 p_payload jsonb, p_correlation text, p_in_reply_to bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE o wf.objectives%ROWTYPE; parent wf.messages%ROWTYPE; corr text := p_correlation; id_ bigint;
BEGIN
  SELECT * INTO o FROM wf.objectives WHERE id = p_objective FOR NO KEY UPDATE;
  -- The cap bounds what agents send. Corrections and escalations posted by
  -- the system are exempt, so a full objective can still be escalated.
  IF p_sender LIKE 'task:%' AND (SELECT count(*) FROM wf.messages WHERE objective_id = p_objective AND sender LIKE 'task:%') >= o.max_messages THEN
    RAISE EXCEPTION 'objective % reached its message cap (%)', p_objective, o.max_messages USING ERRCODE = 'WF096';
  END IF;
  IF p_recipient LIKE 'task:%' AND NOT EXISTS (
       SELECT 1 FROM wf.tasks WHERE id::text = substr(p_recipient, 6) AND objective_id = p_objective) THEN
    RAISE EXCEPTION 'recipient % is not a task of objective %', p_recipient, p_objective USING ERRCODE = 'WF097';
  END IF;
  IF p_in_reply_to IS NOT NULL THEN
    SELECT * INTO parent FROM wf.messages WHERE id = p_in_reply_to;
    IF NOT FOUND OR parent.objective_id <> p_objective OR parent.type <> 'question' OR parent.sender <> p_recipient THEN
      RAISE EXCEPTION 'message % is not a question to answer here', p_in_reply_to USING ERRCODE = 'WF097';
    END IF;
    IF corr IS NOT NULL AND corr <> parent.correlation_id THEN
      RAISE EXCEPTION 'a reply keeps the correlation id of its question' USING ERRCODE = 'WF097';
    END IF;
    corr := parent.correlation_id;
  END IF;
  INSERT INTO wf.messages (objective_id, task_id, sender, recipient, type, payload, correlation_id, in_reply_to)
  VALUES (p_objective, p_task, p_sender, p_recipient, p_type, p_payload, COALESCE(corr, gen_random_uuid()::text), p_in_reply_to)
  RETURNING id INTO id_;
  RETURN id_;
END $$;

-- A worker sends a message. The sender is the task it holds, stamped here.
CREATE FUNCTION wf.send_message(p_task uuid, p_worker text, p_fence bigint, p_recipient text, p_type wf.message_type,
                                p_payload jsonb, p_correlation text DEFAULT NULL, p_in_reply_to bigint DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('send_message', p_worker);
  IF p_type NOT IN ('question','answer','handoff','artifact_notice') THEN
    RAISE EXCEPTION 'a task cannot send % messages', p_type USING ERRCODE = 'WF097';
  END IF;
  IF p_recipient = 'task:' || p_task THEN
    RAISE EXCEPTION 'a task cannot message itself' USING ERRCODE = 'WF097';
  END IF;
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  RETURN wf._post_message(t.objective_id, p_task, 'task:' || p_task, p_recipient, p_type, p_payload, p_correlation, p_in_reply_to);
END $$;

-- A worker reads its inbox (messages to the task it holds).
CREATE FUNCTION wf.inbox(p_task uuid, p_worker text, p_fence bigint, p_after bigint DEFAULT 0)
RETURNS TABLE (id bigint, sender text, type wf.message_type, payload jsonb, correlation_id text, in_reply_to bigint, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  RETURN QUERY SELECT m.id, m.sender, m.type, m.payload, m.correlation_id, m.in_reply_to, m.created_at
                 FROM wf.messages m
                WHERE m.objective_id = t.objective_id AND m.recipient = 'task:' || p_task AND m.id > COALESCE(p_after, 0)
                ORDER BY m.id LIMIT 100;
END $$;

-- The orchestrator posts a message (answers, notices; corrections and
-- escalations are posted by review_task itself).
CREATE FUNCTION wf.orchestrator_message(p_objective uuid, p_task uuid, p_recipient text, p_type wf.message_type,
                                        p_payload jsonb, p_correlation text DEFAULT NULL, p_in_reply_to bigint DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('orchestrator_message', NULL);
  IF p_type NOT IN ('answer','artifact_notice','handoff') THEN
    RAISE EXCEPTION 'the orchestrator cannot post % messages directly', p_type USING ERRCODE = 'WF097';
  END IF;
  RETURN wf._post_message(p_objective, p_task, 'orchestrator', p_recipient, p_type, p_payload, p_correlation, p_in_reply_to);
END $$;

-- A person answers a question.
CREATE FUNCTION wf.human_answer(p_question bigint, p_answer text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE q wf.messages%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('human_answer', NULL);
  SELECT * INTO q FROM wf.messages WHERE id = p_question;
  IF NOT FOUND OR q.type <> 'question' OR q.recipient <> 'human' THEN
    RAISE EXCEPTION 'message % is not a question to a person', p_question USING ERRCODE = 'WF097';
  END IF;
  RETURN wf._post_message(q.objective_id, q.task_id, 'human:' || session_user, q.sender, 'answer',
                          jsonb_build_object('answer', p_answer), NULL, p_question);
END $$;

-- ---------------------------------------------------------------------------
-- Outputs and verdicts bound to versions
-- ---------------------------------------------------------------------------
-- A deliverable is the output plus the current versions of every artifact the
-- task wrote. Its checksum covers artifact contents (not version numbers), so
-- the same deliverable written again is recognised.
CREATE OR REPLACE FUNCTION wf.submit_output(p_task uuid, p_worker text, p_fence bigint, p_content jsonb, p_trust text,
                                 p_provider_attempts integer DEFAULT 0) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE v integer; t wf.tasks%ROWTYPE; bound jsonb; art_sum text;
BEGIN
  PERFORM wf._set_actor('submit_output', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT COALESCE(jsonb_object_agg(a.id::text, a.head_version), '{}'),
         COALESCE(string_agg(a.name || '=' || hv.checksum, ',' ORDER BY a.name), '')
    INTO bound, art_sum
    FROM wf.artifacts a JOIN wf.artifact_versions hv ON hv.artifact_id = a.id AND hv.version = a.head_version
   WHERE a.objective_id = t.objective_id
     AND EXISTS (SELECT 1 FROM wf.artifact_versions w WHERE w.artifact_id = a.id AND w.source_task = p_task);
  SELECT COALESCE(max(version), 0) + 1 INTO v FROM wf.task_outputs WHERE task_id = p_task;
  INSERT INTO wf.task_outputs (task_id, version, content, checksum, trust, fence_token, worker, artifact_versions, deliverable_checksum)
  VALUES (p_task, v, p_content, md5(p_content::text), p_trust, p_fence, p_worker, bound, md5(p_content::text || '|' || art_sum));
  UPDATE wf.tasks SET status = 'REVIEW', lease_owner = NULL, lease_expires_at = NULL, last_clean_end_fence = p_fence,
         provider_attempt = LEAST(GREATEST(provider_attempt, p_provider_attempts), max_provider_attempts)
   WHERE id = p_task;
  RETURN v;
END $$;

-- The best attempt to propose to a person: the version whose enforced fail
-- verdict left the fewest criteria unmet (latest on a tie).
CREATE FUNCTION wf._best_attempt(p_task uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT COALESCE(
    (SELECT v.output_version FROM wf.verdicts v
      WHERE v.task_id = p_task AND v.enforced AND v.decision = 'fail'
      ORDER BY cardinality(v.failed_criteria), v.output_version DESC LIMIT 1),
    (SELECT max(version) FROM wf.task_outputs WHERE task_id = p_task))
$$;

CREATE FUNCTION wf._escalate(t wf.tasks, p_kind text, p_reasons jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE best integer := wf._best_attempt(t.id);
BEGIN
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated',
         blocked_detail = left(p_kind || ': ' || COALESCE(p_reasons::text, '[]'), 2000)
   WHERE id = t.id;
  PERFORM wf._post_message(t.objective_id, t.id, 'orchestrator', 'human', 'escalation',
                           jsonb_build_object('kind', p_kind, 'reasons', COALESCE(p_reasons, '[]'), 'bestVersion', best),
                           'escalation:' || t.id || ':' || t.correction_round || ':' || clock_timestamp(), NULL);
END $$;

-- Record an enforcing verdict on a specific output version and act on it.
--   p_output_version must be the task's current output (WF094 otherwise).
--   If an artifact bound into that output moved since submission, the
--   deliverable is void: recorded as such and sent back for correction.
--   pass     -> COMPLETED and dependents promoted
--   fail     -> oscillation or repeated failure: escalate now;
--               otherwise another correction round while rounds remain
--               (with a correction_request message), else escalate
--   escalate -> BLOCKED (escalated) for a person; never cancels anything
-- The gate must be in enforce mode, except for escalate.
CREATE FUNCTION wf.review_task(p_task uuid, p_output_version integer, p_gate text, p_decision text,
                               p_method wf.verification_method, p_reasons jsonb, p_failed_criteria text[])
RETURNS wf.task_status LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; g wf.gates%ROWTYPE; o wf.task_outputs%ROWTYPE; latest integer; moved text[];
        prev wf.verdicts%ROWTYPE; failed text[] := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_failed_criteria, '{}')) x ORDER BY x);
        result wf.task_status; kind text; dec text := p_decision; reasons jsonb := COALESCE(p_reasons, '[]');
BEGIN
  PERFORM wf._set_actor('review_task', NULL);
  IF p_decision NOT IN ('pass','fail','escalate') THEN
    RAISE EXCEPTION 'decision must be pass, fail or escalate' USING ERRCODE = 'WF075';
  END IF;
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status IS DISTINCT FROM 'REVIEW' THEN
    RAISE EXCEPTION 'task % is %, not REVIEW', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_method <> t.verification_method THEN
    RAISE EXCEPTION 'task % is verified by %, not %', p_task, t.verification_method, p_method USING ERRCODE = 'WF077';
  END IF;
  SELECT * INTO g FROM wf.gates WHERE id = p_gate;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown gate %', p_gate USING ERRCODE = 'WF095';
  END IF;
  IF g.method <> t.verification_method THEN
    RAISE EXCEPTION 'gate % verifies by %, task % by %', p_gate, g.method, p_task, t.verification_method USING ERRCODE = 'WF077';
  END IF;
  IF g.mode <> 'enforce' AND p_decision <> 'escalate' THEN
    RAISE EXCEPTION 'gate % is in observe mode: record an observation, or escalate', p_gate USING ERRCODE = 'WF095';
  END IF;
  SELECT max(version) INTO latest FROM wf.task_outputs WHERE task_id = p_task;
  IF p_output_version IS DISTINCT FROM latest THEN
    RAISE EXCEPTION 'verdict is for output version % but the current version is %', p_output_version, latest USING ERRCODE = 'WF094';
  END IF;
  SELECT * INTO o FROM wf.task_outputs WHERE task_id = p_task AND version = latest;

  -- Artifact binding: lock the bound artifacts (id order) and check none moved.
  PERFORM 1 FROM wf.artifacts WHERE id::text IN (SELECT jsonb_object_keys(o.artifact_versions)) ORDER BY id FOR SHARE;
  SELECT array_agg(a.name || ' v' || (o.artifact_versions ->> a.id::text) || ' -> v' || a.head_version ORDER BY a.name)
    INTO moved FROM wf.artifacts a
   WHERE a.id::text IN (SELECT jsonb_object_keys(o.artifact_versions))
     AND a.head_version <> (o.artifact_versions ->> a.id::text)::integer;
  IF moved IS NOT NULL THEN
    dec := 'void';
    reasons := to_jsonb(ARRAY['deliverable is void: artifacts changed after submission: ' || array_to_string(moved, ', ')]);
    failed := '{}';
  END IF;

  INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decided_by, gate, enforced, decision, failed_criteria, artifact_versions)
  VALUES (p_task, latest, p_method, dec = 'pass', reasons, wf._actor(), p_gate, true, dec, failed, o.artifact_versions);

  IF dec = 'pass' THEN
    UPDATE wf.tasks SET status = 'COMPLETED',
           completion_kind = CASE WHEN t.verification_method = 'none' THEN 'policy_pass' ELSE 'verified' END::wf.completion_kind
     WHERE id = p_task;
    PERFORM wf._promote_dependents(p_task);
    result := 'COMPLETED';
  ELSIF dec = 'escalate' THEN
    PERFORM wf._escalate(t, CASE WHEN g.mode <> 'enforce' THEN 'gate_in_observe_mode' ELSE 'infeasible' END, reasons);
    result := 'BLOCKED';
  ELSE
    kind := NULL;
    IF dec = 'fail' THEN
      -- Oscillation: this deliverable is identical to an earlier one that failed.
      IF EXISTS (SELECT 1 FROM wf.task_outputs e JOIN wf.verdicts v ON v.task_id = e.task_id AND v.output_version = e.version
                  WHERE e.task_id = p_task AND e.version < latest AND e.deliverable_checksum = o.deliverable_checksum
                    AND v.enforced AND v.decision = 'fail') THEN
        kind := 'oscillation';
        reasons := reasons || to_jsonb(ARRAY['oscillation: output version ' || latest || ' repeats an earlier failed deliverable']);
      ELSE
        -- Repeated failure: the same criteria failed in the previous round too.
        SELECT * INTO prev FROM wf.verdicts v
         WHERE v.task_id = p_task AND v.enforced AND v.output_version < latest AND v.decision IN ('fail','void')
         ORDER BY v.id DESC LIMIT 1;
        IF FOUND AND prev.decision = 'fail' AND cardinality(failed) > 0 AND prev.failed_criteria = failed THEN
          kind := 'repeated_failure';
          reasons := reasons || to_jsonb(ARRAY['repeated failure: the same criteria failed in two rounds running: ' || array_to_string(failed, ', ')]);
        END IF;
      END IF;
    END IF;
    IF kind IS NULL AND t.correction_round < t.max_correction_rounds THEN
      UPDATE wf.tasks SET status = 'READY', correction_round = correction_round + 1 WHERE id = p_task;
      PERFORM wf._post_message(t.objective_id, t.id, 'orchestrator', 'task:' || t.id, 'correction_request',
                               jsonb_build_object('outputVersion', latest, 'round', t.correction_round + 1,
                                                  'reasons', reasons, 'failedCriteria', to_jsonb(failed)),
                               'correction:' || t.id, NULL);
      result := 'READY';
    ELSE
      PERFORM wf._escalate(t, COALESCE(kind, 'correction_limit'), reasons);
      result := 'BLOCKED';
    END IF;
  END IF;
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN result;
END $$;

-- The M2 signature: a verdict on the current output through the gate named
-- after the task's verification method, with no criterion ids.
CREATE OR REPLACE FUNCTION wf.review_task(p_task uuid, p_decision text, p_method wf.verification_method, p_reasons jsonb)
RETURNS wf.task_status LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT wf.review_task(p_task, (SELECT max(version) FROM wf.task_outputs WHERE task_id = p_task), p_method::text,
                        p_decision, p_method, p_reasons, '{}'::text[]);
$$;

-- Record what a gate concluded without acting on it (observe mode, or a
-- second opinion). Bound to the current output version like any verdict.
CREATE FUNCTION wf.record_observation(p_task uuid, p_output_version integer, p_gate text, p_decision text,
                                      p_reasons jsonb, p_failed_criteria text[]) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; g wf.gates%ROWTYPE; o wf.task_outputs%ROWTYPE; id_ bigint;
BEGIN
  PERFORM wf._set_actor('record_observation', NULL);
  IF p_decision NOT IN ('pass','fail','escalate') THEN
    RAISE EXCEPTION 'decision must be pass, fail or escalate' USING ERRCODE = 'WF075';
  END IF;
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR SHARE;
  IF t.status IS DISTINCT FROM 'REVIEW' THEN
    RAISE EXCEPTION 'task % is %, not REVIEW', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  SELECT * INTO g FROM wf.gates WHERE id = p_gate;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown gate %', p_gate USING ERRCODE = 'WF095';
  END IF;
  SELECT * INTO o FROM wf.task_outputs WHERE task_id = p_task ORDER BY version DESC LIMIT 1;
  IF o.version IS DISTINCT FROM p_output_version THEN
    RAISE EXCEPTION 'observation is for output version % but the current version is %', p_output_version, o.version USING ERRCODE = 'WF094';
  END IF;
  INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decided_by, gate, enforced, decision, failed_criteria, artifact_versions)
  VALUES (p_task, o.version, g.method, p_decision = 'pass', COALESCE(p_reasons, '[]'), wf._actor(), p_gate, false, p_decision,
          ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_failed_criteria, '{}')) x ORDER BY x), o.artifact_versions)
  RETURNING id INTO id_;
  RETURN id_;
END $$;

-- Verdict validity: a verdict speaks only for the versions it was bound to.
-- It is void once any of them is no longer current.
CREATE VIEW wf.verdict_validity AS
  SELECT v.id AS verdict_id, v.task_id, v.output_version, v.gate, v.enforced, v.decision,
         (v.output_version = (SELECT max(version) FROM wf.task_outputs o WHERE o.task_id = v.task_id)
          AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(v.artifact_versions) b JOIN wf.artifacts a ON a.id::text = b.key
                           WHERE a.head_version <> b.value::integer)) AS current
    FROM wf.verdicts v;

-- What a worker sees: as before, plus the delivered version of each input
-- with its bound artifact versions, the latest ENFORCED verdict (observations
-- never steer the producer), and its inbox.
CREATE OR REPLACE FUNCTION wf.task_context(p_task uuid, p_worker text, p_fence bigint) RETURNS jsonb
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
                                          'trust', op.trust, 'content', op.content, 'version', op.version,
                                          'artifacts', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.name, 'version', (op.artifact_versions ->> a.id::text)::integer) ORDER BY a.name)
                                                                   FROM wf.artifacts a WHERE op.artifact_versions ? a.id::text), '[]'))
                       ORDER BY u.created_at, u.id)
        FROM wf.task_dependencies d JOIN wf.tasks u ON u.id = d.depends_on
        JOIN wf.task_outputs op ON op.task_id = u.id AND op.version = wf._delivered_version(u.id)
       WHERE d.task_id = t.id), '[]'),
    'lastVerdict', (SELECT jsonb_build_object('outputVersion', v.output_version, 'passed', v.passed, 'reasons', v.reasons,
                                              'decision', v.decision, 'failedCriteria', to_jsonb(v.failed_criteria))
                      FROM wf.verdicts v WHERE v.task_id = t.id AND v.enforced ORDER BY v.id DESC LIMIT 1),
    'artifacts', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', g.artifact_name, 'access', wf._artifact_access(t.id, t.objective_id, g.artifact_name),
                                                               'headVersion', a.head_version) ORDER BY g.artifact_name)
                             FROM (SELECT artifact_name FROM wf.artifact_grants WHERE task_id = t.id
                                   UNION SELECT name FROM wf.artifacts WHERE owner_task = t.id) g
                             LEFT JOIN wf.artifacts a ON a.objective_id = t.objective_id AND a.name = g.artifact_name), '[]'),
    'messages', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'from', m.sender, 'type', m.type, 'payload', m.payload,
                                                              'correlationId', m.correlation_id) ORDER BY m.id)
                            FROM (SELECT * FROM wf.messages WHERE objective_id = t.objective_id AND recipient = 'task:' || t.id
                                  ORDER BY id DESC LIMIT 20) m), '[]'),
    'checkpoint', (SELECT jsonb_build_object('seq', c.seq, 'state', c.state, 'taint', c.taint, 'fromFence', c.fence_token)
                     FROM wf.task_checkpoints c
                    WHERE c.task_id = t.id AND c.fence_token > COALESCE(t.last_clean_end_fence, 0)
                    ORDER BY c.seq DESC LIMIT 1))
    INTO ctx FROM wf.objectives o WHERE o.id = t.objective_id;
  RETURN ctx;
END $$;

-- A person's decision on a blocked task. accept_with_caveats may name the
-- version to accept (for example the proposed best attempt); it still needs
-- an APPROVED accept_with_caveats approval (WF040) and is recorded as a
-- human verdict on that version, never counted as verified.
CREATE FUNCTION wf.resolve_blocked(p_task uuid, p_decision text, p_note text, p_version integer)
RETURNS wf.task_status
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; caller text := session_user; ver integer; o wf.task_outputs%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('resolve_blocked', NULL);
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status IS DISTINCT FROM 'BLOCKED' THEN
    RAISE EXCEPTION 'task % is %, not BLOCKED', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_version IS NOT NULL AND p_decision <> 'accept_with_caveats' THEN
    RAISE EXCEPTION 'a version is named only when accepting with caveats' USING ERRCODE = 'WF075';
  END IF;
  IF p_decision = 'retry' THEN
    IF t.blocked_reason = 'awaiting_approval' AND COALESCE((
         SELECT a.status FROM wf.approvals a WHERE a.task_id = p_task ORDER BY a.requested_at DESC, a.id DESC LIMIT 1), 'PENDING') <> 'APPROVED' THEN
      RAISE EXCEPTION 'task % is waiting for an approval that has not been granted', p_task USING ERRCODE = 'WF079';
    END IF;
    UPDATE wf.tasks SET status = 'READY' WHERE id = p_task;
  ELSIF p_decision = 'cancel' THEN
    UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = left('decision: ' || COALESCE(p_note, ''), 2000) WHERE id = p_task;
    PERFORM wf._propagate_cancel(p_task, 'decision on ' || p_task);
  ELSIF p_decision = 'fail' THEN
    UPDATE wf.tasks SET status = 'FAILED', failure = jsonb_build_object('reason', 'decision', 'note', p_note) WHERE id = p_task;
    PERFORM wf._propagate_failure(p_task);
  ELSIF p_decision = 'accept_with_caveats' THEN
    ver := COALESCE(p_version, (SELECT max(version) FROM wf.task_outputs WHERE task_id = p_task));
    SELECT * INTO o FROM wf.task_outputs WHERE task_id = p_task AND version = ver;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'task % has no deliverable% to accept', p_task, CASE WHEN p_version IS NULL THEN '' ELSE ' version ' || p_version END
        USING ERRCODE = 'WF078';
    END IF;
    UPDATE wf.tasks SET status = 'COMPLETED', completion_kind = 'accepted_with_caveats' WHERE id = p_task; -- needs an APPROVED approval (WF040)
    INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decided_by, gate, enforced, decision, failed_criteria, artifact_versions)
    VALUES (p_task, ver, 'human', false, jsonb_build_array('accepted with caveats: ' || COALESCE(p_note, '')), wf._actor(),
            'human', true, 'accepted_with_caveats', '{}', o.artifact_versions);
    PERFORM wf._promote_dependents(p_task);
  ELSE
    RAISE EXCEPTION 'decision must be retry, cancel, fail or accept_with_caveats' USING ERRCODE = 'WF075';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'blocked_task_resolved', p_task::text,
          jsonb_build_object('decision', p_decision, 'note', p_note, 'session_user', caller, 'version', ver));
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN (SELECT status FROM wf.tasks WHERE id = p_task);
END $$;

CREATE OR REPLACE FUNCTION wf.resolve_blocked(p_task uuid, p_decision text, p_note text) RETURNS wf.task_status
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT wf.resolve_blocked(p_task, p_decision, p_note, NULL::integer);
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA wf FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  wf.artifact_create(uuid, text, bigint, text, jsonb, text),
  wf.artifact_write(uuid, text, bigint, text, integer, jsonb, text),
  wf.artifact_read(uuid, text, bigint, text, integer),
  wf.send_message(uuid, text, bigint, text, wf.message_type, jsonb, text, bigint),
  wf.inbox(uuid, text, bigint, bigint)
TO wf_worker;

GRANT EXECUTE ON FUNCTION
  wf.artifact_grant(uuid, text, text),
  wf.orchestrator_message(uuid, uuid, text, wf.message_type, jsonb, text, bigint),
  wf.register_gate(text, wf.verification_method),
  wf.review_task(uuid, integer, text, text, wf.verification_method, jsonb, text[]),
  wf.record_observation(uuid, integer, text, text, jsonb, text[])
TO wf_orchestrator;

GRANT EXECUTE ON FUNCTION
  wf.resolve_blocked(uuid, text, text, integer),
  wf.set_gate_mode(text, text, text),
  wf.human_answer(bigint, text)
TO wf_human;

GRANT SELECT ON wf.artifacts, wf.artifact_versions, wf.artifact_grants, wf.messages, wf.gates, wf.verdict_validity
  TO wf_orchestrator, wf_human;
-- The verifier reads deliverables and their artifacts; not earlier verdicts,
-- which would tell it what others concluded (ADR-0016).
GRANT SELECT ON wf.artifacts, wf.artifact_versions TO wf_verifier;
