-- Rollback of 0016: the 0015 _escalate (pg_get_functiondef at 0015).
CREATE OR REPLACE FUNCTION wf._escalate(t wf.tasks, p_kind text, p_reasons jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'wf'
AS $$
DECLARE best integer := wf._best_attempt(t.id);
BEGIN
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated',
         blocked_detail = left(p_kind || ': ' || COALESCE(p_reasons::text, '[]'), 2000)
   WHERE id = t.id;
  PERFORM wf._post_message(t.objective_id, t.id, 'orchestrator', 'human', 'escalation',
                           jsonb_build_object('kind', p_kind, 'reasons', COALESCE(p_reasons, '[]'), 'bestVersion', best),
                           'escalation:' || t.id || ':' || t.correction_round || ':' || clock_timestamp(), NULL);
END $$

;

-- and the 0015 message payload rule
CREATE OR REPLACE FUNCTION wf._message_payload_ok(p_type wf.message_type, p_payload jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'wf'
AS $$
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
END $$
;
