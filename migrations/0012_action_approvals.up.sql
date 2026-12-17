-- 0012: approvals bound to an exact action, and single use (ADR-0023).
--   * approvals.tool / approvals.action_hash: an action approval names the
--     tool and the hash of its exact arguments; the person approves that
--     action, not "sending" in general. Immutable like the rest of a request.
--     Action approvals use kind 'irreversible_action' (outside actions).
--   * approval_uses: an approved action is used at most once (primary key).
--     The send tools record the provider's result here; a retry after a crash
--     finds the use, or reconciles with the provider by the approval's key.
--   * request_action_approval / find_action_approval / consume_approval:
--     fenced worker functions. Nothing here can approve anything.
-- Rollback: 0012_action_approvals.down.sql.

ALTER TABLE wf.approvals
  ADD COLUMN tool text CHECK (tool ~ '^[a-z][a-z0-9_]{0,63}$'),
  ADD COLUMN action_hash text CHECK (action_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT approvals_action_pair CHECK ((tool IS NULL) = (action_hash IS NULL));
CREATE INDEX approvals_action_idx ON wf.approvals (objective_id, action_hash);

CREATE OR REPLACE FUNCTION wf.approval_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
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
     OR NEW.tool IS DISTINCT FROM OLD.tool OR NEW.action_hash IS DISTINCT FROM OLD.action_hash THEN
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

CREATE TABLE wf.approval_uses (
  approval_id uuid PRIMARY KEY REFERENCES wf.approvals(id),
  task_id     uuid NOT NULL REFERENCES wf.tasks(id),
  fence_token bigint NOT NULL,
  result      jsonb NOT NULL CHECK (pg_column_size(result) <= 65536),
  used_by     text NOT NULL,
  used_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER approval_uses_append_only BEFORE UPDATE OR DELETE ON wf.approval_uses FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

-- The latest approval for this exact action in the caller's objective.
CREATE FUNCTION wf.find_action_approval(p_task uuid, p_worker text, p_fence bigint, p_action_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; a wf.approvals%ROWTYPE; u wf.approval_uses%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO a FROM wf.approvals WHERE objective_id = t.objective_id AND action_hash = p_action_hash
   ORDER BY requested_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO u FROM wf.approval_uses WHERE approval_id = a.id;
  RETURN jsonb_build_object('id', a.id, 'status', a.status, 'tool', a.tool,
                            'consumedAt', u.used_at, 'result', u.result);
END $$;

-- Ask a person to approve this exact action. A pending request for the same
-- action is reused. The task then waits (BLOCKED awaiting_approval); at the
-- approval cap it is escalated instead and NULL is returned.
CREATE FUNCTION wf.request_action_approval(p_task uuid, p_worker text, p_fence bigint, p_tool text, p_action_hash text, p_summary text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; o wf.objectives%ROWTYPE; n integer; v_approval uuid;
BEGIN
  PERFORM wf._set_actor('request_action_approval', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT id INTO v_approval FROM wf.approvals
   WHERE objective_id = t.objective_id AND action_hash = p_action_hash AND status = 'PENDING'
   ORDER BY requested_at DESC LIMIT 1;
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
    INSERT INTO wf.approvals (objective_id, task_id, kind, summary, tool, action_hash)
    VALUES (t.objective_id, p_task, 'irreversible_action', left(p_summary, 4000), p_tool, p_action_hash)
    RETURNING wf.approvals.id INTO v_approval;
  END IF;
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'awaiting_approval', lease_owner = NULL, lease_expires_at = NULL,
         blocked_detail = 'approval ' || v_approval || ' requested for ' || p_tool, last_clean_end_fence = p_fence
   WHERE wf.tasks.id = p_task;
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN v_approval;
END $$;

-- Record the single use of an approved action, with the provider's result.
CREATE FUNCTION wf.consume_approval(p_task uuid, p_worker text, p_fence bigint, p_approval uuid, p_result jsonb) RETURNS void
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
  INSERT INTO wf.approval_uses (approval_id, task_id, fence_token, result, used_by)
  VALUES (p_approval, p_task, p_fence, COALESCE(p_result, 'null'::jsonb), wf._actor())
  ON CONFLICT (approval_id) DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'approval % was already used', p_approval USING ERRCODE = 'WF099';
  END IF;
END $$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA wf FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  wf.find_action_approval(uuid, text, bigint, text),
  wf.request_action_approval(uuid, text, bigint, text, text, text),
  wf.consume_approval(uuid, text, bigint, uuid, jsonb)
TO wf_worker;
GRANT SELECT ON wf.approval_uses TO wf_orchestrator, wf_human;
