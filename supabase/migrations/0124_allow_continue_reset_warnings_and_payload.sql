-- Reset warning_count to 0 when faculty explicitly allows a student to continue
-- (keeping proctor_events, integrity_score, and reset_count for audit/history),
-- and include warning_count + integrity_score in student_get_instant_attempt so
-- the student IDE displays accurate warning counts on reload/continue.

CREATE OR REPLACE FUNCTION public.faculty_allow_continue_instant_attempt(
  p_attempt_id uuid,
  p_reason text DEFAULT ''
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_att public.instant_test_attempts%ROWTYPE;
  v_t public.instant_tests%ROWTYPE;
  v_next_count integer;
  v_deadline timestamptz;
  v_total_span interval;
  v_paused interval;
  v_new_started_at timestamptz;
  v_n integer;
  v_cur integer;
  v_new_locked integer[];
  v_new_q_started jsonb;
BEGIN
  SELECT * INTO v_att FROM public.instant_test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  SELECT * INTO v_t FROM public.instant_tests WHERE id = v_att.test_id;
  IF NOT (is_course_faculty(v_t.course_id) OR is_super_admin()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_att.cheating_marked THEN
    RAISE EXCEPTION 'cheating_terminated';
  END IF;

  IF NOT coalesce(v_att.auto_submitted_breach, false)
     AND v_att.active_hold_rule IS NULL
     AND v_att.submitted_at IS NULL
     AND coalesce(array_length(v_att.locked_idx, 1), 0) = 0 THEN
    RAISE EXCEPTION 'not_locked';
  END IF;

  v_next_count := coalesce(v_att.reset_count, 0) + 1;

  v_deadline := public.instant_test_deadline(p_attempt_id);
  v_total_span := v_deadline - coalesce(v_att.started_at, now());
  IF v_total_span < interval '1 minute' THEN
    v_total_span := make_interval(mins => greatest(1, coalesce(v_t.total_duration_minutes, 10)));
  END IF;

  v_paused := CASE
    WHEN v_att.submitted_at IS NOT NULL AND now() > v_att.submitted_at THEN now() - v_att.submitted_at
    ELSE interval '0 seconds'
  END;

  v_new_started_at := coalesce(v_att.started_at, now()) + v_paused;
  IF v_new_started_at > now() THEN
    v_new_started_at := now();
  END IF;

  IF (v_new_started_at + v_total_span) < (now() + interval '2 minutes') THEN
    v_new_started_at := now() - greatest(interval '0 seconds', v_total_span - least(v_total_span, interval '5 minutes'));
  END IF;

  v_n := greatest(1, coalesce(array_length(v_att.assigned_question_ids, 1), v_t.question_count, 1));
  v_cur := least(greatest(0, coalesce(v_att.current_idx, 0)), v_n - 1);
  v_new_locked := array_remove(coalesce(v_att.locked_idx, '{}'::integer[]), v_cur);
  v_new_q_started := jsonb_set(coalesce(v_att.question_started_at, '{}'::jsonb), ARRAY[v_cur::text], to_jsonb(now()), true);

  UPDATE public.instant_test_attempts
  SET reset_count = v_next_count,
      warning_count = 0,
      submitted_at = NULL,
      auto_submitted_breach = false,
      active_hold_rule = NULL,
      ended_reason = NULL,
      started_at = v_new_started_at,
      current_idx = v_cur,
      locked_idx = v_new_locked,
      question_started_at = v_new_q_started
  WHERE id = p_attempt_id;

  INSERT INTO public.proctor_events (
    institution_id, instant_attempt_id, assessment_type,
    event_type, severity, rule_id, level, detail, detail_json, reviewed_by, reviewed_at
  ) VALUES (
    v_att.institution_id, p_attempt_id, 'instant',
    'tab_switch', 1, 'FACULTY-CONTINUE', 'S0',
    'Faculty allowed student to continue (' || v_next_count || '): ' || coalesce(nullif(trim(p_reason), ''), 'Allowed to continue from saved progress'),
    jsonb_build_object('continue_count', v_next_count, 'reason', trim(coalesce(p_reason, ''))),
    me(), now()
  );

  PERFORM public.notify(
    v_att.student_id,
    'instant_continue',
    'Allowed to continue: ' || v_t.topic,
    'Faculty unlocked your attempt so you can continue from where you stopped.',
    '/app/student/instant-test/' || p_attempt_id,
    v_att.institution_id
  );

  PERFORM public.audit(
    'faculty_allow_continue_instant_attempt',
    'instant_test_attempt',
    p_attempt_id::text,
    jsonb_build_object('continue_count', v_next_count, 'reason', trim(coalesce(p_reason, ''))),
    v_att.institution_id
  );

  RETURN v_next_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.student_get_instant_attempt(p_attempt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_t public.instant_tests%ROWTYPE;
  v_att_status text;
  v_sanitized_qs jsonb := '[]'::jsonb;
  v_sanitized_pre jsonb := '[]'::jsonb;
  v_q jsonb;
  v_pq jsonb;
  v_assigned text[];
  v_qid text;
  v_deadline timestamptz;
  v_remaining integer;
  v_safe_proctor jsonb;
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_attempt.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_t FROM public.instant_tests WHERE id = v_attempt.test_id;

  SELECT attendance_status INTO v_att_status
  FROM public.instant_test_participants
  WHERE test_id = v_attempt.test_id
    AND student_id = v_attempt.student_id
  LIMIT 1;

  v_assigned := v_attempt.assigned_question_ids;
  IF coalesce(array_length(v_assigned, 1), 0) = 0 THEN
    v_assigned := public.pick_instant_question_ids(v_t.questions, v_t.question_count);
    UPDATE public.instant_test_attempts
    SET assigned_question_ids = v_assigned
    WHERE id = v_attempt.id;
  END IF;

  PERFORM public.advance_expired_instant_questions(v_attempt.id);
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id;

  v_deadline := public.instant_test_deadline(v_attempt.id);
  v_remaining := CASE
    WHEN v_attempt.submitted_at IS NOT NULL THEN 0
    ELSE greatest(0, floor(extract(epoch FROM (v_deadline - now())))::integer)
  END;

  FOREACH v_qid IN ARRAY v_assigned LOOP
    SELECT value INTO v_q
    FROM jsonb_array_elements(v_t.questions)
    WHERE value->>'id' = v_qid
    LIMIT 1;
    IF v_q IS NOT NULL THEN
      v_sanitized_qs := v_sanitized_qs || jsonb_build_array(
        jsonb_build_object(
          'id', v_q->>'id',
          'title', v_q->>'title',
          'statement', v_q->>'statement',
          'input_spec', coalesce(v_q->>'input_spec', ''),
          'output_spec', coalesce(v_q->>'output_spec', ''),
          'constraints', coalesce(v_q->>'constraints', ''),
          'sample_input', coalesce(v_q->>'sample_input', ''),
          'sample_output', coalesce(v_q->>'sample_output', ''),
          'difficulty', coalesce(v_q->>'difficulty', v_t.difficulty),
          'marks', coalesce((v_q->>'marks')::numeric, 0),
          'co_code', coalesce(v_q->>'co_code', v_t.co_code),
          'visible_tests', coalesce(v_q->'visible_tests', '[]'::jsonb),
          'hidden_count', jsonb_array_length(coalesce(v_q->'hidden_tests', '[]'::jsonb))
        )
      );
    END IF;
  END LOOP;

  FOR v_pq IN SELECT value FROM jsonb_array_elements(COALESCE(v_t.pretest_questions, '[]'::jsonb))
  LOOP
    v_sanitized_pre := v_sanitized_pre || jsonb_build_array(
      jsonb_build_object(
        'id', v_pq->>'id',
        'stem', v_pq->>'stem',
        'options', coalesce(v_pq->'options', '[]'::jsonb)
      )
    );
  END LOOP;

  v_safe_proctor := jsonb_build_object(
    'version', coalesce((v_t.proctor_config->'version')::int, 1),
    'level', coalesce((v_t.proctor_config->'level')::int, v_t.proctor_level, 2),
    'media', coalesce(v_t.proctor_config->'media', v_t.proctor_media, '{"camera":false,"microphone":false,"screenShare":true}'::jsonb),
    'ladder', coalesce(v_t.proctor_config->'ladder', '{"toast":1,"modal":2,"flag":3,"visit":5}'::jsonb),
    'score', coalesce(v_t.proctor_config->'score', '{"start":100,"clean":85,"reviewRequired":60,"dedupeSeconds":60}'::jsonb),
    'sampling', coalesce(v_t.proctor_config->'sampling', '{"faceMs":1000,"landmarksMs":1000,"objectsMs":3000,"identityMs":60000,"screenFrameMs":10000,"heartbeatMs":15000,"autosaveMs":10000}'::jsonb)
  );

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'test_id', v_t.id,
    'test_code', v_t.test_code,
    'topic', v_t.topic,
    'total_marks', v_t.total_marks,
    'status', v_t.status,
    'attendance_status', v_att_status,
    'cheating_marked', v_attempt.cheating_marked,
    'ended_reason', v_attempt.ended_reason,
    'warning_count', coalesce(v_attempt.warning_count, 0),
    'integrity_score', coalesce(v_attempt.integrity_score, 100),
    'allowed_langs', v_t.allowed_langs,
    'prn', v_attempt.prn,
    'student_name', v_attempt.student_name,
    'started_at', v_attempt.started_at,
    'server_now', now(),
    'deadline', v_deadline,
    'remaining_seconds', v_remaining,
    'submitted_at', v_attempt.submitted_at,
    'total_score', v_attempt.total_score,
    'pretest_count', v_t.pretest_count,
    'pretest_marks', v_t.pretest_marks,
    'pretest_score', v_attempt.pretest_score,
    'pretest_answers', v_attempt.pretest_answers,
    'pretest_draft', coalesce(v_attempt.pretest_draft, '{}'::jsonb),
    'pretest_questions', v_sanitized_pre,
    'coding_score', v_attempt.coding_score,
    'coding_override_score', v_attempt.coding_override_score,
    'viva_marks', v_t.viva_marks,
    'viva_score', v_attempt.viva_score,
    'final_score', v_attempt.final_score,
    'same_duration_per_q', v_t.same_duration_per_q,
    'total_duration_minutes', v_t.total_duration_minutes,
    'question_durations', v_t.question_durations,
    'progress', public.instant_attempt_progress_json(v_attempt.id),
    'proctor_config', v_safe_proctor,
    'answers', v_attempt.answers,
    'questions', v_sanitized_qs
  );
END;
$$;
