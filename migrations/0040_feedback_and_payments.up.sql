-- 0040: feedback from companies, the owner's review of it, and payments (ADR-0049).
--   * Same rules as 0036: wf_member has no table access and every member function
--     takes the session token's hash first.
--   * What leaves a company: the masked text, the rating, the topic, the company and
--     the day. The owner's functions (wf.ws_owner_*) never read a company's people,
--     files, parcels or changes, and hand out no user ids.
--   * The site masks the text before it arrives; the database refuses text that still
--     holds an email address or nine digits in a row.
--   * The owner's decisions are append-only. Approving records a decision and nothing
--     else: no agent is changed.
--   * Money is integer paise, INR. No function moves money.
--   * New error codes:
--       WF190  too much feedback today
--       WF191  not possible for this feedback (already withdrawn or answered, or no question)
--       WF192  there is nothing new to review, or a review was made in the last 7 days
--       WF193  that decision is not possible (old review, already undone or replaced)
-- Rollback: the matching down file. It drops all feedback, reviews, decisions, plans and payments.

CREATE TABLE wf.ws_feedback (
  id             bigserial PRIMARY KEY,
  company        text NOT NULL REFERENCES wf.ws_companies (project_id) ON DELETE CASCADE,
  user_id        uuid NOT NULL,
  rating         integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  topic          text NOT NULL CHECK (topic IN ('home', 'files', 'courier', 'account', 'file_sorter', 'guide', 'competitor_analyst', 'marketing', 'other')),
  body           text NOT NULL CHECK (length(body) <= 4000),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at   timestamptz,
  -- The Feedback Agent's check; NULL until checked, and again after an answer.
  result         text CHECK (result IN ('clear', 'duplicate', 'unclear')),
  check_reason   text CHECK (length(check_reason) <= 200),
  kind           text CHECK (kind IN ('wrong_result', 'not_working', 'too_slow', 'hard_to_understand', 'missing', 'praise', 'other')),
  checked_topic  text,
  duplicate_of   bigint REFERENCES wf.ws_feedback (id) ON DELETE SET NULL,
  checked_at     timestamptz,
  question       text CHECK (length(question) <= 500), -- the one follow-up question
  answer         text CHECK (length(answer) <= 4000),
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company) ON DELETE CASCADE
);
CREATE INDEX ws_feedback_company ON wf.ws_feedback (company, id);
CREATE INDEX ws_feedback_user ON wf.ws_feedback (user_id, created_at);

CREATE TABLE wf.ws_reviews (
  id       bigserial PRIMARY KEY,
  made_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  made_by  text NOT NULL,
  trigger  text NOT NULL CHECK (trigger IN ('request', 'weekly'))
);
CREATE TABLE wf.ws_improvements (
  id         bigserial PRIMARY KEY,
  review_id  bigint NOT NULL REFERENCES wf.ws_reviews (id),
  topic      text NOT NULL,
  kind       text NOT NULL,
  proposal   jsonb, -- the Trainer's, set once when the review is made
  UNIQUE (review_id, topic, kind)
);
CREATE TABLE wf.ws_improvement_items (
  improvement_id  bigint NOT NULL REFERENCES wf.ws_improvements (id),
  feedback_id     bigint NOT NULL REFERENCES wf.ws_feedback (id) ON DELETE CASCADE,
  PRIMARY KEY (improvement_id, feedback_id)
);
CREATE INDEX ws_improvement_items_feedback ON wf.ws_improvement_items (feedback_id);

CREATE TABLE wf.ws_decisions (
  id              bigserial PRIMARY KEY,
  improvement_id  bigint NOT NULL REFERENCES wf.ws_improvements (id),
  decision        text CHECK (decision IN ('approve', 'not_now', 'ask')), -- NULL: an undo
  reason          text CHECK (length(reason) BETWEEN 1 AND 500),
  decided_by      text NOT NULL,
  at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  undoes          bigint REFERENCES wf.ws_decisions (id),
  undone_by       bigint REFERENCES wf.ws_decisions (id),
  CHECK ((decision IS NULL) = (undoes IS NOT NULL))
);
CREATE INDEX ws_decisions_improvement ON wf.ws_decisions (improvement_id, id);
CREATE TRIGGER ws_decisions_append_only BEFORE UPDATE OR DELETE ON wf.ws_decisions FOR EACH ROW EXECUTE FUNCTION wf.ws_changes_append_only();

CREATE TABLE wf.ws_plans (
  company               text PRIMARY KEY REFERENCES wf.ws_companies (project_id),
  base_paise            bigint NOT NULL CHECK (base_paise BETWEEN 0 AND 100000000000),
  per_department_paise  bigint NOT NULL CHECK (per_department_paise BETWEEN 0 AND 100000000000),
  departments           integer NOT NULL CHECK (departments BETWEEN 0 AND 100),
  currency              text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  reference             text NOT NULL UNIQUE CHECK (reference ~ '^[A-Za-z0-9_-]{3,64}$')
);
CREATE TABLE wf.ws_plan_changes (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  who        text NOT NULL,
  before     jsonb, -- NULL: there was no plan
  after      jsonb, -- NULL: the plan was removed
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  undoes     bigint REFERENCES wf.ws_plan_changes (id),
  undone_by  bigint REFERENCES wf.ws_plan_changes (id)
);
CREATE TRIGGER ws_plan_changes_append_only BEFORE UPDATE OR DELETE ON wf.ws_plan_changes FOR EACH ROW EXECUTE FUNCTION wf.ws_changes_append_only();

-- Payments as the provider reported them. Which company one belongs to is read
-- from its reference and the plans, never stored.
CREATE TABLE wf.ws_payments (
  provider_id     text PRIMARY KEY CHECK (provider_id ~ '^[A-Za-z0-9_-]{3,64}$'),
  amount_paise    bigint NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 100000000000),
  currency        text NOT NULL CHECK (currency = 'INR'),
  status          text NOT NULL CHECK (status IN ('created', 'failed', 'authorized', 'captured', 'refunded')),
  refunded_paise  bigint NOT NULL CHECK (refunded_paise >= 0),
  reference       text CHECK (reference ~ '^[A-Za-z0-9_-]{3,64}$'),
  paid_at         timestamptz NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (refunded_paise <= amount_paise),
  CHECK (refunded_paise = 0 OR status IN ('captured', 'refunded'))
);

-- ---- helpers ----
-- Masked text only, and no characters that hide or reorder it.
CREATE FUNCTION wf._ws_feedback_text(p_text text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t text := btrim(replace(COALESCE(p_text, ''), E'\r', ''), E' \t\n');
BEGIN
  IF length(t) > 4000 OR t ~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]' THEN
    RAISE EXCEPTION 'the text is too long or holds characters that are not allowed' USING ERRCODE = 'WF153';
  END IF;
  IF t ~ '[^[:space:]@]+@[^[:space:]@]+\.[A-Za-z]{2,}' OR t ~ '[0-9]{9,}' THEN
    RAISE EXCEPTION 'the text was not masked' USING ERRCODE = 'WF153';
  END IF;
  RETURN t;
END $$;

CREATE FUNCTION wf._ws_feedback_mine(me wf.ws_users, p_id bigint) RETURNS wf.ws_feedback
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE f wf.ws_feedback;
BEGIN
  SELECT * INTO f FROM wf.ws_feedback x WHERE x.id = p_id AND x.user_id = me.id AND x.company = me.company;
  IF f.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN f;
END $$;

CREATE FUNCTION wf._ws_day(p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
$$;

-- What the owner may see: not withdrawn, and the company is not disabled.
CREATE FUNCTION wf._ws_feedback_visible() RETURNS SETOF wf.ws_feedback
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT f.* FROM wf.ws_feedback f JOIN wf.ws_companies c ON c.project_id = f.company
   WHERE f.withdrawn_at IS NULL AND c.disabled_at IS NULL
$$;

-- The decision that stands for an improvement, if any: undoing one brings back the one before it.
CREATE FUNCTION wf._ws_decision(p_improvement bigint) RETURNS wf.ws_decisions
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT * FROM wf.ws_decisions d WHERE d.improvement_id = p_improvement AND d.decision IS NOT NULL AND d.undone_by IS NULL ORDER BY d.id DESC LIMIT 1
$$;

-- ---- members ----
CREATE FUNCTION wf.ws_feedback_send(p_token_hash text, p_rating integer, p_topic text, p_body text) RETURNS bigint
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
    RAISE EXCEPTION 'too much feedback today' USING ERRCODE = 'WF190';
  END IF;
  INSERT INTO wf.ws_feedback (company, user_id, rating, topic, body) VALUES (me.company, me.id, p_rating, p_topic, v_body) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_feedback_sent', me.company, jsonb_build_object('feedback', v_id, 'by', me.id));
  RETURN v_id;
END $$;

-- My own, newest first.
CREATE FUNCTION wf.ws_feedback_mine(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'date', wf._ws_day(f.created_at), 'rating', f.rating, 'topic', f.topic,
            'text', f.body, 'withdrawn', f.withdrawn_at IS NOT NULL, 'question', f.question, 'answer', f.answer,
            'inReview', EXISTS (SELECT 1 FROM wf.ws_improvement_items i WHERE i.feedback_id = f.id)) ORDER BY f.id DESC), '[]')
            FROM (SELECT * FROM wf.ws_feedback x WHERE x.user_id = me.id AND x.company = me.company ORDER BY x.id DESC LIMIT 100) f);
END $$;

-- A company admin: the company's masked feedback, without who wrote it. Withdrawn text is not shown.
CREATE FUNCTION wf.ws_feedback_company(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'date', wf._ws_day(f.created_at), 'rating', f.rating, 'topic', f.topic,
            'text', CASE WHEN f.withdrawn_at IS NULL THEN f.body END, 'answer', CASE WHEN f.withdrawn_at IS NULL THEN f.answer END,
            'withdrawn', f.withdrawn_at IS NOT NULL) ORDER BY f.id DESC), '[]')
            FROM (SELECT * FROM wf.ws_feedback x WHERE x.company = me.company ORDER BY x.id DESC LIMIT 200) f);
END $$;

-- At any stage. From then on the owner's functions no longer show it or count it.
CREATE FUNCTION wf.ws_feedback_withdraw(p_token_hash text, p_id bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_feedback;
BEGIN
  f := wf._ws_feedback_mine(me, p_id);
  IF f.withdrawn_at IS NOT NULL THEN RAISE EXCEPTION 'already withdrawn' USING ERRCODE = 'WF191'; END IF;
  UPDATE wf.ws_feedback SET withdrawn_at = clock_timestamp() WHERE id = f.id;
  -- What repeated it is checked again, so the complaint is not lost with it.
  UPDATE wf.ws_feedback SET result = NULL, check_reason = NULL, kind = NULL, checked_topic = NULL, duplicate_of = NULL, checked_at = NULL
   WHERE duplicate_of = f.id;
  PERFORM wf._ws_audit('workspace_feedback_withdrawn', me.company, jsonb_build_object('feedback', f.id, 'by', me.id));
END $$;

-- The answer to the one follow-up question; the feedback is then checked again.
CREATE FUNCTION wf.ws_feedback_answer(p_token_hash text, p_id bigint, p_answer text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_feedback; v_answer text;
BEGIN
  f := wf._ws_feedback_mine(me, p_id);
  v_answer := wf._ws_feedback_text(p_answer);
  IF length(v_answer) NOT BETWEEN 1 AND 2500 THEN RAISE EXCEPTION 'write an answer' USING ERRCODE = 'WF153'; END IF;
  IF f.withdrawn_at IS NOT NULL OR f.question IS NULL OR f.answer IS NOT NULL THEN RAISE EXCEPTION 'no question is waiting' USING ERRCODE = 'WF191'; END IF;
  UPDATE wf.ws_feedback SET answer = v_answer, result = NULL, check_reason = NULL, kind = NULL, checked_topic = NULL, duplicate_of = NULL, checked_at = NULL
   WHERE id = f.id;
  PERFORM wf._ws_audit('workspace_feedback_answered', me.company, jsonb_build_object('feedback', f.id, 'by', me.id));
END $$;

-- ---- the owner (wf_human) ----
-- What the Feedback Agent reads to check: the visible feedback, without who wrote it.
CREATE FUNCTION wf.ws_owner_feedback_items() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'company', f.company, 'date', wf._ws_day(f.created_at), 'rating', f.rating,
    'topic', f.topic, 'text', f.body, 'answer', f.answer, 'asked', f.question IS NOT NULL, 'result', f.result, 'reason', f.check_reason,
    'kind', f.kind, 'checkedTopic', f.checked_topic, 'duplicateOf', f.duplicate_of) ORDER BY f.id), '[]')
    FROM wf._ws_feedback_visible() f
$$;

-- Records one check. False, and nothing changes, if the feedback was checked, answered or withdrawn meanwhile.
CREATE FUNCTION wf.ws_owner_feedback_check(p_operator text, p_id bigint, p_answered boolean, p_result text, p_reason text, p_kind text,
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

-- The final review: everything clear that is not praise and not already approved, grouped by
-- topic and kind. Reviews are made one at a time.
CREATE FUNCTION wf.ws_owner_review_make(p_operator text, p_trigger text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_items bigint[]; v_last bigint; v_review bigint; g record; v_improvement bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_trigger IS NULL OR p_trigger NOT IN ('request', 'weekly') THEN RAISE EXCEPTION 'unknown trigger' USING ERRCODE = 'WF153'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_review'));
  IF p_trigger = 'weekly' AND EXISTS (SELECT 1 FROM wf.ws_reviews r WHERE r.made_at > clock_timestamp() - interval '7 days') THEN
    RAISE EXCEPTION 'a review was made in the last 7 days' USING ERRCODE = 'WF192';
  END IF;
  v_items := ARRAY(SELECT f.id FROM wf._ws_feedback_visible() f WHERE f.result = 'clear' AND f.kind <> 'praise'
    AND NOT EXISTS (SELECT 1 FROM wf.ws_improvement_items i WHERE i.feedback_id = f.id AND (wf._ws_decision(i.improvement_id)).decision = 'approve')
    ORDER BY f.id);
  SELECT max(r.id) INTO v_last FROM wf.ws_reviews r;
  IF cardinality(v_items) = 0 OR v_items = ARRAY(SELECT i.feedback_id FROM wf.ws_improvements m JOIN wf.ws_improvement_items i ON i.improvement_id = m.id
       JOIN wf._ws_feedback_visible() f ON f.id = i.feedback_id WHERE m.review_id = v_last ORDER BY i.feedback_id) THEN
    RAISE EXCEPTION 'there is nothing new to review' USING ERRCODE = 'WF192';
  END IF;
  INSERT INTO wf.ws_reviews (made_by, trigger) VALUES (p_operator, p_trigger) RETURNING id INTO v_review;
  FOR g IN SELECT f.checked_topic AS topic, f.kind, array_agg(f.id) AS ids FROM wf.ws_feedback f WHERE f.id = ANY (v_items) GROUP BY 1, 2 ORDER BY 1, 2 LOOP
    INSERT INTO wf.ws_improvements (review_id, topic, kind) VALUES (v_review, g.topic, g.kind) RETURNING id INTO v_improvement;
    INSERT INTO wf.ws_improvement_items (improvement_id, feedback_id) SELECT v_improvement, x FROM unnest(g.ids) x;
  END LOOP;
  PERFORM wf._ws_audit('workspace_review_made', '-', jsonb_build_object('review', v_review, 'operator', p_operator, 'trigger', p_trigger));
  RETURN v_review;
END $$;

-- The Trainer's proposal for one improvement, written once.
CREATE FUNCTION wf.ws_owner_proposal_set(p_operator text, p_improvement bigint, p_proposal jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' OR length(p_proposal::text) > 4000 THEN
    RAISE EXCEPTION 'a proposal is a small object' USING ERRCODE = 'WF153';
  END IF;
  UPDATE wf.ws_improvements SET proposal = p_proposal WHERE id = p_improvement AND proposal IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
END $$;

-- The owner's decision. It is recorded and nothing else happens.
CREATE FUNCTION wf.ws_owner_decide(p_operator text, p_improvement bigint, p_decision text, p_reason text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE m wf.ws_improvements; v_reason text := btrim(COALESCE(p_reason, '')); v_id bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'not_now', 'ask') OR length(v_reason) NOT BETWEEN 1 AND 500 OR v_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'choose a decision and give a reason of 1 to 500 characters' USING ERRCODE = 'WF153';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_review'));
  SELECT * INTO m FROM wf.ws_improvements x WHERE x.id = p_improvement;
  IF m.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF m.review_id <> (SELECT max(r.id) FROM wf.ws_reviews r) THEN RAISE EXCEPTION 'a newer review replaced this one' USING ERRCODE = 'WF193'; END IF;
  IF (wf._ws_decision(m.id)).decision IS NOT DISTINCT FROM p_decision THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  INSERT INTO wf.ws_decisions (improvement_id, decision, reason, decided_by) VALUES (m.id, p_decision, v_reason, p_operator) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_review_decided', '-', jsonb_build_object('decision', v_id, 'improvement', m.id, 'operator', p_operator));
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_owner_decision_undo(p_operator text, p_decision bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_decisions; v_id bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_review'));
  SELECT * INTO d FROM wf.ws_decisions x WHERE x.id = p_decision;
  IF d.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  -- Only the decision that stands now.
  IF d.id IS DISTINCT FROM (wf._ws_decision(d.improvement_id)).id THEN RAISE EXCEPTION 'that decision no longer stands' USING ERRCODE = 'WF193'; END IF;
  INSERT INTO wf.ws_decisions (improvement_id, decided_by, undoes) VALUES (d.improvement_id, p_operator, d.id) RETURNING id INTO v_id;
  UPDATE wf.ws_decisions SET undone_by = v_id WHERE id = d.id;
  PERFORM wf._ws_audit('workspace_review_decision_undone', '-', jsonb_build_object('decision', d.id, 'undo', v_id, 'operator', p_operator));
  RETURN v_id;
END $$;

-- ---- plans and payments ----
CREATE FUNCTION wf._ws_plan_json(p_company text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('basePaise', p.base_paise, 'perDepartmentPaise', p.per_department_paise, 'departments', p.departments,
           'reference', p.reference, 'currency', p.currency) FROM wf.ws_plans p WHERE p.company = p_company
$$;

CREATE FUNCTION wf._ws_plan_write(p_company text, p_plan jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p_plan IS NULL THEN
    DELETE FROM wf.ws_plans WHERE company = p_company;
    RETURN;
  END IF;
  INSERT INTO wf.ws_plans (company, base_paise, per_department_paise, departments, reference)
  VALUES (p_company, (p_plan->>'basePaise')::bigint, (p_plan->>'perDepartmentPaise')::bigint, (p_plan->>'departments')::integer, p_plan->>'reference')
  ON CONFLICT (company) DO UPDATE SET base_paise = EXCLUDED.base_paise, per_department_paise = EXCLUDED.per_department_paise,
    departments = EXCLUDED.departments, reference = EXCLUDED.reference;
EXCEPTION
  WHEN unique_violation THEN RAISE EXCEPTION 'another company has that reference' USING ERRCODE = 'WF154';
  WHEN check_violation OR not_null_violation THEN RAISE EXCEPTION 'check the amounts and the reference' USING ERRCODE = 'WF153';
END $$;

CREATE FUNCTION wf.ws_owner_plan_set(p_operator text, p_company text, p_base bigint, p_per_department bigint, p_departments integer, p_reference text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_before jsonb; v_after jsonb; v_id bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM wf._ws_company(p_company);
  v_before := wf._ws_plan_json(p_company);
  PERFORM wf._ws_plan_write(p_company, jsonb_build_object('basePaise', p_base, 'perDepartmentPaise', p_per_department, 'departments', p_departments, 'reference', btrim(p_reference)));
  v_after := wf._ws_plan_json(p_company);
  IF v_before IS NOT DISTINCT FROM v_after THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  INSERT INTO wf.ws_plan_changes (company, who, before, after) VALUES (p_company, p_operator, v_before, v_after) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_plan_set', p_company, jsonb_build_object('change', v_id, 'operator', p_operator));
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_owner_plan_undo(p_operator text, p_change bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_plan_changes; v_id bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  SELECT * INTO c FROM wf.ws_plan_changes x WHERE x.id = p_change;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_company(c.company);
  SELECT * INTO c FROM wf.ws_plan_changes x WHERE x.id = p_change; -- after the lock
  IF c.undone_by IS NOT NULL OR wf._ws_plan_json(c.company) IS DISTINCT FROM c.after THEN
    RAISE EXCEPTION 'the plan has changed since' USING ERRCODE = 'WF157';
  END IF;
  PERFORM wf._ws_plan_write(c.company, c.before);
  INSERT INTO wf.ws_plan_changes (company, who, before, after, undoes) VALUES (c.company, p_operator, c.after, c.before, c.id) RETURNING id INTO v_id;
  UPDATE wf.ws_plan_changes SET undone_by = v_id WHERE id = c.id;
  PERFORM wf._ws_audit('workspace_plan_undone', c.company, jsonb_build_object('change', v_id, 'operator', p_operator));
  RETURN v_id;
END $$;

-- One payment as the provider reports it now. 'new', 'updated', 'unchanged', or 'conflict'
-- (the same id with another amount, reference or time: nothing is changed). A status never
-- goes backwards and a refunded amount never shrinks, so an old report cannot undo a newer one.
CREATE FUNCTION wf.ws_owner_payment_record(p_operator text, p_id text, p_amount bigint, p_currency text, p_status text,
                                           p_refunded bigint, p_reference text, p_paid_at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_payments; ranks text[] := ARRAY['created', 'failed', 'authorized', 'captured', 'refunded']; v_status text; v_refunded bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_payment'), hashtext(COALESCE(p_id, '')));
  SELECT * INTO p FROM wf.ws_payments x WHERE x.provider_id = p_id;
  IF p.provider_id IS NULL THEN
    BEGIN
      INSERT INTO wf.ws_payments (provider_id, amount_paise, currency, status, refunded_paise, reference, paid_at)
      VALUES (p_id, p_amount, p_currency, p_status, p_refunded, p_reference, p_paid_at);
    EXCEPTION WHEN check_violation OR not_null_violation THEN RAISE EXCEPTION 'that payment is not well formed' USING ERRCODE = 'WF153';
    END;
    PERFORM wf._ws_audit('workspace_payment_recorded', '-', jsonb_build_object('payment', p_id, 'status', p_status));
    RETURN 'new';
  END IF;
  IF p.amount_paise IS DISTINCT FROM p_amount OR p.currency IS DISTINCT FROM p_currency OR p.reference IS DISTINCT FROM p_reference
     OR p.paid_at IS DISTINCT FROM p_paid_at OR p_status IS NULL OR NOT p_status = ANY (ranks) OR p_refunded IS NULL THEN
    PERFORM wf._ws_audit('workspace_payment_conflict', '-', jsonb_build_object('payment', p_id));
    RETURN 'conflict';
  END IF;
  v_status := CASE WHEN array_position(ranks, p_status) > array_position(ranks, p.status) THEN p_status ELSE p.status END;
  v_refunded := greatest(p.refunded_paise, p_refunded);
  IF v_status = p.status AND v_refunded = p.refunded_paise THEN RETURN 'unchanged'; END IF;
  BEGIN
    UPDATE wf.ws_payments SET status = v_status, refunded_paise = v_refunded, updated_at = clock_timestamp() WHERE provider_id = p_id;
  EXCEPTION WHEN check_violation THEN RAISE EXCEPTION 'that payment is not well formed' USING ERRCODE = 'WF153';
  END;
  PERFORM wf._ws_audit('workspace_payment_updated', '-', jsonb_build_object('payment', p_id, 'status', v_status));
  RETURN 'updated';
END $$;

-- ---- the owner's dashboard: one snapshot of everything it may see ----
-- Companies (id, name, since, disabled), feedback, reviews, decisions, lessons and money.
-- No people, departments, files, parcels or changes.
CREATE FUNCTION wf.ws_owner_dashboard() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH visible AS (SELECT * FROM wf._ws_feedback_visible()),
  latest AS (SELECT * FROM wf.ws_reviews r ORDER BY r.id DESC LIMIT 1),
  improvements AS (
    SELECT m.id, m.topic, m.kind, m.proposal,
           count(DISTINCT v.company) AS companies, count(v.id) AS items,
           round(avg(v.rating), 2) AS average, min(v.rating) AS worst,
           count(*) - count(v.id) AS withdrawn,
           (SELECT count(*) FROM visible d WHERE d.duplicate_of IN (SELECT i2.feedback_id FROM wf.ws_improvement_items i2 WHERE i2.improvement_id = m.id)) AS repeats,
           COALESCE(jsonb_agg(v.id ORDER BY v.id) FILTER (WHERE v.id IS NOT NULL), '[]') AS ids,
           COALESCE(jsonb_agg(DISTINCT v.company) FILTER (WHERE v.id IS NOT NULL), '[]') AS names,
           -- Up to three examples, from different companies where there are enough.
           (SELECT COALESCE(jsonb_agg(jsonb_build_object('company', q.company, 'text', left(q.body, 200)) ORDER BY q.id), '[]')
              FROM (SELECT * FROM (SELECT x.id, x.company, x.body, row_number() OVER (PARTITION BY x.company ORDER BY x.rating, x.id) AS n
                      FROM wf.ws_improvement_items i3 JOIN visible x ON x.id = i3.feedback_id WHERE i3.improvement_id = m.id AND x.body <> '') y
                     ORDER BY y.n, y.id LIMIT 3) q) AS quotes
      FROM latest l JOIN wf.ws_improvements m ON m.review_id = l.id
      JOIN wf.ws_improvement_items i ON i.improvement_id = m.id
      LEFT JOIN visible v ON v.id = i.feedback_id
     GROUP BY m.id
  ),
  money AS (
    SELECT p.*, pl.company FROM wf.ws_payments p LEFT JOIN wf.ws_plans pl ON pl.reference = p.reference
  )
  SELECT jsonb_build_object(
    'companies', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.project_id, 'name', c.name, 'since', wf._ws_day(c.created_at),
        'disabled', c.disabled_at IS NOT NULL) ORDER BY c.project_id), '[]') FROM wf.ws_companies c),
    'feedback', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'company', f.company, 'date', wf._ws_day(f.created_at),
        'rating', f.rating, 'topic', f.topic, 'text', f.body, 'answer', f.answer,
        'check', CASE WHEN f.result IS NULL THEN NULL ELSE jsonb_build_object('result', f.result, 'reason', f.check_reason,
          'kind', f.kind, 'topic', f.checked_topic, 'duplicateOf', f.duplicate_of) END) ORDER BY f.id DESC), '[]')
        FROM (SELECT * FROM visible ORDER BY id DESC LIMIT 500) f),
    'review', (SELECT jsonb_build_object('id', l.id, 'date', wf._ws_day(l.made_at), 'trigger', l.trigger,
        'improvements', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'topic', m.topic, 'kind', m.kind,
            'counts', jsonb_build_object('companies', m.companies, 'items', m.items, 'repeats', m.repeats,
              'averageRating', m.average, 'worstRating', m.worst, 'withdrawnSince', m.withdrawn),
            'companies', m.names, 'feedbackIds', m.ids, 'quotes', m.quotes, 'proposal', m.proposal,
            'decision', (SELECT jsonb_build_object('id', d.id, 'decision', d.decision, 'reason', d.reason, 'by', d.decided_by, 'at', d.at)
                           FROM wf._ws_decision(m.id) d WHERE d.id IS NOT NULL))
            -- Most companies first, then the worst.
            ORDER BY m.companies DESC, m.worst, m.average, m.items DESC, m.id), '[]')
            FROM improvements m WHERE m.items > 0)) FROM latest l),
    'reviewDue', NOT EXISTS (SELECT 1 FROM wf.ws_reviews r WHERE r.made_at > clock_timestamp() - interval '7 days'),
    'decisions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 'improvement', d.improvement_id, 'topic', m.topic, 'kind', m.kind,
        'decision', d.decision, 'reason', d.reason, 'by', d.decided_by, 'at', d.at, 'undoes', d.undoes, 'undoneBy', d.undone_by) ORDER BY d.id DESC), '[]')
        FROM (SELECT * FROM wf.ws_decisions ORDER BY id DESC LIMIT 200) d JOIN wf.ws_improvements m ON m.id = d.improvement_id),
    'lessons', (SELECT COALESCE(jsonb_agg(jsonb_build_object('decision', d.id, 'improvement', m.id, 'agent', m.proposal->>'agent',
        'teach', m.proposal->>'teach', 'measure', m.proposal->>'measure', 'at', d.at,
        'status', CASE WHEN d.id = (wf._ws_decision(m.id)).id THEN 'queued' ELSE 'cancelled' END) ORDER BY d.id DESC), '[]')
        FROM wf.ws_decisions d JOIN wf.ws_improvements m ON m.id = d.improvement_id
       WHERE d.decision = 'approve' AND (m.proposal->>'needsAppChange')::boolean IS FALSE),
    'plans', (SELECT COALESCE(jsonb_agg(jsonb_build_object('company', p.company, 'basePaise', p.base_paise,
        'perDepartmentPaise', p.per_department_paise, 'departments', p.departments,
        'monthlyPaise', p.base_paise + p.per_department_paise * p.departments, 'reference', p.reference) ORDER BY p.company), '[]')
        FROM wf.ws_plans p),
    'planChanges', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'company', c.company, 'by', c.who, 'at', c.at,
        'before', c.before, 'after', c.after, 'undoes', c.undoes, 'undoneBy', c.undone_by) ORDER BY c.id DESC), '[]')
        FROM (SELECT * FROM wf.ws_plan_changes ORDER BY id DESC LIMIT 100) c),
    -- Money that arrived: captured or refunded. Failed and unfinished payments count nothing.
    'received', (SELECT COALESCE(jsonb_agg(jsonb_build_object('company', t.company, 'receivedPaise', t.received, 'refundedPaise', t.refunded,
        'netPaise', t.received - t.refunded, 'failed', t.failed, 'lastPaid', t.last) ORDER BY t.company), '[]')
        FROM (SELECT company, COALESCE(sum(amount_paise) FILTER (WHERE status IN ('captured', 'refunded')), 0) AS received,
                     COALESCE(sum(CASE WHEN status = 'refunded' THEN amount_paise ELSE refunded_paise END), 0) AS refunded,
                     count(*) FILTER (WHERE status = 'failed') AS failed,
                     wf._ws_day(max(paid_at) FILTER (WHERE status IN ('captured', 'refunded'))) AS last
                FROM money WHERE company IS NOT NULL GROUP BY company) t),
    'unmatched', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.provider_id, 'date', wf._ws_day(u.paid_at), 'amountPaise', u.amount_paise,
        'refundedPaise', u.refunded_paise, 'status', u.status, 'reference', u.reference) ORDER BY u.paid_at DESC, u.provider_id), '[]')
        FROM (SELECT * FROM money WHERE company IS NULL ORDER BY paid_at DESC LIMIT 200) u)
  )
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
            AND p.proname ~ '^_?ws_(feedback|owner_feedback|owner_review|owner_proposal|owner_decide|owner_decision|owner_plan|owner_payment|owner_dashboard|plan_|day|decision)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname LIKE 'ws\_owner\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname LIKE 'ws\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
