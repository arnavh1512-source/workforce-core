-- Rollback of 0057: what was changed out there stays changed; the record of it goes. Tools only read again.
DROP FUNCTION wf.ws_link_allow(text, uuid, boolean), wf.ws_result_changes(text, uuid), wf.ws_tool_change_list(text, text), wf.ws_change_decide(text, uuid[], boolean), wf.ws_change_undo(text, uuid),
  wf.wr_can_change(uuid, bigint), wf.wr_prepare(uuid, bigint, jsonb), wf.wr_change_claim(text, numeric), wf.wr_change_key(uuid, bigint), wf.wr_change_done(uuid, bigint, text),
  wf._tc_held(uuid, bigint), wf._tc_json(wf.ws_tool_changes);
DROP TABLE wf.ws_tool_changes;
DROP SEQUENCE wf.ws_tool_change_fence_seq;
DROP FUNCTION wf._tc_ok(text, text, text);
CREATE OR REPLACE FUNCTION wf.ws_links(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', l.id, 'tool', l.tool, 'settings', l.settings, 'status', l.status, 'reason', l.reason,
            'syncedAt', l.synced_at, 'reading', l.wanted_at IS NOT NULL, 'setAt', l.set_at,
            'setBy', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = l.set_by AND u.company = l.company)) ORDER BY l.set_at, l.id), '[]')
            FROM wf.ws_links l WHERE l.company = me.company AND l.department = d.slug AND l.removed_at IS NULL);
END $$;
ALTER TABLE wf.ws_links DROP COLUMN may_change;
