-- Back to 0074. The checks go; files are untouched.
DROP FUNCTION wf.ws_file_checks(text, uuid[]), wf.ws_file_check_set(text, uuid, integer, boolean, integer, jsonb, jsonb, text, text[]), wf.ws_file_check(text, uuid),
  wf._fc_json(wf.ws_users, uuid, text, uuid), wf._fc_share(text[], text[]), wf._fc_of(wf.ws_users, uuid);
DROP TABLE wf.ws_file_checks;
DROP FUNCTION wf._fc_sketch_ok(text[]);
