-- Enforce server-side exam time limits for instant coding tests.
-- Computes deadline from instant_test_attempts.started_at + instant_tests duration config
-- and rejects late answers in student_submit_instant_test, student_save_instant_draft,
-- and student_submit_instant_pretest.

CREATE OR REPLACE FUNCTION public.instant_test_deadline(p_attempt_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_t public.instant_tests%ROWTYPE;
  v_total_mins integer := 0;
  v_q_count integer;
  v_i integer;
  v_dur integer;
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT * INTO v_t FROM public.instant_tests WHERE id = v_attempt.test_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_t.same_duration_per_q = false
     AND jsonb_typeof(v_t.question_durations) = 'array'
     AND jsonb_array_length(v_t.question_durations) > 0 THEN
    v_q_count := least(
      jsonb_array_length(v_t.question_durations),
      greatest(1, coalesce(array_length(v_attempt.assigned_question_ids, 1), v_t.question_count, jsonb_array_length(v_t.question_durations)))
    );
    FOR v_i IN 0..(v_q_count - 1) LOOP
      v_dur := greatest(1, coalesce((v_t.question_durations->>v_i)::integer, 0));
      v_total_mins := v_total_mins + v_dur;
    END LOOP;
  END IF;

  IF v_total_mins <= 0 THEN
    v_total_mins := greatest(1, coalesce(v_t.total_duration_minutes, 60));
  END IF;

  RETURN v_attempt.started_at + make_interval(mins => v_total_mins);
END;
$$;

REVOKE ALL ON FUNCTION public.instant_test_deadline(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.instant_test_deadline(uuid) TO authenticated, service_role;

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

  v_deadline := public.instant_test_deadline(v_attempt.id);
  IF v_attempt.submitted_at IS NULL AND now() > v_deadline THEN
    UPDATE public.instant_test_attempts
    SET
      submitted_at = v_deadline,
      ended_reason = coalesce(nullif(ended_reason, ''), 'time_expired')
    WHERE id = v_attempt.id
    RETURNING * INTO v_attempt;
  END IF;

  v_remaining := greatest(0, floor(extract(epoch FROM (v_deadline - now())))::integer);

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
    'allowed_langs', v_t.allowed_langs,
    'prn', v_attempt.prn,
    'student_name', v_attempt.student_name,
    'started_at', v_attempt.started_at,
    'deadline', v_deadline,
    'remaining_seconds', v_remaining,
    'submitted_at', v_attempt.submitted_at,
    'total_score', v_attempt.total_score,
    'pretest_count', v_t.pretest_count,
    'pretest_marks', v_t.pretest_marks,
    'pretest_score', v_attempt.pretest_score,
    'pretest_answers', v_attempt.pretest_answers,
    'pretest_questions', v_sanitized_pre,
    'coding_score', v_attempt.coding_score,
    'coding_override_score', v_attempt.coding_override_score,
    'viva_marks', v_t.viva_marks,
    'viva_score', v_attempt.viva_score,
    'final_score', v_attempt.final_score,
    'same_duration_per_q', v_t.same_duration_per_q,
    'total_duration_minutes', v_t.total_duration_minutes,
    'question_durations', v_t.question_durations,
    'answers', v_attempt.answers,
    'questions', v_sanitized_qs
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.student_save_instant_draft(
  p_attempt_id uuid,
  p_question_id text,
  p_lang text,
  p_code text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_deadline timestamptz;
  v_existing jsonb;
  v_merged jsonb;
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_attempt.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF v_attempt.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'already_submitted';
  END IF;

  v_deadline := public.instant_test_deadline(p_attempt_id);
  IF now() > v_deadline THEN
    RAISE EXCEPTION 'deadline_passed';
  END IF;

  v_existing := COALESCE(v_attempt.answers -> p_question_id, '{}'::jsonb);
  v_merged := v_existing || jsonb_build_object(
    'lang', coalesce(nullif(trim(p_lang), ''), 'c'),
    'code', coalesce(p_code, ''),
    'updated_at', now()
  );

  UPDATE public.instant_test_attempts
  SET answers = jsonb_set(COALESCE(answers, '{}'::jsonb), ARRAY[p_question_id], v_merged, true)
  WHERE id = p_attempt_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.student_submit_instant_pretest(
  p_attempt_id uuid,
  p_answers jsonb
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_t public.instant_tests%ROWTYPE;
  v_deadline timestamptz;
  v_pq jsonb;
  v_total_q integer;
  v_correct integer := 0;
  v_picked integer;
  v_ans_text text;
  v_score numeric(6,2) := 0;
  v_eff_coding numeric(6,2);
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF v_attempt.student_id <> auth.uid() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF v_attempt.submitted_at IS NOT NULL THEN RAISE EXCEPTION 'already_submitted'; END IF;

  v_deadline := public.instant_test_deadline(p_attempt_id);
  IF now() > v_deadline THEN
    RAISE EXCEPTION 'deadline_passed';
  END IF;

  SELECT * INTO v_t FROM public.instant_tests WHERE id = v_attempt.test_id;
  IF v_t.status <> 'active' OR NOT v_t.active THEN
    RAISE EXCEPTION 'test_closed';
  END IF;

  v_total_q := jsonb_array_length(COALESCE(v_t.pretest_questions, '[]'::jsonb));
  IF v_total_q > 0 AND v_t.pretest_marks > 0 THEN
    FOR v_pq IN SELECT value FROM jsonb_array_elements(v_t.pretest_questions)
    LOOP
      v_ans_text := p_answers->>(v_pq->>'id');
      IF v_ans_text ~ '^\d+$' THEN
        v_picked := v_ans_text::integer;
        IF v_picked = COALESCE((v_pq->>'correct_index')::integer, -1) THEN
          v_correct := v_correct + 1;
        END IF;
      END IF;
    END LOOP;
    v_score := round((v_correct::numeric / v_total_q::numeric) * v_t.pretest_marks, 2);
  END IF;

  v_eff_coding := COALESCE(v_attempt.coding_override_score, v_attempt.coding_score, 0);

  UPDATE public.instant_test_attempts
  SET pretest_answers = COALESCE(p_answers, '{}'::jsonb),
      pretest_score = v_score,
      final_score = round(v_score + v_eff_coding + COALESCE(viva_score, 0), 2)
  WHERE id = p_attempt_id;

  RETURN v_score;
END;
$$;

CREATE OR REPLACE FUNCTION public.student_submit_instant_test(p_attempt_id uuid)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_deadline timestamptz;
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_attempt.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF v_attempt.submitted_at IS NOT NULL THEN
    RETURN v_attempt.total_score;
  END IF;

  v_deadline := public.instant_test_deadline(p_attempt_id);
  IF now() > v_deadline THEN
    RAISE EXCEPTION 'deadline_passed';
  END IF;

  UPDATE public.instant_test_attempts
  SET submitted_at = now()
  WHERE id = p_attempt_id;

  RETURN v_attempt.total_score;
END;
$$;

REVOKE ALL ON FUNCTION public.student_get_instant_attempt(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_get_instant_attempt(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.student_save_instant_draft(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_save_instant_draft(uuid, text, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.student_submit_instant_pretest(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_submit_instant_pretest(uuid, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.student_submit_instant_test(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_submit_instant_test(uuid) TO authenticated;
