-- What was erased stays erased. The list for restores keeps its older kinds; an erased company's line goes with this
-- step, so after it an older backup would bring that company back (the file beside the backups still has the line).
DROP TRIGGER leaving_id_not_again ON wf.ws_companies;
DROP FUNCTION wf.ws_owner_leaving();
DROP FUNCTION wf.ws_owner_leave_ask(text, text, text);
DROP FUNCTION wf.ws_leave_cancel(text);
DROP FUNCTION wf.ws_leave_ask(text, text);
DROP FUNCTION wf.ws_leave_result(text, uuid);
DROP FUNCTION wf.ws_leave_file(text, uuid);
DROP FUNCTION wf._lv_taking(wf.ws_users);
DROP FUNCTION wf.ws_leave_take(text);
DROP FUNCTION wf.ws_leave_state(text);
DROP FUNCTION wf._lv_files(text);
DROP FUNCTION wf._lv_day(timestamptz);
DROP FUNCTION wf._lv_tell(text, text, text, uuid);
DROP FUNCTION wf._lv_name(text, uuid);
DROP FUNCTION wf._lv_new_company();
ALTER TABLE wf.removals DISABLE TRIGGER removals_append_only;
DELETE FROM wf.removals WHERE kind = 'company';
ALTER TABLE wf.removals ENABLE TRIGGER removals_append_only;
ALTER TABLE wf.removals DROP CONSTRAINT removals_kind_check,
  ADD CONSTRAINT removals_kind_check CHECK (kind IN ('lead', 'dnc', 'diag_client', 'diag_retention'));
DROP TABLE wf.ws_erasures;
DROP TABLE wf.ws_leaving;
