-- Fix faculty_allow_continue_instant_attempt (0114) so that unlocking a
-- submitted or flag-locked attempt also restores paused/expired deadlines and
-- unlocks the current question; otherwise advance_expired_instant_questions()
-- immediately re-submits the attempt when the student reloads.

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
     AND v_att.submitted_at IS NULL THEN
    RAISE EXCEPTION 'not_locked';
  END IF;

  v_next_count := coalesce(v_att.reset_count, 0) + 1;

  -- Preserve remaining time by crediting the paused duration while submitted/locked,
  -- and ensure at least 5 minutes (or full test duration) if the original deadline already passed.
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

  -- Unlock and allow student to continue from existing progress (keep warning_count & answers intact)
  UPDATE public.instant_test_attempts
  SET reset_count = v_next_count,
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
