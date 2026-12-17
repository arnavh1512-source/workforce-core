-- 0014: operator console support (ADR-0025).
--   * Approvals bind to the exact CONTENT shown to the person: the request
--     stores content_hash (hash of the exact message, recipients and version);
--     approving must submit that same hash (decided_content_hash) and name the
--     operator (decided_operator); rejecting needs a reason (WF100).
--   * approval_voids: an approval whose content changed (before or after the
--     decision) is void; a void approval can be neither decided nor used.
--   * gate_promotion_requests: the orchestrator asks to move a gate from
--     observe to enforce, with evidence; only a person decides.
--   * operator_document_put: the one write a person makes to project
--     documents (uploaded exports, edited proposals), audited; documents
--     written this way have no task and are always untrusted.
-- Rollback: 0014_operator_console.down.sql.

ALTER TABLE wf.approvals
  ADD COLUMN content_hash text CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN decided_content_hash text CHECK (decided_content_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN decided_operator text CHECK (length(decided_operator) <= 100),
  -- What the person is shown: template, exact body, masked recipient, versions.
  ADD COLUMN action_view jsonb CHECK (pg_column_size(action_view) <= 65536);
GRANT UPDATE (decided_content_hash, decided_operator) ON wf.approvals TO wf_human;

CREATE TABLE wf.approval_voids (
  approval_id uuid PRIMARY KEY REFERENCES wf.approvals(id),
  reason      text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  voided_by   text NOT NULL,
  voided_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER approval_voids_append_only BEFORE UPDATE OR DELETE ON wf.approval_voids FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

CREATE OR REPLACE FUNCTION wf.approval_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'wf'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approvals cannot be deleted' USING ERRCODE = 'WF060';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'approvals are created PENDING; nothing is approved at creation' USING ERRCODE = 'WF061';
    END IF;
    IF NEW.task_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM wf.tasks WHERE id = NEW.task_id AND objective_id = NEW.objective_id) THEN
      RAISE EXCEPTION 'approval task % does not belong to objective %', NEW.task_id, NEW.objective_id USING ERRCODE = 'WF066';
    END IF;
    NEW.requested_by := wf._actor();
    NEW.requested_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'approval % was already decided' , OLD.id USING ERRCODE = 'WF062';
  END IF;
  IF NEW.id <> OLD.id OR NEW.objective_id <> OLD.objective_id OR NEW.task_id IS DISTINCT FROM OLD.task_id
     OR NEW.kind <> OLD.kind OR NEW.summary <> OLD.summary OR NEW.requested_by <> OLD.requested_by
     OR NEW.requested_at <> OLD.requested_at
     OR NEW.tool IS DISTINCT FROM OLD.tool OR NEW.action_hash IS DISTINCT FROM OLD.action_hash
     OR NEW.content_hash IS DISTINCT FROM OLD.content_hash OR NEW.action_view IS DISTINCT FROM OLD.action_view THEN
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
  -- Action approvals (0014): the person approves the exact content they were
  -- shown (its hash), names themselves, and gives a reason to reject.
  IF OLD.action_hash IS NOT NULL THEN
    IF COALESCE(length(trim(NEW.decided_operator)), 0) = 0 THEN
      RAISE EXCEPTION 'a decision on an action approval must name the operator who made it' USING ERRCODE = 'WF100';
    END IF;
    IF NEW.status = 'APPROVED' AND NEW.decided_content_hash IS DISTINCT FROM OLD.content_hash THEN
      RAISE EXCEPTION 'approval %: the approved content hash does not match the content requested; reload and check the message again', OLD.id USING ERRCODE = 'WF100';
    END IF;
    IF NEW.status = 'REJECTED' AND COALESCE(length(trim(NEW.rationale)), 0) = 0 THEN
      RAISE EXCEPTION 'rejecting an action needs a reason' USING ERRCODE = 'WF100';
    END IF;
    IF EXISTS (SELECT 1 FROM wf.approval_voids v WHERE v.approval_id = OLD.id) THEN
      RAISE EXCEPTION 'approval % is void (its content changed); it cannot be decided', OLD.id USING ERRCODE = 'WF100';
    END IF;
  END IF;
  NEW.decided_by := current_user;
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$
;

DROP FUNCTION wf.request_action_approval(uuid, text, bigint, text, text, text);
-- Ask a person to approve this exact action AND content. A pending request
-- for the same action and content is reused; a pending one for the same
-- action with different content is voided first (the person would otherwise
-- be shown stale content).
CREATE FUNCTION wf.request_action_approval(p_task uuid, p_worker text, p_fence bigint, p_tool text, p_action_hash text, p_content_hash text, p_summary text, p_view jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; o wf.objectives%ROWTYPE; n integer; v_approval uuid; stale record;
BEGIN
  PERFORM wf._set_actor('request_action_approval', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  FOR stale IN SELECT a.id FROM wf.approvals a
                WHERE a.objective_id = t.objective_id AND a.action_hash = p_action_hash AND a.status = 'PENDING'
                  AND a.content_hash IS DISTINCT FROM p_content_hash
                  AND NOT EXISTS (SELECT 1 FROM wf.approval_voids v WHERE v.approval_id = a.id) LOOP
    INSERT INTO wf.approval_voids (approval_id, reason, voided_by) VALUES (stale.id, 'content changed before the decision', wf._actor());
  END LOOP;
  SELECT a.id INTO v_approval FROM wf.approvals a
   WHERE a.objective_id = t.objective_id AND a.action_hash = p_action_hash AND a.status = 'PENDING' AND a.content_hash = p_content_hash
     AND NOT EXISTS (SELECT 1 FROM wf.approval_voids v WHERE v.approval_id = a.id)
   ORDER BY a.requested_at DESC LIMIT 1;
  IF v_approval IS NULL THEN
    SELECT * INTO o FROM wf.objectives WHERE wf.objectives.id = t.objective_id;
    SELECT count(*) INTO n FROM wf.approvals WHERE objective_id = t.objective_id;
    IF n >= o.max_approval_requests THEN
      UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated', lease_owner = NULL, lease_expires_at = NULL,
             blocked_detail = 'approval request cap (' || o.max_approval_requests || ') reached', last_clean_end_fence = p_fence
       WHERE wf.tasks.id = p_task;
      PERFORM wf._refresh_objective(t.objective_id);
      RETURN NULL;
    END IF;
    INSERT INTO wf.approvals (objective_id, task_id, kind, summary, tool, action_hash, content_hash, action_view)
    VALUES (t.objective_id, p_task, 'irreversible_action', left(p_summary, 4000), p_tool, p_action_hash, p_content_hash, p_view)
    RETURNING wf.approvals.id INTO v_approval;
  END IF;
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'awaiting_approval', lease_owner = NULL, lease_expires_at = NULL,
         blocked_detail = 'approval ' || v_approval || ' requested for ' || p_tool, last_clean_end_fence = p_fence
   WHERE wf.tasks.id = p_task;
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN v_approval;
END $$;

-- The latest approval for this exact action in the caller's objective, with
-- the content hashes and whether it is void.
CREATE OR REPLACE FUNCTION wf.find_action_approval(p_task uuid, p_worker text, p_fence bigint, p_action_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; a wf.approvals%ROWTYPE; u wf.approval_uses%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO a FROM wf.approvals WHERE objective_id = t.objective_id AND action_hash = p_action_hash
   ORDER BY requested_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO u FROM wf.approval_uses WHERE approval_id = a.id;
  RETURN jsonb_build_object('id', a.id, 'status', a.status, 'tool', a.tool,
                            'consumedAt', u.used_at, 'result', u.result,
                            'contentHash', a.content_hash, 'decidedContentHash', a.decided_content_hash,
                            'voided', EXISTS (SELECT 1 FROM wf.approval_voids v WHERE v.approval_id = a.id));
END $$;

-- Void an approval of the caller's objective (its content changed).
CREATE FUNCTION wf.void_approval(p_task uuid, p_worker text, p_fence bigint, p_approval uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('void_approval', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  IF NOT EXISTS (SELECT 1 FROM wf.approvals WHERE id = p_approval AND objective_id = t.objective_id) THEN
    RAISE EXCEPTION 'approval % is not of this objective', p_approval USING ERRCODE = 'WF099';
  END IF;
  INSERT INTO wf.approval_voids (approval_id, reason, voided_by) VALUES (p_approval, left(p_reason, 1000), wf._actor())
  ON CONFLICT (approval_id) DO NOTHING;
END $$;

-- A void approval is never used.
CREATE OR REPLACE FUNCTION wf.consume_approval(p_task uuid, p_worker text, p_fence bigint, p_approval uuid, p_result jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; a wf.approvals%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('consume_approval', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO a FROM wf.approvals WHERE id = p_approval FOR UPDATE;
  IF NOT FOUND OR a.objective_id <> t.objective_id OR a.action_hash IS NULL THEN
    RAISE EXCEPTION 'approval % is not an action approval of this objective', p_approval USING ERRCODE = 'WF099';
  END IF;
  IF a.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'approval % is %, not APPROVED', p_approval, a.status USING ERRCODE = 'WF099';
  END IF;
  IF EXISTS (SELECT 1 FROM wf.approval_voids v WHERE v.approval_id = p_approval) THEN
    RAISE EXCEPTION 'approval % is void', p_approval USING ERRCODE = 'WF099';
  END IF;
  INSERT INTO wf.approval_uses (approval_id, task_id, fence_token, result, used_by)
  VALUES (p_approval, p_task, p_fence, COALESCE(p_result, 'null'::jsonb), wf._actor())
  ON CONFLICT (approval_id) DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'approval % was already used', p_approval USING ERRCODE = 'WF099';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Gate promotion requests
-- ---------------------------------------------------------------------------
CREATE TABLE wf.gate_promotion_requests (
  id            bigserial PRIMARY KEY,
  gate          text NOT NULL REFERENCES wf.gates(id),
  evidence      text NOT NULL CHECK (length(evidence) BETWEEN 1 AND 4000),
  requested_by  text NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  decided_by    text,
  decided_at    timestamptz,
  decision_note text CHECK (length(decision_note) <= 2000)
);

CREATE FUNCTION wf.request_gate_promotion(p_gate text, p_evidence text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE id_ bigint;
BEGIN
  PERFORM wf._set_actor('request_gate_promotion', NULL);
  IF NOT EXISTS (SELECT 1 FROM wf.gates WHERE id = p_gate AND mode = 'observe') THEN
    RAISE EXCEPTION 'gate % is not in observe mode', p_gate USING ERRCODE = 'WF095';
  END IF;
  INSERT INTO wf.gate_promotion_requests (gate, evidence, requested_by) VALUES (p_gate, p_evidence, wf._actor()) RETURNING id INTO id_;
  RETURN id_;
END $$;

-- A person decides; approving moves the gate to enforce through set_gate_mode.
CREATE FUNCTION wf.decide_gate_promotion(p_request bigint, p_decision text, p_note text, p_operator text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE r wf.gate_promotion_requests%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('decide_gate_promotion', p_operator);
  SELECT * INTO r FROM wf.gate_promotion_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR r.status <> 'PENDING' THEN
    RAISE EXCEPTION 'gate promotion request % is not pending', p_request USING ERRCODE = 'WF095';
  END IF;
  IF p_decision NOT IN ('APPROVED','REJECTED') OR COALESCE(length(trim(p_note)), 0) = 0 OR COALESCE(length(trim(p_operator)), 0) = 0 THEN
    RAISE EXCEPTION 'a decision is APPROVED or REJECTED, with a note and the operator' USING ERRCODE = 'WF095';
  END IF;
  UPDATE wf.gate_promotion_requests SET status = p_decision, decided_by = wf._actor(), decided_at = clock_timestamp(), decision_note = left(p_note, 2000)
   WHERE id = p_request;
  IF p_decision = 'APPROVED' THEN
    PERFORM wf.set_gate_mode(r.gate, 'enforce', 'promotion request ' || p_request || ' by ' || p_operator || ': ' || p_note);
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'gate_promotion_decided', r.gate, jsonb_build_object('request', p_request, 'decision', p_decision, 'note', p_note, 'operator', p_operator));
END $$;

-- ---------------------------------------------------------------------------
-- Operator writes to project documents (uploaded exports, edited proposals)
-- ---------------------------------------------------------------------------
ALTER TABLE wf.project_documents
  ALTER COLUMN objective_id DROP NOT NULL,
  ALTER COLUMN source_task DROP NOT NULL,
  ALTER COLUMN fence_token DROP NOT NULL,
  ADD CONSTRAINT project_documents_task_or_operator CHECK (
    (source_task IS NULL) = (objective_id IS NULL) AND (source_task IS NULL) = (fence_token IS NULL));

CREATE FUNCTION wf.operator_document_put(p_project text, p_kind text, p_key text, p_expected_version integer, p_content jsonb, p_operator text, p_note text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE head integer;
BEGIN
  PERFORM wf._set_actor('operator_document_put', p_operator);
  IF p_kind NOT IN ('import', 'proposal') THEN
    RAISE EXCEPTION 'an operator may write only imports and proposals, not %', p_kind USING ERRCODE = 'WF092';
  END IF;
  IF COALESCE(length(trim(p_operator)), 0) = 0 THEN
    RAISE EXCEPTION 'operator writes must name the operator' USING ERRCODE = 'WF092';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.doc:' || p_project || ':' || p_kind || ':' || p_key, 0));
  SELECT COALESCE(max(version), 0) INTO head FROM wf.project_documents WHERE project_id = p_project AND kind = p_kind AND key = p_key;
  IF head <> p_expected_version THEN
    RAISE EXCEPTION 'write conflict on document %/%: expected version %, current version %', p_kind, p_key, p_expected_version, head
      USING ERRCODE = 'WF098', DETAIL = json_build_object('current_version', head)::text;
  END IF;
  INSERT INTO wf.project_documents (project_id, kind, key, version, content, checksum, trust, objective_id, source_task, fence_token, worker, created_by)
  VALUES (p_project, p_kind, p_key, head + 1, p_content, md5(p_content::text), 'untrusted', NULL, NULL, NULL, 'operator', wf._actor());
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'operator_document_put', p_project || ':' || p_kind || ':' || p_key,
          jsonb_build_object('version', head + 1, 'operator', p_operator, 'note', p_note, 'checksum', md5(p_content::text)));
  RETURN head + 1;
END $$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA wf FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  wf.request_action_approval(uuid, text, bigint, text, text, text, text, jsonb),
  wf.void_approval(uuid, text, bigint, uuid, text)
TO wf_worker;
GRANT EXECUTE ON FUNCTION wf.request_gate_promotion(text, text) TO wf_orchestrator;
GRANT EXECUTE ON FUNCTION wf.decide_gate_promotion(bigint, text, text, text), wf.operator_document_put(text, text, text, integer, jsonb, text, text) TO wf_human;
GRANT SELECT ON wf.approval_voids, wf.gate_promotion_requests TO wf_orchestrator, wf_human;
-- The console lists blocked tasks with their upstream (listBlockedTasks) as wf_human.
GRANT SELECT ON wf.task_dependencies TO wf_human;
