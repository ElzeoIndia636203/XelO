-- Allow students to take and submit the session Pre-test even after
-- faculty saves attendance (until the student submits their single attempt).

CREATE OR REPLACE FUNCTION start_test(
  p_session_id uuid,
  p_bank bank_type
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_sess public.sessions%ROWTYPE;
  v_batch_id uuid;
  v_run public.session_runs%ROWTYPE;
  v_existing public.test_attempts%ROWTYPE;
  v_req_qs integer := 0;
  v_passed_qs integer := 0;
  v_post_deadline timestamptz;
  v_item_ids uuid[];
  v_items jsonb;
  v_attempt_id uuid;
  v_started timestamptz;
BEGIN
  SELECT * INTO v_sess FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT is_course_student(v_sess.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_sess.status NOT IN ('active', 'conducted') THEN
    RAISE EXCEPTION 'session_not_open';
  END IF;

  SELECT e.batch_id INTO v_batch_id
  FROM public.enrollments e
  WHERE e.course_id = v_sess.course_id AND e.student_id = v_uid;

  SELECT * INTO v_run
  FROM public.session_runs
  WHERE session_id = p_session_id AND batch_id = v_batch_id;

  SELECT * INTO v_existing
  FROM public.test_attempts
  WHERE session_id = p_session_id AND student_id = v_uid AND bank = p_bank;

  IF FOUND THEN
    IF v_existing.submitted_at IS NOT NULL THEN
      RAISE EXCEPTION 'already_submitted';
    END IF;

    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object('id', bi.id, 'level', bi.level::text, 'stem', bi.stem, 'options', bi.options)
        ORDER BY array_position(v_existing.item_ids, bi.id)
      ),
      '[]'::jsonb
    )
    INTO v_items
    FROM public.bank_items bi
    WHERE bi.id = ANY(v_existing.item_ids);

    RETURN jsonb_build_object(
      'attempt_id', v_existing.id,
      'bank', p_bank::text,
      'started_at', v_existing.started_at,
      'items', v_items
    );
  END IF;

  IF p_bank = 'post' THEN
    SELECT count(*)::integer INTO v_req_qs
    FROM public.session_questions
    WHERE session_id = p_session_id;

    SELECT count(DISTINCT sq.question_id)::integer INTO v_passed_qs
    FROM public.session_questions sq
    JOIN public.submissions sub
      ON sub.question_id = sq.question_id
     AND sub.student_id = v_uid
     AND sub.mode = 'submit'
     AND sub.hidden_total > 0
     AND sub.hidden_passed = sub.hidden_total
    WHERE sq.session_id = p_session_id;

    IF v_req_qs < 2 OR v_passed_qs < v_req_qs THEN
      RAISE EXCEPTION 'post_test_locked';
    END IF;

    v_post_deadline := coalesce(
      v_run.post_close,
      v_sess.post_close,
      (((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp + time '23:59') AT TIME ZONE 'Asia/Kolkata')
    );
    IF now() > v_post_deadline THEN
      RAISE EXCEPTION 'test_closed';
    END IF;

    WITH picked AS (
      (SELECT id FROM public.bank_items WHERE session_id = p_session_id AND bank = 'post' AND level = 'easy' AND approved ORDER BY random() LIMIT 1)
      UNION ALL
      (SELECT id FROM public.bank_items WHERE session_id = p_session_id AND bank = 'post' AND level = 'medium' AND approved ORDER BY random() LIMIT 2)
      UNION ALL
      (SELECT id FROM public.bank_items WHERE session_id = p_session_id AND bank = 'post' AND level = 'hard' AND approved ORDER BY random() LIMIT 2)
    )
    SELECT array_agg(id) INTO v_item_ids FROM picked;
  ELSE
    WITH picked AS (
      (SELECT id FROM public.bank_items WHERE session_id = p_session_id AND bank = 'pre' AND level = 'easy' AND approved ORDER BY random() LIMIT 2)
      UNION ALL
      (SELECT id FROM public.bank_items WHERE session_id = p_session_id AND bank = 'pre' AND level = 'medium' AND approved ORDER BY random() LIMIT 2)
      UNION ALL
      (SELECT id FROM public.bank_items WHERE session_id = p_session_id AND bank = 'pre' AND level = 'hard' AND approved ORDER BY random() LIMIT 1)
    )
    SELECT array_agg(id) INTO v_item_ids FROM picked;
  END IF;

  IF coalesce(array_length(v_item_ids, 1), 0) <> 5 THEN
    RAISE EXCEPTION 'bank_incomplete';
  END IF;

  INSERT INTO public.test_attempts (institution_id, session_id, student_id, bank, item_ids)
  VALUES (v_sess.institution_id, p_session_id, v_uid, p_bank, v_item_ids)
  RETURNING id, started_at INTO v_attempt_id, v_started;

  -- Intentionally exclude answer column
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object('id', bi.id, 'level', bi.level::text, 'stem', bi.stem, 'options', bi.options)
      ORDER BY array_position(v_item_ids, bi.id)
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM public.bank_items bi
  WHERE bi.id = ANY(v_item_ids);

  RETURN jsonb_build_object(
    'attempt_id', v_attempt_id,
    'bank', p_bank::text,
    'started_at', v_started,
    'items', v_items
  );
END;
$$;

CREATE OR REPLACE FUNCTION submit_test(
  p_attempt_id uuid,
  p_answers jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_att public.test_attempts%ROWTYPE;
  v_sess public.sessions%ROWTYPE;
  v_batch_id uuid;
  v_run public.session_runs%ROWTYPE;
  v_post_deadline timestamptz;
  v_score integer := 0;
  v_total integer;
BEGIN
  SELECT * INTO v_att FROM public.test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_att.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_att.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'already_submitted';
  END IF;

  SELECT * INTO v_sess FROM public.sessions WHERE id = v_att.session_id;
  SELECT e.batch_id INTO v_batch_id
  FROM public.enrollments e
  WHERE e.course_id = v_sess.course_id AND e.student_id = v_att.student_id;

  SELECT * INTO v_run
  FROM public.session_runs
  WHERE session_id = v_att.session_id AND batch_id = v_batch_id;

  IF v_att.bank = 'post' THEN
    v_post_deadline := coalesce(
      v_run.post_close,
      v_sess.post_close,
      (((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp + time '23:59') AT TIME ZONE 'Asia/Kolkata')
    );
    IF now() > v_post_deadline THEN
      RAISE EXCEPTION 'test_closed';
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_score
  FROM public.bank_items bi
  WHERE bi.id = ANY(v_att.item_ids)
    AND jsonb_typeof(coalesce(p_answers, '{}'::jsonb)) = 'object'
    AND (p_answers ->> bi.id::text) ~ '^\d+$'
    AND (p_answers ->> bi.id::text)::integer = bi.answer;

  v_total := coalesce(array_length(v_att.item_ids, 1), 5);

  UPDATE public.test_attempts
  SET answers = coalesce(p_answers, '{}'::jsonb), score = v_score, submitted_at = now()
  WHERE id = p_attempt_id;

  PERFORM public.audit(
    'submit_test',
    'test_attempt',
    p_attempt_id::text,
    jsonb_build_object('bank', v_att.bank::text, 'score', v_score, 'total', v_total),
    v_att.institution_id
  );

  RETURN jsonb_build_object('score', v_score, 'total', v_total);
END;
$$;
