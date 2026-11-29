-- Reopening/reactivating a completed or closed instant test creates a brand new
-- instant_tests row with a new test_code, fresh participants (defaulting to
-- 'absent'), and fresh reports, leaving the original test untouched.

ALTER TABLE public.instant_tests
  ADD COLUMN IF NOT EXISTS reopened_from_test_id uuid REFERENCES public.instant_tests(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION faculty_reopen_instant_test_as_new(
  p_source_test_id uuid,
  p_scope_type text DEFAULT 'batch',
  p_target_batch_ids uuid[] DEFAULT '{}',
  p_target_student_ids uuid[] DEFAULT '{}',
  p_scheduled_at timestamptz DEFAULT NULL,
  p_activate_now boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_src public.instant_tests%ROWTYPE;
  v_code text;
  v_new_id uuid;
  v_status text;
  v_batch_ids uuid[];
  v_sid uuid;
  v_when_label text;
BEGIN
  SELECT * INTO v_src FROM public.instant_tests WHERE id = p_source_test_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT is_course_faculty(v_src.course_id) AND NOT has_role('super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF p_scope_type NOT IN ('class', 'batch', 'students') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF NOT p_activate_now AND p_scheduled_at IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  v_batch_ids := CASE
    WHEN coalesce(array_length(p_target_batch_ids, 1), 0) > 0 THEN p_target_batch_ids
    ELSE coalesce(v_src.target_batch_ids, '{}')
  END;

  IF p_scope_type = 'batch' AND coalesce(array_length(v_batch_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF p_scope_type = 'students' AND coalesce(array_length(p_target_student_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  v_code   := public.generate_instant_test_code();
  v_status := CASE WHEN p_activate_now THEN 'active' ELSE 'scheduled' END;

  INSERT INTO public.instant_tests (
    institution_id, course_id, created_by, test_code, topic, total_marks,
    question_count, difficulty, co_id, co_code, visible_count, hidden_count,
    visible_marks, hidden_marks, allowed_langs, questions, active,
    scope_type, target_batch_ids, target_student_ids, status,
    scheduled_at, activated_at, conducted_at,
    pretest_count, pretest_difficulty, pretest_marks, pretest_questions, viva_marks,
    posttest_count, posttest_difficulty, posttest_marks, mark_matrix_approved,
    same_duration_per_q, total_duration_minutes, question_durations,
    proctor_level, reopened_from_test_id
  ) VALUES (
    v_src.institution_id, v_src.course_id, auth.uid(), v_code, v_src.topic, v_src.total_marks,
    v_src.question_count, v_src.difficulty, v_src.co_id, v_src.co_code, v_src.visible_count, v_src.hidden_count,
    v_src.visible_marks, v_src.hidden_marks, v_src.allowed_langs, v_src.questions, p_activate_now,
    p_scope_type,
    CASE WHEN p_scope_type = 'batch' THEN v_batch_ids ELSE '{}' END,
    CASE WHEN p_scope_type = 'students' THEN coalesce(p_target_student_ids, '{}') ELSE '{}' END,
    v_status,
    p_scheduled_at,
    CASE WHEN p_activate_now THEN now() ELSE NULL END,
    CASE WHEN p_activate_now THEN now() ELSE NULL END,
    v_src.pretest_count, v_src.pretest_difficulty, v_src.pretest_marks, v_src.pretest_questions, v_src.viva_marks,
    v_src.posttest_count, v_src.posttest_difficulty, v_src.posttest_marks, v_src.mark_matrix_approved,
    v_src.same_duration_per_q, v_src.total_duration_minutes, v_src.question_durations,
    v_src.proctor_level, v_src.id
  )
  RETURNING id INTO v_new_id;

  -- All participants start as 'absent'; faculty confirms attendance to unlock.
  IF p_scope_type = 'class' THEN
    INSERT INTO public.instant_test_participants (test_id, institution_id, student_id, batch_id, attendance_status, approval_status)
    SELECT v_new_id, v_src.institution_id, e.student_id, e.batch_id, 'absent', 'approved'
    FROM public.enrollments e
    WHERE e.course_id = v_src.course_id
    ON CONFLICT (test_id, student_id) DO NOTHING;
  ELSIF p_scope_type = 'batch' THEN
    INSERT INTO public.instant_test_participants (test_id, institution_id, student_id, batch_id, attendance_status, approval_status)
    SELECT v_new_id, v_src.institution_id, e.student_id, e.batch_id, 'absent', 'approved'
    FROM public.enrollments e
    WHERE e.course_id = v_src.course_id
      AND e.batch_id = ANY(v_batch_ids)
    ON CONFLICT (test_id, student_id) DO NOTHING;
  ELSE
    INSERT INTO public.instant_test_participants (test_id, institution_id, student_id, batch_id, attendance_status, approval_status)
    SELECT v_new_id, v_src.institution_id, s_id,
      (SELECT e.batch_id FROM public.enrollments e WHERE e.course_id = v_src.course_id AND e.student_id = s_id LIMIT 1),
      'absent', 'approved'
    FROM unnest(p_target_student_ids) AS s_id
    ON CONFLICT (test_id, student_id) DO NOTHING;
  END IF;

  v_when_label := CASE
    WHEN p_activate_now THEN 'Live now'
    WHEN p_scheduled_at IS NOT NULL THEN 'Scheduled for ' || to_char(p_scheduled_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM')
    ELSE 'Scheduled'
  END;

  FOR v_sid IN SELECT student_id FROM public.instant_test_participants WHERE test_id = v_new_id LOOP
    PERFORM public.notify(
      v_sid,
      'Instant coding test: ' || v_src.topic,
      'Code ' || v_code || ' · ' || v_when_label,
      '/student/instant/' || v_new_id::text,
      v_src.institution_id
    );
  END LOOP;

  PERFORM public.audit(
    'reopen_instant_test_as_new',
    'instant_test',
    v_new_id::text,
    jsonb_build_object(
      'source_test_id', v_src.id,
      'test_code', v_code,
      'scope_type', p_scope_type,
      'activate_now', p_activate_now
    ),
    v_src.institution_id
  );

  RETURN jsonb_build_object('id', v_new_id, 'test_code', v_code, 'status', v_status);
END;
$$;

GRANT EXECUTE ON FUNCTION faculty_reopen_instant_test_as_new(uuid, text, uuid[], uuid[], timestamptz, boolean) TO authenticated;
