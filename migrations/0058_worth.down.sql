-- Rollback of 0058: what people said their results were worth goes, and with it what they shared.
DROP TRIGGER workspace_result_wiped ON wf.ws_results;
DROP FUNCTION wf._wo_wiped();
UPDATE wf.ws_feedback SET topic = 'other' WHERE topic IN ('answers', 'tools');
ALTER TABLE wf.ws_feedback DROP CONSTRAINT ws_feedback_topic_check;
ALTER TABLE wf.ws_feedback ADD CONSTRAINT ws_feedback_topic_check CHECK (topic IN ('home', 'files', 'courier', 'account', 'file_sorter', 'guide', 'competitor_analyst', 'marketing', 'other'));
CREATE OR REPLACE FUNCTION wf.ws_feedback_send(p_token_hash text, p_rating integer, p_topic text, p_body text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_body text; v_id bigint;
BEGIN
  v_body := wf._ws_feedback_text(p_body);
  IF length(v_body) > 2500 OR p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5
     OR p_topic IS NULL OR p_topic NOT IN ('home', 'files', 'courier', 'account', 'file_sorter', 'guide', 'competitor_analyst', 'marketing', 'other') THEN
    RAISE EXCEPTION 'a rating of 1 to 5, a topic from the list and a short text are needed' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_feedback f WHERE f.user_id = me.id AND f.created_at > clock_timestamp() - interval '24 hours') >= 20
     OR (SELECT count(*) FROM wf.ws_feedback f WHERE f.company = me.company AND f.created_at > clock_timestamp() - interval '24 hours') >= 500 THEN
    RAISE EXCEPTION 'too much feedback today' USING ERRCODE = 'WF200';
  END IF;
  INSERT INTO wf.ws_feedback (company, user_id, rating, topic, body) VALUES (me.company, me.id, p_rating, p_topic, v_body) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_feedback_sent', me.company, jsonb_build_object('feedback', v_id, 'by', me.id));
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION wf.ws_owner_feedback_check(p_operator text, p_id bigint, p_answered boolean, p_result text, p_reason text, p_kind text,
                                           p_topic text, p_duplicate_of bigint, p_question text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE f wf.ws_feedback; v_company text; v_ask boolean;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_result IS NULL OR p_kind IS NULL OR p_topic IS NULL OR p_reason IS NULL OR (p_result = 'duplicate') <> (p_duplicate_of IS NOT NULL)
     OR p_topic NOT IN ('home', 'files', 'courier', 'account', 'file_sorter', 'guide', 'competitor_analyst', 'marketing', 'other') THEN
    RAISE EXCEPTION 'a check needs a result, a kind, a topic and a reason' USING ERRCODE = 'WF153';
  END IF;
  SELECT x.company INTO v_company FROM wf.ws_feedback x WHERE x.id = p_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_company(v_company); -- the same lock as the company's own writes
  SELECT * INTO f FROM wf.ws_feedback x WHERE x.id = p_id;
  IF f.withdrawn_at IS NOT NULL OR f.result IS NOT NULL OR (f.answer IS NOT NULL) IS DISTINCT FROM p_answered THEN RETURN false; END IF;
  IF p_duplicate_of IS NOT NULL AND NOT EXISTS (SELECT 1 FROM wf.ws_feedback o WHERE o.id = p_duplicate_of AND o.company = f.company
       AND o.id <> f.id AND o.withdrawn_at IS NULL AND o.result = 'clear') THEN
    RETURN false;
  END IF;
  v_ask := p_result = 'unclear' AND p_question IS NOT NULL AND f.question IS NULL;
  UPDATE wf.ws_feedback SET result = p_result, check_reason = p_reason, kind = p_kind, checked_topic = p_topic, duplicate_of = p_duplicate_of,
         checked_at = clock_timestamp(), question = CASE WHEN v_ask THEN p_question ELSE question END
   WHERE id = f.id;
  IF v_ask AND EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = f.user_id AND u.status = 'active') THEN
    PERFORM wf._ws_notify(f.user_id, 'feedback_question', 'About the feedback you sent on ' || wf._ws_day(f.created_at)
      || ': one question is waiting for you under Give feedback.');
  END IF;
  RETURN true;
END $$;
DROP FUNCTION wf.ws_worth_of(text, uuid), wf.ws_worth_set(text, uuid, integer, bigint, text, text), wf.ws_worth_remove(text, uuid), wf.ws_worth_confirm(text, uuid, boolean), wf.ws_worth(text),
  wf.ws_worth_share(text, boolean, boolean, text), wf.ws_owner_worth(), wf.wc_worth_ask(timestamptz), wf._wo_months(text, text[], boolean), wf._wo_json(wf.ws_worth), wf._wo_real(wf.ws_results), wf._wo_month(timestamptz);
DROP TABLE wf.ws_worth_asked, wf.ws_worth_sharing, wf.ws_worth;
