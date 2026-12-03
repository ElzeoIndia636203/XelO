-- Phase 2: Single-RPC student home summary (reduces 13+ select('*') queries to 1 RPC,
-- never returning submission source code or test result JSON).

CREATE OR REPLACE FUNCTION public.student_home_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role user_role;
  v_active boolean;
  v_course_ids uuid[];
  v_batch_ids uuid[];
  v_session_ids uuid[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT role, active INTO v_role, v_active
  FROM public.profiles
  WHERE id = v_uid;

  IF v_role IS DISTINCT FROM 'student' OR v_active IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT
    coalesce(array_agg(DISTINCT e.course_id), '{}'::uuid[]),
    coalesce(array_agg(DISTINCT e.batch_id), '{}'::uuid[])
  INTO v_course_ids, v_batch_ids
  FROM public.enrollments e
  WHERE e.student_id = v_uid;

  IF cardinality(v_course_ids) > 0 THEN
    SELECT coalesce(array_agg(s.id), '{}'::uuid[])
    INTO v_session_ids
    FROM public.sessions s
    WHERE s.course_id = ANY(v_course_ids);
  ELSE
    v_session_ids := '{}'::uuid[];
  END IF;

  RETURN jsonb_build_object(
    'enrollments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', e.id,
        'course_id', e.course_id,
        'batch_id', e.batch_id
      ))
      FROM public.enrollments e
      WHERE e.student_id = v_uid
    ), '[]'::jsonb),
    'courses', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id,
        'code', c.code,
        'title', c.title,
        'rubric', c.rubric,
        'semester', c.semester,
        'section', c.section,
        'academic_year', c.academic_year,
        'final_status', c.final_status
      ))
      FROM public.courses c
      WHERE c.id = ANY(v_course_ids)
    ), '[]'::jsonb),
    'batches', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', b.id,
        'course_id', b.course_id,
        'name', b.name,
        'slot', b.slot,
        'room', b.room
      ))
      FROM public.batches b
      WHERE b.id = ANY(v_batch_ids)
    ), '[]'::jsonb),
    'sessions', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', s.id,
        'course_id', s.course_id,
        'n', s.n,
        'topic', s.topic,
        'status', s.status,
        'scheduled_date', s.scheduled_date
      ) ORDER BY s.n)
      FROM public.sessions s
      WHERE s.course_id = ANY(v_course_ids)
    ), '[]'::jsonb),
    'submissions', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'question_id', sub.question_id,
        'mode', sub.mode,
        'visible_passed', sub.visible_passed,
        'visible_total', sub.visible_total,
        'hidden_passed', sub.hidden_passed,
        'hidden_total', sub.hidden_total
      ))
      FROM public.submissions sub
      WHERE sub.student_id = v_uid
        AND sub.course_id = ANY(v_course_ids)
    ), '[]'::jsonb),
    'attempts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'session_id', ta.session_id,
        'bank', ta.bank,
        'score', ta.score,
        'submitted_at', ta.submitted_at
      ))
      FROM public.test_attempts ta
      WHERE ta.student_id = v_uid
        AND ta.session_id = ANY(v_session_ids)
    ), '[]'::jsonb),
    'attendance', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'session_run_id', a.session_run_id,
        'state', a.state
      ))
      FROM public.attendance a
      WHERE a.student_id = v_uid
        AND a.session_run_id IS NOT NULL
    ), '[]'::jsonb),
    'vivas', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'session_id', v.session_id,
        'marks', v.marks
      ))
      FROM public.viva v
      WHERE v.student_id = v_uid
        AND v.session_id = ANY(v_session_ids)
    ), '[]'::jsonb),
    'classTasks', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', ci.id,
        'course_id', ci.course_id,
        'title', ci.title,
        'due_at', ci.due_at,
        'kind', ci.kind
      ) ORDER BY ci.due_at)
      FROM public.class_items ci
      WHERE ci.course_id = ANY(v_course_ids)
        AND ci.due_at IS NOT NULL
    ), '[]'::jsonb),
    'sessionQuestions', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'session_id', sq.session_id,
        'question_id', sq.question_id
      ))
      FROM public.session_questions sq
      WHERE sq.session_id = ANY(v_session_ids)
    ), '[]'::jsonb),
    'sessionRuns', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', sr.id,
        'session_id', sr.session_id,
        'batch_id', sr.batch_id,
        'attendance_done', sr.attendance_done
      ))
      FROM public.session_runs sr
      WHERE sr.session_id = ANY(v_session_ids)
        AND sr.batch_id = ANY(v_batch_ids)
    ), '[]'::jsonb),
    'instantTests', coalesce(public.student_list_instant_tests(), '[]'::jsonb),
    'classJoinRequests', coalesce(public.student_list_class_join_requests(), '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.student_home_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_home_summary() TO authenticated;
