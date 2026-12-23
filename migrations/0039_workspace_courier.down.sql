-- Rollback of 0039. Every parcel and its history are dropped. Files accepted from a
-- parcel stay, and so do their history, the notices and the admin records.
DROP TRIGGER workspace_returned_copy_guard ON wf.ws_files;
DROP FUNCTION wf.ws_dashboard(text, text);
DROP FUNCTION wf.ws_parcel_counts(text);
DROP FUNCTION wf.ws_parcel_undo(text, bigint);
DROP FUNCTION wf.ws_parcel_withdraw(text, uuid);
DROP FUNCTION wf.ws_parcel_return(text, uuid, text);
DROP FUNCTION wf.ws_parcel_accept(text, uuid, text);
DROP FUNCTION wf.ws_parcel_content(text, uuid);
DROP FUNCTION wf.ws_parcel(text, uuid);
DROP FUNCTION wf.ws_courier(text, text, text, uuid);
DROP FUNCTION wf.ws_parcel_targets(text, text);
DROP FUNCTION wf.ws_parcel_send_request(text, text, text, text, text);
DROP FUNCTION wf.ws_parcel_send_file(text, uuid, text, text);
DROP FUNCTION wf._ws_parcel_json(wf.ws_parcels);
DROP FUNCTION wf._ws_parcel_waiting(wf.ws_parcels);
DROP FUNCTION wf._ws_parcel_side(wf.ws_users, uuid, text);
DROP FUNCTION wf._ws_parcel(wf.ws_users, uuid);
DROP FUNCTION wf._ws_parcel_send(wf.ws_users, text, text, wf.ws_files, text, text);
DROP FUNCTION wf._ws_parcel_tell_sender(wf.ws_users, wf.ws_parcels, text, text);
DROP FUNCTION wf._ws_parcel_notice(uuid, text, text);
DROP FUNCTION wf._ws_department_name(text, text);
DROP FUNCTION wf._ws_parcel_log(wf.ws_users, wf.ws_parcels, text, text, uuid, bigint);
DROP FUNCTION wf._ws_parcel_text(text, integer);
DROP FUNCTION wf._ws_parcel_title(text);
DROP TABLE wf.ws_parcel_changes, wf.ws_parcels;
DROP FUNCTION wf.workspace_returned_copy_guard();
DROP FUNCTION wf.workspace_parcels_guard();
