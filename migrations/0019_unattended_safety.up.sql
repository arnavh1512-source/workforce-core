-- 0019: unattended-run safety (improvement pass, batch 5; ADR-0026).
--   * problem_reports: an agent reports a broken tool, missing or unreadable
--     data, an unclear instruction, a wrong check or an unreachable source;
--     it lands on the console's Needs-me page. The text is untrusted.
--   * resolve_maybe_sent: a person decides whether a send whose result is
--     unknown went out. Nothing is resent automatically (ledger, 0007).
--   * approval sign-offs scaled by risk: required_signoffs is set by the
--     system (wf.request_action_approval_scaled); gate risk_review
--     (observe until a person promotes it) enforces the count. Sign-offs are
--     inserted only by wf_human; an agent's approval never counts.
-- Rollback: 0019_unattended_safety.down.sql.

CREATE TABLE wf.problem_reports (
  id           bigserial PRIMARY KEY,
  task_id      uuid NOT NULL REFERENCES wf.tasks(id),
  objective_id uuid NOT NULL REFERENCES wf.objectives(id),
  project_id   text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('tool_broken', 'data_missing', 'unreadable', 'instruction_unclear', 'check_wrong', 'source_unreachable')),
  detail       text NOT NULL CHECK (length(detail) BETWEEN 1 AND 2000),
  trust        text NOT NULL DEFAULT 'untrusted' CHECK (trust = 'untrusted'),
  reported_by  text NOT NULL,
  reported_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_by  text,
  resolved_at  timestamptz,
  resolution   text CHECK (resolution IS NULL OR length(resolution) BETWEEN 1 AND 2000)
);
GRANT SELECT ON wf.problem_reports TO wf_orchestrator, wf_human;

CREATE FUNCTION wf.report_problem(p_task uuid, p_worker text, p_fence bigint, p_kind text, p_detail text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; id_ bigint;
BEGIN
  PERFORM wf._set_actor('report_problem', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  INSERT INTO wf.problem_reports (task_id, objective_id, project_id, kind, detail, reported_by)
  VALUES (p_task, t.objective_id, t.project_id, p_kind, left(p_detail, 2000), wf._actor()) RETURNING id INTO id_;
  RETURN id_;
END $$;
REVOKE EXECUTE ON FUNCTION wf.report_problem(uuid, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.report_problem(uuid, text, bigint, text, text) TO wf_worker;

CREATE FUNCTION wf.resolve_problem(p_id bigint, p_resolution text, p_operator text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('resolve_problem', p_operator);
  IF COALESCE(length(trim(p_resolution)), 0) = 0 OR COALESCE(length(trim(p_operator)), 0) = 0 THEN
    RAISE EXCEPTION 'resolving a problem report needs a note and the operator' USING ERRCODE = 'WF101';
  END IF;
  UPDATE wf.problem_reports SET resolved_by = wf._actor(), resolved_at = clock_timestamp(), resolution = left(p_resolution, 2000)
   WHERE id = p_id AND resolved_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'problem report % is not open', p_id USING ERRCODE = 'WF101'; END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'problem_resolved', p_id::text, jsonb_build_object('resolution', p_resolution, 'operator', p_operator));
END $$;
REVOKE EXECUTE ON FUNCTION wf.resolve_problem(bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.resolve_problem(bigint, text, text) TO wf_human;

-- A person's decision on a send whose outcome is unknown ("maybe sent").
--   sent:     the operation is recorded as done; a retry replays it and never sends again.
--   not_sent: the operation is recorded as failed; a retry may send it once.
CREATE FUNCTION wf.resolve_maybe_sent(p_op_key text, p_outcome text, p_note text, p_operator text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE op wf.tool_operations%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('resolve_maybe_sent', p_operator);
  IF COALESCE(length(trim(p_note)), 0) = 0 OR COALESCE(length(trim(p_operator)), 0) = 0 THEN
    RAISE EXCEPTION 'deciding a maybe-sent operation needs a note and the operator' USING ERRCODE = 'WF101';
  END IF;
  SELECT * INTO op FROM wf.tool_operations WHERE op_key = p_op_key FOR UPDATE;
  IF NOT FOUND OR op.status NOT IN ('AMBIGUOUS', 'STARTED') THEN
    RAISE EXCEPTION 'operation % is not waiting for a decision', p_op_key USING ERRCODE = 'WF101';
  END IF;
  IF p_outcome = 'sent' THEN
    UPDATE wf.tool_operations SET status = 'SUCCEEDED', result = jsonb_build_object('confirmedSentBy', p_operator, 'note', left(p_note, 500)) WHERE op_key = p_op_key;
  ELSIF p_outcome = 'not_sent' THEN
    UPDATE wf.tool_operations SET status = 'FAILED', error = left('confirmed not sent by ' || p_operator || ': ' || p_note, 4000) WHERE op_key = p_op_key;
  ELSE
    RAISE EXCEPTION 'outcome must be sent or not_sent' USING ERRCODE = 'WF101';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'maybe_sent_decided', p_op_key, jsonb_build_object('outcome', p_outcome, 'note', p_note, 'operator', p_operator, 'task', op.task_id, 'tool', op.tool));
END $$;
REVOKE EXECUTE ON FUNCTION wf.resolve_maybe_sent(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.resolve_maybe_sent(text, text, text, text) TO wf_human;

-- Risk-scaled human review.
INSERT INTO wf.gates (id, method, mode, created_by) VALUES ('risk_review', 'human', 'observe', 'migration 0019');
ALTER TABLE wf.approvals ADD COLUMN required_signoffs integer NOT NULL DEFAULT 1 CHECK (required_signoffs BETWEEN 1 AND 3);
CREATE TABLE wf.approval_signoffs (
  approval_id  uuid NOT NULL REFERENCES wf.approvals(id),
  operator     text NOT NULL CHECK (length(trim(operator)) > 0),
  content_hash text NOT NULL,
  signed_by    text NOT NULL DEFAULT current_user,
  signed_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (approval_id, operator)
);
CREATE FUNCTION wf.approval_signoff_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'sign-offs cannot be changed or removed' USING ERRCODE = 'WF101'; END IF;
  IF NOT pg_has_role(current_user, 'wf_human', 'MEMBER') THEN
    RAISE EXCEPTION 'only a person (wf_human) can sign off; % cannot', current_user USING ERRCODE = 'WF101';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM wf.approvals a WHERE a.id = NEW.approval_id AND a.status = 'PENDING' AND a.content_hash = NEW.content_hash) THEN
    RAISE EXCEPTION 'approval % is not pending for that content', NEW.approval_id USING ERRCODE = 'WF101';
  END IF;
  NEW.signed_by := current_user;
  NEW.signed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER approval_signoffs_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.approval_signoffs FOR EACH ROW EXECUTE FUNCTION wf.approval_signoff_guard();
GRANT SELECT ON wf.approval_signoffs TO wf_orchestrator, wf_human;
GRANT INSERT ON wf.approval_signoffs TO wf_human;

-- Request an action approval with the number of sign-offs the system set for
-- its risk (gateway code, never a tool). Same rules as request_action_approval.
CREATE FUNCTION wf.request_action_approval_scaled(p_task uuid, p_worker text, p_fence bigint, p_tool text, p_action_hash text, p_content_hash text, p_summary text, p_view jsonb, p_signoffs integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE id_ uuid;
BEGIN
  -- Read by approval_guard at insert time (this transaction only); it can only raise the count.
  PERFORM set_config('wf.required_signoffs', LEAST(GREATEST(p_signoffs, 1), 3)::text, true);
  id_ := wf.request_action_approval(p_task, p_worker, p_fence, p_tool, p_action_hash, p_content_hash, p_summary, p_view);
  PERFORM set_config('wf.required_signoffs', '', true);
  RETURN id_;
END $$;
REVOKE EXECUTE ON FUNCTION wf.request_action_approval_scaled(uuid, text, bigint, text, text, text, text, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.request_action_approval_scaled(uuid, text, bigint, text, text, text, text, jsonb, integer) TO wf_worker;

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
    -- 0019: the sign-offs the system set for this action's risk (only ever raised from the default 1).
    NEW.required_signoffs := LEAST(3, GREATEST(1, NEW.required_signoffs, COALESCE(NULLIF(current_setting('wf.required_signoffs', true), '')::integer, 1)));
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
     OR NEW.content_hash IS DISTINCT FROM OLD.content_hash OR NEW.action_view IS DISTINCT FROM OLD.action_view
     OR NEW.required_signoffs IS DISTINCT FROM OLD.required_signoffs THEN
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
    -- 0019 (batch 5.5): the number of people is set by the system, not the
    -- agent. While gate risk_review enforces, an approval needs that many
    -- sign-offs from different operators, each on the exact content.
    IF NEW.status = 'APPROVED' AND OLD.required_signoffs > 1 AND (SELECT mode FROM wf.gates WHERE id = 'risk_review') = 'enforce'
       AND (SELECT count(DISTINCT s.operator) FROM wf.approval_signoffs s WHERE s.approval_id = OLD.id AND s.content_hash = OLD.content_hash) < OLD.required_signoffs THEN
      RAISE EXCEPTION 'approval % needs % sign-offs from different people', OLD.id, OLD.required_signoffs USING ERRCODE = 'WF101';
    END IF;
  END IF;
  NEW.decided_by := current_user;
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$
;
