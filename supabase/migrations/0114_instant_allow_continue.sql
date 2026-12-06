-- =============================================================
-- 0114 Allow to continue (no reset/retest) when flagged twice & locked
-- =============================================================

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

  -- Unlock and allow student to continue from existing progress (keep warning_count & answers intact)
  UPDATE public.instant_test_attempts
  SET reset_count = v_next_count,
      submitted_at = NULL,
      auto_submitted_breach = false,
      active_hold_rule = NULL,
      ended_reason = NULL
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

GRANT EXECUTE ON FUNCTION public.faculty_allow_continue_instant_attempt(uuid, text) TO authenticated;
