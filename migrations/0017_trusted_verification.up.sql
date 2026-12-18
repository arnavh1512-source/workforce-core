-- 0017: gates of the improvement pass, batch 2 (ADR-0026). Every new gate
-- starts in observe mode; promoting it to enforce needs a person
-- (wf.request_gate_promotion, then wf.decide_gate_promotion, 0014).
--   quorum                 several independent checks must agree on a finding
--   real_check             a task is not done unless a real check ran
--   verifier_independence  the verifier must not use the writer's model and provider
-- Rollback: 0017_trusted_verification.down.sql.
INSERT INTO wf.gates (id, method, mode, created_by) VALUES
  ('quorum', 'verifier_agent', 'observe', 'migration 0017'),
  ('real_check', 'acceptance_checks', 'observe', 'migration 0017'),
  ('verifier_independence', 'verifier_agent', 'observe', 'migration 0017');
