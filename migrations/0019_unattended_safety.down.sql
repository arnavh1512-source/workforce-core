-- Rollback of 0019.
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
DROP FUNCTION wf.request_action_approval_scaled(uuid, text, bigint, text, text, text, text, jsonb, integer);
DROP TABLE wf.approval_signoffs;
DROP FUNCTION wf.approval_signoff_guard();
ALTER TABLE wf.approvals DISABLE TRIGGER USER;
ALTER TABLE wf.approvals DROP COLUMN required_signoffs;
ALTER TABLE wf.approvals ENABLE TRIGGER USER;
ALTER TABLE wf.verdicts DISABLE TRIGGER verdicts_append_only;
ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gate_promotion_requests WHERE gate = 'risk_review';
DELETE FROM wf.verdicts WHERE gate = 'risk_review';
DELETE FROM wf.gates WHERE id = 'risk_review';
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
ALTER TABLE wf.verdicts ENABLE TRIGGER verdicts_append_only;
DROP FUNCTION wf.resolve_maybe_sent(text, text, text, text);
DROP FUNCTION wf.resolve_problem(bigint, text, text);
DROP FUNCTION wf.report_problem(uuid, text, bigint, text, text);
DROP TABLE wf.problem_reports;
