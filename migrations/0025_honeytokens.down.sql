-- Rollback of 0025.
DROP FUNCTION wf.acknowledge_alert(bigint, text, text);
DROP FUNCTION wf.honeytoken_tripped_objective(uuid, text, text, text, text);
DROP FUNCTION wf.honeytoken_tripped(uuid, text, bigint, text, text, text);
DROP FUNCTION wf.honeytokens_for_scan();
DROP FUNCTION wf.rotate_honeytokens(text, jsonb, text);
DROP TABLE wf.security_alerts;
DROP TABLE wf.honeytokens;
