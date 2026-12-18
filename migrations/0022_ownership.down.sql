-- Rollback of 0022.
DROP FUNCTION wf.own_complete(text, text, text, text, bigint, jsonb);
DROP FUNCTION wf.own_release(text, text, text, text, bigint);
DROP FUNCTION wf.own_renew(text, text, text, text, bigint, integer);
DROP FUNCTION wf.own_check(text, text, text, text, bigint);
DROP FUNCTION wf.own_claim(text, text, text, text, integer);
DROP TABLE wf.ownership_completions;
DROP FUNCTION wf.ownership_completions_guard();
DROP TABLE wf.ownerships;
