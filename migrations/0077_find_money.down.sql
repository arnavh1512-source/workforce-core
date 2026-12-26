-- Back to 0076. The weeks, the cases and what people said about them go; the files are untouched.
DROP FUNCTION wf.ws_find_home(text), wf.ws_find_undo(text, bigint), wf.ws_find_say(text, uuid, text, date, text), wf.ws_find_give(text, uuid, uuid, date),
  wf.ws_find_case(text, uuid), wf.ws_find_page(text), wf.ws_find_save(text, text, jsonb, jsonb, jsonb, jsonb), wf.ws_find_skip(text, uuid, boolean),
  wf.ws_find_content(text, uuid), wf.ws_find_sources(text),
  wf._fm_put(wf.ws_users, wf.ws_find_cases, jsonb, bigint), wf._fm_case(wf.ws_users, uuid), wf._fm_json(wf.ws_find_cases), wf._fm_seen(jsonb, date, bigint);
DROP TABLE wf.ws_find_skipped, wf.ws_find_log, wf.ws_find_cases, wf.ws_find_weeks;
DELETE FROM wf.ws_notices WHERE kind = 'find_money_case';
