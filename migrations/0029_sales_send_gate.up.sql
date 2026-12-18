-- 0029: the Sales send gate (Sales batch 6; ADR-0034). Nothing here sends:
-- the owner sends each approved draft themselves and then records it with
-- "I sent it manually" (wf.sales_mark_sent_manually).
--   * wf.sales_send_settings: one row per client. enabled is OFF by default:
--     while it is off, a send cannot even be recorded (WF121). Only a person
--     turns it on (wf.sales_send_settings_set, wf_human, with a note; audited).
--   * Always, whatever the gate: the draft must be approved by a person, and
--     the lead must not be on the do-not-contact list (WF117).
--   * Gate sales_send_limits (OBSERVE): the client's daily cap and quiet hours
--     (local time). In observe a breach is recorded as 'send_limits_observed'
--     and allowed; once a person promotes the gate, it is refused (WF122).
--   * Marks for one client run one at a time (a per-client transaction lock),
--     so the daily count cannot race: the irreversible step is single-owner
--     and sequential (ADR-0028).
-- Rollback: 0029_sales_send_gate.down.sql.
CREATE TABLE wf.sales_send_settings (
  project_id   text PRIMARY KEY CHECK (length(project_id) BETWEEN 1 AND 200),
  enabled      boolean NOT NULL DEFAULT false,
  daily_cap    integer NOT NULL DEFAULT 10 CHECK (daily_cap BETWEEN 1 AND 100),
  quiet_start  time NOT NULL DEFAULT '21:00',
  quiet_end    time NOT NULL DEFAULT '09:00',
  time_zone    text NOT NULL DEFAULT 'Asia/Kolkata',
  changed_by   text NOT NULL,
  changed_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  change_note  text NOT NULL CHECK (length(change_note) BETWEEN 1 AND 500)
);

INSERT INTO wf.gates (id, method, mode, created_by) VALUES ('sales_send_limits', 'none', 'observe', 'migration 0029');

CREATE FUNCTION wf.sales_send_settings_set(p_project text, p_enabled boolean, p_daily_cap integer, p_quiet_start time, p_quiet_end time, p_time_zone text, p_by text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF COALESCE(length(trim(p_by)), 0) = 0 OR COALESCE(length(trim(p_note)), 0) = 0 THEN
    RAISE EXCEPTION 'changing send settings needs who and why' USING ERRCODE = 'WF118';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_time_zone) THEN
    RAISE EXCEPTION 'unknown time zone %', p_time_zone USING ERRCODE = 'WF118';
  END IF;
  INSERT INTO wf.sales_send_settings (project_id, enabled, daily_cap, quiet_start, quiet_end, time_zone, changed_by, change_note)
  VALUES (p_project, p_enabled, p_daily_cap, p_quiet_start, p_quiet_end, p_time_zone, p_by, p_note)
  ON CONFLICT (project_id) DO UPDATE SET enabled = EXCLUDED.enabled, daily_cap = EXCLUDED.daily_cap, quiet_start = EXCLUDED.quiet_start,
    quiet_end = EXCLUDED.quiet_end, time_zone = EXCLUDED.time_zone, changed_by = EXCLUDED.changed_by, changed_at = clock_timestamp(), change_note = EXCLUDED.change_note;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'sales_send_settings', p_project, jsonb_build_object('enabled', p_enabled, 'daily_cap', p_daily_cap, 'quiet', p_quiet_start::text || '-' || p_quiet_end::text, 'tz', p_time_zone, 'by', p_by, 'note', p_note));
END $$;

-- Quiet hours may wrap midnight (21:00 to 09:00).
CREATE FUNCTION wf._sales_quiet(p_at timestamptz, s wf.sales_send_settings) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT CASE WHEN s.quiet_start <= s.quiet_end
              THEN (p_at AT TIME ZONE s.time_zone)::time >= s.quiet_start AND (p_at AT TIME ZONE s.time_zone)::time < s.quiet_end
              ELSE (p_at AT TIME ZONE s.time_zone)::time >= s.quiet_start OR (p_at AT TIME ZONE s.time_zone)::time < s.quiet_end END
$$;

CREATE OR REPLACE FUNCTION wf.sales_mark_sent_manually(p_project text, p_draft uuid, p_operator text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE d wf.sales_drafts%ROWTYPE; l wf.sales_leads%ROWTYPE; s wf.sales_send_settings%ROWTYPE; today_n integer; problems text[] := '{}'; now_at timestamptz := clock_timestamp();
BEGIN
  IF COALESCE(length(trim(p_operator)), 0) = 0 THEN RAISE EXCEPTION 'who sent it is required' USING ERRCODE = 'WF118'; END IF;
  -- One mark at a time per client: the count below cannot race.
  PERFORM pg_advisory_xact_lock(hashtext('wf.sales_send'), hashtext(p_project));
  SELECT * INTO s FROM wf.sales_send_settings WHERE project_id = p_project;
  IF NOT FOUND OR NOT s.enabled THEN
    RAISE EXCEPTION 'sending is switched off for this client; a person must turn it on first' USING ERRCODE = 'WF121';
  END IF;
  SELECT * INTO d FROM wf.sales_drafts WHERE id = p_draft AND project_id = p_project FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such draft' USING ERRCODE = 'WF120'; END IF;
  l := wf._sales_lead(p_project, d.lead_id);
  IF l.status = 'do_not_contact' OR wf._sales_blocked(l) THEN
    RAISE EXCEPTION 'this lead is on the do-not-contact list' USING ERRCODE = 'WF117';
  END IF;
  IF d.status <> 'approved' THEN
    RAISE EXCEPTION 'only an approved draft can be marked sent (it is %)', d.status USING ERRCODE = 'WF116';
  END IF;
  SELECT count(*) INTO today_n FROM wf.sales_drafts x
   WHERE x.project_id = p_project AND x.status = 'sent_manually'
     AND (x.sent_at AT TIME ZONE s.time_zone)::date = (now_at AT TIME ZONE s.time_zone)::date;
  IF today_n >= s.daily_cap THEN problems := problems || format('daily cap of %s reached', s.daily_cap); END IF;
  IF wf._sales_quiet(now_at, s) THEN problems := problems || format('inside quiet hours (%s to %s, %s)', s.quiet_start, s.quiet_end, s.time_zone); END IF;
  IF cardinality(problems) > 0 THEN
    IF COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'sales_send_limits'), 'enforce') = 'enforce' THEN
      RAISE EXCEPTION 'send limits: %', array_to_string(problems, '; ') USING ERRCODE = 'WF122';
    END IF;
    PERFORM wf._sales_event(p_project, l.id, 'send_limits_observed', jsonb_build_object('draft', d.id, 'problems', to_jsonb(problems), 'operator', p_operator));
  END IF;
  UPDATE wf.sales_drafts SET status = 'sent_manually', sent_by = p_operator, sent_at = now_at WHERE id = d.id;
  UPDATE wf.sales_leads SET status = 'sent_manually' WHERE id = l.id AND status NOT IN ('replied', 'won', 'lost', 'do_not_contact');
  PERFORM wf._sales_event(p_project, l.id, 'sent_manually', jsonb_build_object('draft', d.id, 'version', d.version, 'channel', d.channel, 'operator', p_operator));
END $$;

REVOKE ALL ON FUNCTION wf.sales_send_settings_set(text, boolean, integer, time, time, text, text, text), wf._sales_quiet(timestamptz, wf.sales_send_settings) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.sales_send_settings_set(text, boolean, integer, time, time, text, text, text) TO wf_human;
GRANT SELECT ON wf.sales_send_settings TO wf_orchestrator, wf_human;
