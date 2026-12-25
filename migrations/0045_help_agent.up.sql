-- 0045: the Help Agent (ADR-0053). People message the app's owner when something goes
-- wrong; the owner gets the system's own alerts in the same box.
--   * Same rules as 0036: wf_member has no table access and every member function
--     takes the session token's hash first.
--   * The owner sees only what was passed on: a conversation the Help Agent answered
--     from the Guide is "held" and no owner function shows it until the person says
--     it did not help. The owner's functions (wf.ws_owner_help_*) never read a
--     company's people, files, parcels or changes, and hand out no user ids.
--   * The agent writes no text into the database, only codes: the site renders its
--     fixed sentences from them, so it cannot promise or ask for anything.
--   * An attachment is stored encrypted with a key that is not the company's file key,
--     is opened only through wf.ws_owner_help_file (which writes it into the company's
--     Changes) and is emptied 30 days after the conversation is closed.
--   * Alerts hold a kind, a company and ids. Never a company's content.
--   * New error codes:
--       WF230  too many help messages today
--       WF231  not possible for this conversation as it stands
--       WF232  that attachment is not accepted, or there is one already
--       WF233  nothing would change
--       WF234  the attachment has been deleted
-- Rollback: the matching down file. It drops all conversations, attachments and alerts.

CREATE TABLE wf.ws_help_problems (
  id           bigserial PRIMARY KEY,
  area         text NOT NULL,
  symptom      text NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),   -- the owner's alone
  status_text  text NOT NULL CHECK (length(status_text) BETWEEN 1 AND 500), -- shown to everyone affected
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at  timestamptz
);
-- One open problem per kind of trouble, so new messages find it.
CREATE UNIQUE INDEX ws_help_problems_open ON wf.ws_help_problems (area, symptom) WHERE resolved_at IS NULL AND area <> 'other' AND symptom <> 'other';

CREATE TABLE wf.ws_help_threads (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  user_id     uuid NOT NULL,
  severity    text NOT NULL CHECK (severity IN ('blocked', 'annoying', 'question')),
  area        text NOT NULL CHECK (area IN ('files', 'courier', 'account', 'file_sorter', 'guide', 'marketing', 'other')),
  symptom     text NOT NULL CHECK (symptom IN ('sign_in', 'upload', 'open', 'slow', 'send', 'error', 'other')),
  topic       text CHECK (topic ~ '^[a-z]{2,30}$'), -- the Guide topic the agent answered with
  asks        text[] NOT NULL DEFAULT '{}' CHECK (asks <@ ARRAY['what_doing', 'what_seen'] AND cardinality(asks) <= 2),
  context     jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(context) <= 1000),
  problem_id  bigint REFERENCES wf.ws_help_problems (id),
  state       text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at     timestamptz, -- when it went to the owner; NULL: held, the owner cannot see it
  closed_at   timestamptz,
  closed_by   text CHECK (closed_by IN ('person', 'owner')),
  paged_at    timestamptz,
  CHECK ((state = 'closed') = (closed_at IS NOT NULL)),
  UNIQUE (id, company),
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_help_threads_user ON wf.ws_help_threads (user_id, created_at);
CREATE INDEX ws_help_threads_company ON wf.ws_help_threads (company, created_at);

CREATE TABLE wf.ws_help_messages (
  id             bigserial PRIMARY KEY,
  thread_id      uuid NOT NULL,
  company        text NOT NULL,
  author         text NOT NULL CHECK (author IN ('person', 'owner')),
  body           text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at        timestamptz, -- read by the other side
  taken_back_at  timestamptz, -- an owner's reply taken back before it was read
  FOREIGN KEY (thread_id, company) REFERENCES wf.ws_help_threads (id, company) ON DELETE CASCADE
);
CREATE INDEX ws_help_messages_thread ON wf.ws_help_messages (thread_id, id);
CREATE INDEX ws_help_messages_company ON wf.ws_help_messages (company, at);

CREATE TABLE wf.ws_help_files (
  thread_id    uuid PRIMARY KEY,
  company      text NOT NULL,
  id           uuid NOT NULL UNIQUE,
  kind         text NOT NULL CHECK (kind IN ('pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'png', 'jpg')),
  size         integer NOT NULL CHECK (size BETWEEN 1 AND 10485760),
  key_version  integer NOT NULL,
  nonce        bytea,
  content      bytea,
  sent_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at   timestamptz,
  CHECK ((deleted_at IS NULL AND content IS NOT NULL AND nonce IS NOT NULL) OR (deleted_at IS NOT NULL AND content IS NULL AND nonce IS NULL)),
  FOREIGN KEY (thread_id, company) REFERENCES wf.ws_help_threads (id, company) ON DELETE CASCADE
);

CREATE TABLE wf.ws_help_outages (
  id          bigserial PRIMARY KEY,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  cleared_at  timestamptz
);
CREATE UNIQUE INDEX ws_help_outages_one ON wf.ws_help_outages ((true)) WHERE cleared_at IS NULL;

CREATE TABLE wf.ws_help_alerts (
  id         bigserial PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('site_errors', 'agent_errors', 'agent_stopped', 'spend_cap', 'backup_failed', 'stop_pressed', 'payment_small', 'payment_refunded', 'payment_not_synced')),
  company    text, -- NULL: not about one company
  first_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at  timestamptz,
  closed_by  text
);
CREATE UNIQUE INDEX ws_help_alerts_open ON wf.ws_help_alerts (kind, (COALESCE(company, ''))) WHERE closed_at IS NULL;
-- What an alert counts: one row per thing (a job, a payment), for ever, so nothing is raised twice.
CREATE TABLE wf.ws_help_alert_subjects (
  kind      text NOT NULL,
  subject   text NOT NULL CHECK (subject ~ '^[A-Za-z0-9_-]{1,64}$'),
  alert_id  bigint NOT NULL REFERENCES wf.ws_help_alerts (id),
  at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kind, subject)
);
CREATE INDEX ws_help_alert_subjects_alert ON wf.ws_help_alert_subjects (alert_id);
CREATE TABLE wf.ws_help_errors (
  ref      text NOT NULL CHECK (ref ~ '^[0-9a-f]{8}$'),
  company  text NOT NULL,
  at       timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- What the owner's town is told: a message arrived, an answer went out.
CREATE TABLE wf.ws_help_events (
  id         bigserial PRIMARY KEY,
  type       text NOT NULL CHECK (type IN ('helpMessage', 'helpAnswered')),
  company    text NOT NULL,
  thread_id  uuid NOT NULL REFERENCES wf.ws_help_threads (id) ON DELETE CASCADE,
  severity   text NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- ---- alerts ----
-- One open alert per kind and company; a subject already counted is ignored for ever.
CREATE FUNCTION wf._wh_alert(p_kind text, p_company text, p_subject text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_help_alert'), hashtext(p_kind || ' ' || COALESCE(p_company, '')));
  IF EXISTS (SELECT 1 FROM wf.ws_help_alert_subjects s WHERE s.kind = p_kind AND s.subject = p_subject) THEN RETURN; END IF;
  SELECT a.id INTO v_id FROM wf.ws_help_alerts a WHERE a.kind = p_kind AND COALESCE(a.company, '') = COALESCE(p_company, '') AND a.closed_at IS NULL;
  IF v_id IS NULL THEN INSERT INTO wf.ws_help_alerts (kind, company) VALUES (p_kind, p_company) RETURNING id INTO v_id;
  ELSE UPDATE wf.ws_help_alerts SET last_at = clock_timestamp() WHERE id = v_id;
  END IF;
  INSERT INTO wf.ws_help_alert_subjects (kind, subject, alert_id) VALUES (p_kind, p_subject, v_id) ON CONFLICT DO NOTHING;
END $$;

-- A payment that carries a quote's reference and still does not pay it: refunded, too
-- small, or not recorded by the payment sync. Without this it only looks unpaid.
CREATE FUNCTION wf._wh_payment_check(p wf.ws_payments) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes;
BEGIN
  SELECT * INTO q FROM wf.ws_quotes x WHERE x.reference = p.reference;
  IF q.id IS NULL THEN RETURN; END IF;
  IF p.status = 'refunded' OR p.refunded_paise > 0 THEN
    PERFORM wf._wh_alert('payment_refunded', q.company, p.provider_id);
  ELSIF p.status = 'captured' AND NOT EXISTS (SELECT 1 FROM wf.ws_payments o WHERE o.reference = q.reference AND o.provider_id <> p.provider_id
          AND o.status = 'captured' AND o.refunded_paise = 0 AND o.from_sync AND o.amount_paise >= q.setup_paise + q.extras_paise) THEN
    IF p.amount_paise < q.setup_paise + q.extras_paise THEN PERFORM wf._wh_alert('payment_small', q.company, p.provider_id);
    ELSIF NOT p.from_sync THEN PERFORM wf._wh_alert('payment_not_synced', q.company, p.provider_id);
    END IF;
  END IF;
END $$;
CREATE FUNCTION wf.workspace_help_payment() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._wh_payment_check(NEW);
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_help_payment AFTER INSERT OR UPDATE ON wf.ws_payments FOR EACH ROW EXECUTE FUNCTION wf.workspace_help_payment();
-- Payments already there when this is applied.
SELECT wf._wh_payment_check(p) FROM wf.ws_payments p;

-- ---- helpers ----
CREATE FUNCTION wf._wh_thread(me wf.ws_users, p_thread uuid) RETURNS wf.ws_help_threads
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads;
BEGIN
  SELECT * INTO t FROM wf.ws_help_threads x WHERE x.id = p_thread AND x.company = me.company AND (x.user_id = me.id OR me.is_admin);
  IF t.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN t;
END $$;
-- The same, for something only the person who wrote it may do.
CREATE FUNCTION wf._wh_own(me wf.ws_users, p_thread uuid) RETURNS wf.ws_help_threads
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads := wf._wh_thread(me, p_thread);
BEGIN
  IF t.user_id <> me.id THEN RAISE EXCEPTION 'only the person who wrote it may do this' USING ERRCODE = 'WF231'; END IF;
  RETURN t;
END $$;

CREATE FUNCTION wf._wh_event(p_type text, t wf.ws_help_threads) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.ws_help_events (type, company, thread_id, severity) VALUES (p_type, (t).company, (t).id, (t).severity)
$$;

-- A line in the company's Changes about the attachment.
CREATE FUNCTION wf._wh_history(p_company text, p_who uuid, p_operator text, p_action text, p_thread uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.ws_changes (company, who, operator, action, after) VALUES (p_company, p_who, p_operator, p_action, jsonb_build_object('help', left(p_thread::text, 8)))
$$;

-- Facts the page knew, each in its one allowed shape, so nothing else can ride along.
CREATE FUNCTION wf._wh_context(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p IS NULL THEN RETURN '{}'; END IF;
  IF jsonb_typeof(p) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_each(p) e WHERE jsonb_typeof(e.value) <> 'string' OR NOT COALESCE(CASE e.key
       WHEN 'page' THEN (e.value #>> '{}') ~ '^/([a-z_-]{1,30}|:id|/){0,12}$' AND length(e.value #>> '{}') <= 100
       WHEN 'at' THEN (e.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC$'
       WHEN 'version' THEN (e.value #>> '{}') ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'
       WHEN 'ref' THEN (e.value #>> '{}') ~ '^[0-9a-f]{8}$'
     END, false)) THEN
    RAISE EXCEPTION 'those are not the page''s facts' USING ERRCODE = 'WF153';
  END IF;
  RETURN p;
END $$;

CREATE FUNCTION wf._wh_text(p_text text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t text := wf._ws_feedback_text(p_text); -- masked text only, no hiding characters
BEGIN
  IF length(t) NOT BETWEEN 1 AND 2500 THEN RAISE EXCEPTION 'write what is wrong' USING ERRCODE = 'WF153'; END IF;
  RETURN t;
END $$;

-- Flood limits, over the last 24 hours. An urgent message has only a far ceiling of its own.
CREATE FUNCTION wf._wh_messages_ok(me wf.ws_users, p_urgent boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN p_urgent THEN
    (SELECT count(*) FROM wf.ws_help_messages m JOIN wf.ws_help_threads t ON t.id = m.thread_id
      WHERE t.user_id = (me).id AND m.author = 'person' AND m.at > clock_timestamp() - interval '24 hours') < 200
  ELSE
    (SELECT count(*) FROM wf.ws_help_messages m JOIN wf.ws_help_threads t ON t.id = m.thread_id
      WHERE t.user_id = (me).id AND m.author = 'person' AND m.at > clock_timestamp() - interval '24 hours') < 40
    AND (SELECT count(*) FROM wf.ws_help_messages m WHERE m.company = (me).company AND m.author = 'person' AND m.at > clock_timestamp() - interval '24 hours') < 300
  END
$$;

-- ---- members ----
CREATE FUNCTION wf.ws_help_send(p_token_hash text, p_severity text, p_text text, p_area text, p_symptom text, p_topic text, p_asks text[], p_context jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_body text; v_context jsonb; v_problem bigint; v_held boolean; v_full boolean; t wf.ws_help_threads;
BEGIN
  v_body := wf._wh_text(p_text);
  v_context := wf._wh_context(p_context);
  IF p_severity IS NULL OR p_severity NOT IN ('blocked', 'annoying', 'question') OR p_area IS NULL OR p_symptom IS NULL THEN
    RAISE EXCEPTION 'say how bad it is' USING ERRCODE = 'WF153';
  END IF;
  v_full := NOT wf._wh_messages_ok(me, false)
    OR (SELECT count(*) FROM wf.ws_help_threads x WHERE x.user_id = me.id AND x.created_at > clock_timestamp() - interval '24 hours') >= 10
    OR (SELECT count(*) FROM wf.ws_help_threads x WHERE x.company = me.company AND x.created_at > clock_timestamp() - interval '24 hours') >= 50;
  IF v_full THEN
    IF p_severity <> 'blocked' THEN RAISE EXCEPTION 'too many help messages today' USING ERRCODE = 'WF230'; END IF;
    IF NOT wf._wh_messages_ok(me, true) THEN RAISE EXCEPTION 'too many help messages today' USING ERRCODE = 'WF230'; END IF;
    -- Urgent always gets through: over the limit it joins the urgent conversation already open.
    SELECT * INTO t FROM wf.ws_help_threads x WHERE x.user_id = me.id AND x.company = me.company AND x.state = 'open' AND x.severity = 'blocked' ORDER BY x.created_at DESC LIMIT 1;
    IF t.id IS NOT NULL THEN
      INSERT INTO wf.ws_help_messages (thread_id, company, author, body) VALUES (t.id, me.company, 'person', v_body);
      PERFORM wf._wh_event('helpMessage', t);
      RETURN jsonb_build_object('thread', t.id, 'appended', true, 'held', false);
    END IF;
  END IF;
  IF p_area <> 'other' AND p_symptom <> 'other' THEN
    SELECT x.id INTO v_problem FROM wf.ws_help_problems x WHERE x.area = p_area AND x.symptom = p_symptom AND x.resolved_at IS NULL;
  END IF;
  -- Held only when the Guide answered, it is not urgent and it is not a known problem.
  v_held := p_topic IS NOT NULL AND p_severity <> 'blocked' AND v_problem IS NULL;
  INSERT INTO wf.ws_help_threads (company, user_id, severity, area, symptom, topic, asks, context, problem_id, sent_at)
  VALUES (me.company, me.id, p_severity, p_area, p_symptom, CASE WHEN v_problem IS NULL THEN p_topic END,
    CASE WHEN v_held OR v_problem IS NOT NULL THEN '{}' ELSE COALESCE(p_asks, '{}') END, v_context, v_problem,
    CASE WHEN v_held THEN NULL ELSE clock_timestamp() END) RETURNING * INTO t;
  INSERT INTO wf.ws_help_messages (thread_id, company, author, body) VALUES (t.id, me.company, 'person', v_body);
  IF NOT v_held THEN PERFORM wf._wh_event('helpMessage', t); END IF;
  PERFORM wf._ws_audit('workspace_help_sent', me.company, jsonb_build_object('thread', t.id, 'by', me.id, 'held', v_held));
  RETURN jsonb_build_object('thread', t.id, 'appended', false, 'held', v_held);
END $$;

-- A further message from the person who started it. It reopens a closed conversation.
CREATE FUNCTION wf.ws_help_reply(p_token_hash text, p_thread uuid, p_text text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); t wf.ws_help_threads; v_body text;
BEGIN
  t := wf._wh_own(me, p_thread);
  v_body := wf._wh_text(p_text);
  IF NOT wf._wh_messages_ok(me, t.severity = 'blocked') THEN RAISE EXCEPTION 'too many help messages today' USING ERRCODE = 'WF230'; END IF;
  INSERT INTO wf.ws_help_messages (thread_id, company, author, body) VALUES (t.id, me.company, 'person', v_body);
  UPDATE wf.ws_help_threads SET state = 'open', closed_at = NULL, closed_by = NULL,
    paged_at = CASE WHEN t.state = 'closed' THEN NULL ELSE paged_at END WHERE id = t.id; -- a reopened one is announced again
  IF t.sent_at IS NOT NULL THEN PERFORM wf._wh_event('helpMessage', t); END IF;
END $$;

-- "This did not help, tell the owner."
CREATE FUNCTION wf.ws_help_forward(p_token_hash text, p_thread uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); t wf.ws_help_threads;
BEGIN
  t := wf._wh_own(me, p_thread);
  IF t.sent_at IS NOT NULL THEN RAISE EXCEPTION 'already with the maker' USING ERRCODE = 'WF231'; END IF;
  UPDATE wf.ws_help_threads SET sent_at = clock_timestamp(), state = 'open', closed_at = NULL, closed_by = NULL WHERE id = t.id;
  PERFORM wf._wh_event('helpMessage', t);
  PERFORM wf._ws_audit('workspace_help_forwarded', me.company, jsonb_build_object('thread', t.id, 'by', me.id));
END $$;

-- Close and its undo.
CREATE FUNCTION wf.ws_help_state(p_token_hash text, p_thread uuid, p_open boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); t wf.ws_help_threads;
BEGIN
  t := wf._wh_own(me, p_thread);
  IF p_open IS NULL OR (t.state = 'open') = p_open THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF233'; END IF;
  UPDATE wf.ws_help_threads SET state = CASE WHEN p_open THEN 'open' ELSE 'closed' END,
    closed_at = CASE WHEN p_open THEN NULL ELSE clock_timestamp() END, closed_by = CASE WHEN p_open THEN NULL ELSE 'person' END WHERE id = t.id;
END $$;

-- The one attachment, sealed by the site before it gets here.
CREATE FUNCTION wf.ws_help_file_add(p_token_hash text, p_thread uuid, p_id uuid, p_kind text, p_key_version integer, p_nonce bytea, p_content bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); t wf.ws_help_threads;
BEGIN
  t := wf._wh_own(me, p_thread);
  IF EXISTS (SELECT 1 FROM wf.ws_help_files f WHERE f.thread_id = t.id) OR t.state <> 'open'
     OR t.created_at < clock_timestamp() - interval '10 minutes' THEN -- only with the message itself
    RAISE EXCEPTION 'that attachment is not accepted' USING ERRCODE = 'WF232';
  END IF;
  BEGIN
    INSERT INTO wf.ws_help_files (thread_id, company, id, kind, size, key_version, nonce, content)
    VALUES (t.id, me.company, p_id, p_kind, octet_length(p_content) - 16, p_key_version, p_nonce, p_content);
  EXCEPTION WHEN check_violation OR not_null_violation OR unique_violation THEN
    RAISE EXCEPTION 'that attachment is not accepted' USING ERRCODE = 'WF232';
  END;
  PERFORM wf._wh_history(me.company, me.id, NULL, 'help_file_sent', t.id);
END $$;

-- The thread as the company sees it. Agent sentences are codes the site turns into words.
CREATE FUNCTION wf._wh_json(t wf.ws_help_threads) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (t).id, 'severity', (t).severity, 'state', (t).state, 'area', (t).area, 'symptom', (t).symptom,
    'topic', (t).topic, 'asks', to_jsonb((t).asks), 'context', (t).context, 'date', wf._ws_day((t).created_at),
    'sent', (t).sent_at IS NOT NULL, 'closedBy', (t).closed_by,
    'known', (SELECT jsonb_build_object('status', p.status_text, 'resolved', p.resolved_at IS NOT NULL) FROM wf.ws_help_problems p WHERE p.id = (t).problem_id),
    'file', (SELECT jsonb_build_object('kind', f.kind, 'size', f.size, 'deleted', f.deleted_at IS NOT NULL) FROM wf.ws_help_files f WHERE f.thread_id = (t).id),
    'messages', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'author', m.author,
                   'text', CASE WHEN m.taken_back_at IS NULL THEN m.body END, 'at', wf._ws_time(m.at), 'read', m.read_at IS NOT NULL) ORDER BY m.id), '[]')
                   FROM wf.ws_help_messages m WHERE m.thread_id = (t).id))
$$;

-- Mine, and for an admin the company's. No one else's.
CREATE FUNCTION wf.ws_help_list(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.id, 'severity', t.severity, 'state', t.state, 'date', wf._ws_day(t.created_at),
      'mine', t.user_id = me.id, 'by', CASE WHEN t.user_id <> me.id THEN wf._ws_label(t.user_id) END,
      'first', (SELECT left(m.body, 120) FROM wf.ws_help_messages m WHERE m.thread_id = t.id ORDER BY m.id LIMIT 1),
      'unread', t.user_id = me.id AND EXISTS (SELECT 1 FROM wf.ws_help_messages m WHERE m.thread_id = t.id AND m.author = 'owner' AND m.read_at IS NULL AND m.taken_back_at IS NULL))
      ORDER BY t.created_at DESC), '[]')
    FROM (SELECT * FROM wf.ws_help_threads x WHERE x.company = me.company AND (x.user_id = me.id OR me.is_admin) ORDER BY x.created_at DESC LIMIT 100) t);
END $$;

-- Opening it marks the owner's replies as read, only when the person who wrote opens it.
CREATE FUNCTION wf.ws_help_thread(p_token_hash text, p_thread uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); t wf.ws_help_threads; v jsonb;
BEGIN
  t := wf._wh_thread(me, p_thread);
  v := wf._wh_json(t) || jsonb_build_object('mine', t.user_id = me.id, 'by', CASE WHEN t.user_id <> me.id THEN wf._ws_label(t.user_id) END);
  IF t.user_id = me.id THEN
    UPDATE wf.ws_help_messages SET read_at = clock_timestamp() WHERE thread_id = t.id AND author = 'owner' AND read_at IS NULL AND taken_back_at IS NULL;
  END IF;
  RETURN v;
END $$;

-- For the top of every page: my unread replies and the outage note.
CREATE FUNCTION wf.ws_help_status(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN jsonb_build_object(
    'unread', (SELECT count(DISTINCT t.id) FROM wf.ws_help_threads t JOIN wf.ws_help_messages m ON m.thread_id = t.id
                WHERE t.user_id = me.id AND m.author = 'owner' AND m.read_at IS NULL AND m.taken_back_at IS NULL),
    'outage', (SELECT o.body FROM wf.ws_help_outages o WHERE o.cleared_at IS NULL));
END $$;

-- The site failed for a signed-in person. A reference and the company, nothing else; three in an hour raise an alert.
CREATE FUNCTION wf.ws_help_site_error(p_token_hash text, p_ref text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); e record;
BEGIN
  DELETE FROM wf.ws_help_errors WHERE at < clock_timestamp() - interval '1 day';
  IF (SELECT count(*) FROM wf.ws_help_errors x WHERE x.company = me.company) >= 1000 THEN RETURN; END IF;
  BEGIN
    INSERT INTO wf.ws_help_errors (ref, company) VALUES (p_ref, me.company);
  EXCEPTION WHEN check_violation OR not_null_violation THEN RAISE EXCEPTION 'not a reference' USING ERRCODE = 'WF153';
  END;
  IF (SELECT count(*) FROM wf.ws_help_errors x WHERE x.company = me.company AND x.at > clock_timestamp() - interval '1 hour') >= 3 THEN
    FOR e IN SELECT x.ref FROM wf.ws_help_errors x WHERE x.company = me.company AND x.at > clock_timestamp() - interval '1 hour' LOOP
      PERFORM wf._wh_alert('site_errors', me.company, e.ref);
    END LOOP;
  END IF;
END $$;

-- ---- the owner (wf_human) ----
-- A conversation the owner may see: passed on, and its company not disabled.
CREATE FUNCTION wf._wh_owner_thread(p_thread uuid) RETURNS wf.ws_help_threads
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads;
BEGIN
  SELECT x.* INTO t FROM wf.ws_help_threads x JOIN wf.ws_companies c ON c.project_id = x.company
   WHERE x.id = p_thread AND x.sent_at IS NOT NULL AND c.disabled_at IS NULL;
  IF t.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN t;
END $$;

-- The same, with the company's lock, for a change.
CREATE FUNCTION wf._wh_owner_lock(p_thread uuid) RETURNS wf.ws_help_threads
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads := wf._wh_owner_thread(p_thread);
BEGIN
  PERFORM wf._ws_company(t.company);
  RETURN wf._wh_owner_thread(p_thread);
END $$;

-- Waiting for the owner: open, and the last word is the person's.
CREATE FUNCTION wf._wh_waiting(t wf.ws_help_threads) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT (t).state = 'open' AND COALESCE((SELECT m.author = 'person' FROM wf.ws_help_messages m
    WHERE m.thread_id = (t).id AND m.taken_back_at IS NULL ORDER BY m.id DESC LIMIT 1), false)
$$;

-- How many companies have the same problem: by the known problem, else by the same kind of trouble lately.
CREATE FUNCTION wf._wh_companies(t wf.ws_help_threads) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT count(DISTINCT x.company)::integer FROM wf.ws_help_threads x JOIN wf.ws_companies c ON c.project_id = x.company
   WHERE x.sent_at IS NOT NULL AND c.disabled_at IS NULL AND (x.id = (t).id
      OR ((t).problem_id IS NOT NULL AND x.problem_id = (t).problem_id)
      OR ((t).problem_id IS NULL AND (t).area <> 'other' AND (t).symptom <> 'other' AND x.area = (t).area AND x.symptom = (t).symptom
          AND x.created_at > clock_timestamp() - interval '30 days'))
$$;

CREATE FUNCTION wf._wh_owner_json(t wf.ws_help_threads) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT (wf._wh_json(t) - 'known') || jsonb_build_object('company', (t).company,
    'companyName', (SELECT c.name FROM wf.ws_companies c WHERE c.project_id = (t).company),
    'waiting', wf._wh_waiting(t), 'companies', wf._wh_companies(t), 'sentAt', wf._ws_time((t).sent_at),
    'problem', (SELECT jsonb_build_object('id', p.id, 'title', p.title, 'status', p.status_text, 'resolved', p.resolved_at IS NOT NULL)
                  FROM wf.ws_help_problems p WHERE p.id = (t).problem_id))
$$;

-- The box: conversations (urgent and waiting first, then by company), alerts, known problems, the outage note.
CREATE FUNCTION wf.ws_owner_help_box() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH seen AS (
    SELECT t, t.id, t.company, t.severity, t.state, t.created_at, wf._wh_waiting(t) AS waiting
      FROM wf.ws_help_threads t JOIN wf.ws_companies c ON c.project_id = t.company
     WHERE t.sent_at IS NOT NULL AND c.disabled_at IS NULL
  )
  SELECT jsonb_build_object(
    'threads', (SELECT COALESCE(jsonb_agg(wf._wh_owner_json(s.t)
        ORDER BY (s.waiting AND s.severity = 'blocked') DESC, s.waiting DESC, (s.state = 'open') DESC, s.company, s.created_at DESC), '[]')
      FROM (SELECT * FROM seen ORDER BY (waiting AND severity = 'blocked') DESC, waiting DESC, state DESC, created_at DESC LIMIT 200) s),
    'urgent', (SELECT count(*) FROM seen WHERE waiting AND severity = 'blocked'),
    'waiting', (SELECT count(*) FROM seen WHERE waiting),
    'alerts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'company', a.company, 'firstAt', wf._ws_time(a.first_at),
        'lastAt', wf._ws_time(a.last_at), 'closed', a.closed_at IS NOT NULL,
        'count', (SELECT count(*) FROM wf.ws_help_alert_subjects s WHERE s.alert_id = a.id),
        'subjects', (SELECT COALESCE(jsonb_agg(x.subject), '[]') FROM (SELECT s.subject FROM wf.ws_help_alert_subjects s WHERE s.alert_id = a.id ORDER BY s.at DESC, s.subject LIMIT 5) x))
        ORDER BY (a.closed_at IS NULL) DESC, a.last_at DESC), '[]')
      FROM (SELECT * FROM wf.ws_help_alerts ORDER BY (closed_at IS NULL) DESC, last_at DESC LIMIT 100) a),
    'problems', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'status', p.status_text, 'area', p.area, 'symptom', p.symptom,
        'companies', (SELECT count(DISTINCT s.company) FROM seen s WHERE (s.t).problem_id = p.id)) ORDER BY p.id DESC), '[]')
      FROM wf.ws_help_problems p WHERE p.resolved_at IS NULL),
    'outage', (SELECT jsonb_build_object('id', o.id, 'text', o.body, 'since', wf._ws_time(o.created_at)) FROM wf.ws_help_outages o WHERE o.cleared_at IS NULL),
    'events', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'type', e.type, 'company', e.company, 'thread', e.thread_id, 'severity', e.severity, 'at', e.at) ORDER BY e.id DESC), '[]')
      FROM (SELECT x.* FROM wf.ws_help_events x JOIN seen s ON s.id = x.thread_id ORDER BY x.id DESC LIMIT 200) e))
$$;

-- One conversation; opening it marks the person's messages as read.
CREATE FUNCTION wf.ws_owner_help_thread(p_operator text, p_thread uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads; v jsonb;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  t := wf._wh_owner_thread(p_thread);
  v := wf._wh_owner_json(t);
  UPDATE wf.ws_help_messages SET read_at = clock_timestamp() WHERE thread_id = t.id AND author = 'person' AND read_at IS NULL;
  RETURN v;
END $$;

-- The owner's own words, kept as written.
CREATE FUNCTION wf.ws_owner_help_reply(p_operator text, p_thread uuid, p_text text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads; v_body text := btrim(replace(COALESCE(p_text, ''), E'\r', ''), E' \t\n'); v_id bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  t := wf._wh_owner_lock(p_thread);
  IF length(v_body) NOT BETWEEN 1 AND 4000 OR v_body ~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]' THEN
    RAISE EXCEPTION 'write a reply' USING ERRCODE = 'WF153';
  END IF;
  INSERT INTO wf.ws_help_messages (thread_id, company, author, body) VALUES (t.id, t.company, 'owner', v_body) RETURNING id INTO v_id;
  UPDATE wf.ws_help_messages SET read_at = clock_timestamp() WHERE thread_id = t.id AND author = 'person' AND read_at IS NULL;
  PERFORM wf._wh_event('helpAnswered', t);
  IF EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = t.user_id AND u.status = 'active') THEN
    PERFORM wf._ws_notify(t.user_id, 'help_news', 'The maker of the app replied to your help message. Open Get help.');
  END IF;
  PERFORM wf._ws_audit('workspace_help_replied', t.company, jsonb_build_object('thread', t.id, 'operator', p_operator));
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_owner_help_take_back(p_operator text, p_message bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE m wf.ws_help_messages;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  SELECT * INTO m FROM wf.ws_help_messages x WHERE x.id = p_message AND x.author = 'owner';
  IF m.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._wh_owner_lock(m.thread_id);
  UPDATE wf.ws_help_messages SET taken_back_at = clock_timestamp() WHERE id = m.id AND read_at IS NULL AND taken_back_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'it was read or taken back already' USING ERRCODE = 'WF231'; END IF;
  PERFORM wf._ws_audit('workspace_help_reply_taken_back', m.company, jsonb_build_object('thread', m.thread_id, 'operator', p_operator));
  RETURN m.thread_id;
END $$;

CREATE FUNCTION wf.ws_owner_help_state(p_operator text, p_thread uuid, p_open boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  t := wf._wh_owner_lock(p_thread);
  IF p_open IS NULL OR (t.state = 'open') = p_open THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF233'; END IF;
  UPDATE wf.ws_help_threads SET state = CASE WHEN p_open THEN 'open' ELSE 'closed' END,
    closed_at = CASE WHEN p_open THEN NULL ELSE clock_timestamp() END, closed_by = CASE WHEN p_open THEN NULL ELSE 'owner' END WHERE id = t.id;
  PERFORM wf._ws_audit('workspace_help_state', t.company, jsonb_build_object('thread', t.id, 'open', p_open, 'operator', p_operator));
END $$;

-- "This is a known problem": its status text is shown to everyone who has it, now and later.
CREATE FUNCTION wf.ws_owner_help_known(p_operator text, p_thread uuid, p_title text, p_status text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads; v_title text := btrim(COALESCE(p_title, '')); v_status text := btrim(COALESCE(p_status, '')); v_id bigint; u record;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  t := wf._wh_owner_thread(p_thread);
  IF length(v_title) NOT BETWEEN 1 AND 200 OR length(v_status) NOT BETWEEN 1 AND 500 OR (v_title || v_status) ~ '[[:cntrl:]\u202a-\u202e\u2066-\u2069]' THEN
    RAISE EXCEPTION 'give a title and a status text' USING ERRCODE = 'WF153';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_help_problem'));
  SELECT * INTO t FROM wf.ws_help_threads x WHERE x.id = t.id;
  v_id := t.problem_id;
  IF v_id IS NULL AND t.area <> 'other' AND t.symptom <> 'other' THEN
    SELECT x.id INTO v_id FROM wf.ws_help_problems x WHERE x.area = t.area AND x.symptom = t.symptom AND x.resolved_at IS NULL;
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO wf.ws_help_problems (area, symptom, title, status_text, created_by) VALUES (t.area, t.symptom, v_title, v_status, p_operator) RETURNING id INTO v_id;
  ELSIF EXISTS (SELECT 1 FROM wf.ws_help_problems x WHERE x.id = v_id AND x.title = v_title AND x.status_text = v_status AND x.resolved_at IS NULL)
        AND t.problem_id = v_id THEN
    RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF233';
  ELSE
    UPDATE wf.ws_help_problems SET title = v_title, status_text = v_status, resolved_at = NULL WHERE id = v_id;
  END IF;
  UPDATE wf.ws_help_threads x SET problem_id = v_id WHERE x.id = t.id
     OR (x.problem_id IS NULL AND x.sent_at IS NOT NULL AND x.state = 'open' AND t.area <> 'other' AND t.symptom <> 'other' AND x.area = t.area AND x.symptom = t.symptom);
  FOR u IN SELECT DISTINCT x.user_id FROM wf.ws_help_threads x JOIN wf.ws_users w ON w.id = x.user_id AND w.status = 'active'
            WHERE x.problem_id = v_id AND x.state = 'open' LOOP
    PERFORM wf._ws_notify(u.user_id, 'help_news', 'There is news about a problem you reported. Open Get help.');
  END LOOP;
  PERFORM wf._ws_audit('workspace_help_known', '-', jsonb_build_object('problem', v_id, 'operator', p_operator));
  RETURN v_id;
END $$;

-- Undo of "known problem": no longer shown to new messages; conversations are unlinked.
CREATE FUNCTION wf.ws_owner_help_unknown(p_operator text, p_problem bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_help_problem'));
  UPDATE wf.ws_help_problems SET resolved_at = clock_timestamp() WHERE id = p_problem AND resolved_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF233'; END IF;
  UPDATE wf.ws_help_threads SET problem_id = NULL WHERE problem_id = p_problem;
  PERFORM wf._ws_audit('workspace_help_unknown', '-', jsonb_build_object('problem', p_problem, 'operator', p_operator));
END $$;

-- One note for every company; an empty text takes it down.
CREATE FUNCTION wf.ws_owner_help_outage(p_operator text, p_text text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v text := btrim(COALESCE(p_text, ''), E' \t\r\n'); v_changed boolean;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF length(v) > 500 OR v ~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]' THEN
    RAISE EXCEPTION 'a note of 500 characters at most' USING ERRCODE = 'WF153';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_help_outage'));
  UPDATE wf.ws_help_outages SET cleared_at = clock_timestamp() WHERE cleared_at IS NULL;
  v_changed := FOUND;
  IF v <> '' THEN INSERT INTO wf.ws_help_outages (body, created_by) VALUES (v, p_operator);
  ELSIF NOT v_changed THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF233';
  END IF;
  PERFORM wf._ws_audit('workspace_help_outage', '-', jsonb_build_object('on', v <> '', 'operator', p_operator));
END $$;

CREATE FUNCTION wf.ws_owner_help_alert_state(p_operator text, p_alert bigint, p_open boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_open IS NULL THEN RAISE EXCEPTION 'open or closed' USING ERRCODE = 'WF153'; END IF;
  BEGIN
    UPDATE wf.ws_help_alerts SET closed_at = CASE WHEN p_open THEN NULL ELSE clock_timestamp() END, closed_by = CASE WHEN p_open THEN NULL ELSE p_operator END
     WHERE id = p_alert AND (closed_at IS NULL) <> p_open;
    IF NOT FOUND THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF233'; END IF;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'a newer alert of this kind is open' USING ERRCODE = 'WF231';
  END;
  PERFORM wf._ws_audit('workspace_help_alert', '-', jsonb_build_object('alert', p_alert, 'open', p_open, 'operator', p_operator));
END $$;

-- For parts built elsewhere: a failed backup (later) and the stop button.
CREATE FUNCTION wf.ws_owner_help_event(p_operator text, p_kind text, p_company text, p_subject text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_kind IS NULL OR p_kind NOT IN ('backup_failed', 'stop_pressed') OR COALESCE(p_subject !~ '^[A-Za-z0-9_-]{1,64}$', true)
     OR (p_company IS NOT NULL AND p_company !~ '^[a-z][a-z0-9-]{1,40}$') THEN
    RAISE EXCEPTION 'not an alert' USING ERRCODE = 'WF153';
  END IF;
  PERFORM wf._wh_alert(p_kind, p_company, p_subject);
END $$;

-- The only way an attachment leaves the database. It is written into the company's Changes.
CREATE FUNCTION wf.ws_owner_help_file(p_operator text, p_thread uuid)
RETURNS TABLE (company text, id uuid, kind text, key_version integer, nonce bytea, content bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_help_threads; f wf.ws_help_files;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  t := wf._wh_owner_lock(p_thread);
  SELECT * INTO f FROM wf.ws_help_files x WHERE x.thread_id = t.id;
  IF f.thread_id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF f.deleted_at IS NOT NULL OR t.closed_at < clock_timestamp() - interval '30 days' THEN RAISE EXCEPTION 'the attachment has been deleted' USING ERRCODE = 'WF234'; END IF;
  PERFORM wf._wh_history(t.company, NULL, p_operator, 'help_file_opened', t.id);
  PERFORM wf._ws_audit('workspace_help_file_opened', t.company, jsonb_build_object('thread', t.id, 'operator', p_operator));
  RETURN QUERY SELECT f.company, f.id, f.kind, f.key_version, f.nonce, f.content;
END $$;

-- Run on a timer and when the box is opened: notices what stopped or failed, and empties old attachments.
CREATE FUNCTION wf.ws_owner_help_sweep(p_operator text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r record; v_deleted integer := 0;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_help_sweep')); -- one at a time, so two cannot deadlock on the alerts
  -- A job nobody takes, or taken by a process that has gone quiet: the agent process has stopped.
  FOR r IN SELECT j.id, j.company FROM wf.ws_agent_jobs j
            WHERE ((j.state = 'queued' AND j.created_at < clock_timestamp() - interval '10 minutes')
               OR (j.state = 'running' AND j.lease_until < clock_timestamp() - interval '10 minutes'))
              -- Not while someone stopped the agents on purpose, nor in the first minutes after the start.
              AND NOT EXISTS (SELECT 1 FROM wf.stops s WHERE (s.project_id IS NULL OR s.project_id = j.company)
                               AND (s.ended_at IS NULL OR s.ended_at > clock_timestamp() - interval '10 minutes')) LIMIT 500 LOOP
    PERFORM wf._wh_alert('agent_stopped', r.company, r.id::text);
  END LOOP;
  -- A company's admin stopped their agents. Read from here, so telling the owner can never delay or fail a stop.
  FOR r IN SELECT s.id, s.project_id FROM wf.stops s JOIN wf.ws_companies c ON c.project_id = s.project_id
            WHERE s.level = 'company' AND s.stopped_at > clock_timestamp() - interval '31 days' ORDER BY s.id LOOP
    PERFORM wf._wh_alert('stop_pressed', r.project_id, 'stop-' || r.id);
  END LOOP;
  -- Three or more failed jobs of one company within an hour.
  FOR r IN SELECT j.id, j.company FROM wf.ws_agent_jobs j WHERE j.state = 'failed' AND j.finished_at > clock_timestamp() - interval '1 hour'
             AND (SELECT count(*) FROM wf.ws_agent_jobs k WHERE k.company = j.company AND k.state = 'failed' AND k.finished_at > clock_timestamp() - interval '1 hour') >= 3 LOOP
    PERFORM wf._wh_alert('agent_errors', r.company, r.id::text);
  END LOOP;
  FOR r IN SELECT a.id, a.subject FROM wf.audit_log a WHERE a.action = 'month_cap_stopped' AND a.at > clock_timestamp() - interval '31 days' LOOP
    PERFORM wf._wh_alert('spend_cap', CASE WHEN r.subject ~ '^[a-z][a-z0-9-]{1,40}$' THEN r.subject END, r.id::text);
  END LOOP;
  FOR r IN SELECT f.thread_id, t.company FROM wf.ws_help_files f JOIN wf.ws_help_threads t ON t.id = f.thread_id
            WHERE f.deleted_at IS NULL AND t.closed_at < clock_timestamp() - interval '30 days' FOR UPDATE OF f SKIP LOCKED LOOP
    UPDATE wf.ws_help_files SET content = NULL, nonce = NULL, deleted_at = clock_timestamp() WHERE thread_id = r.thread_id;
    PERFORM wf._wh_history(r.company, NULL, p_operator, 'help_file_deleted', r.thread_id);
    v_deleted := v_deleted + 1;
  END LOOP;
  RETURN v_deleted;
END $$;

-- Urgent ones not yet announced outside the app. Each is handed out once.
CREATE FUNCTION wf.ws_owner_help_pages(p_operator text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  WITH due AS (
    UPDATE wf.ws_help_threads t SET paged_at = clock_timestamp() FROM wf.ws_companies c
     WHERE c.project_id = t.company AND c.disabled_at IS NULL AND t.sent_at IS NOT NULL AND t.paged_at IS NULL AND t.severity = 'blocked' AND t.state = 'open'
    RETURNING t.id, t.company)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('thread', id, 'company', company)), '[]') INTO v FROM due;
  RETURN v;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
            AND p.proname ~ '^(_wh_|ws_help_|ws_owner_help_|workspace_help_)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname LIKE 'ws\_owner\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname LIKE 'ws\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
