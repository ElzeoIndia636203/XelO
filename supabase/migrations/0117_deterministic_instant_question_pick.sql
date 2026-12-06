-- =============================================================
-- 0117 Deterministic per-student question assignment + faculty preview
-- =============================================================

CREATE OR REPLACE FUNCTION public.pick_instant_question_ids_for_student(
  p_questions jsonb,
  p_question_count integer,
  p_test_id uuid,
  p_student_id uuid
)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_has_slots boolean;
  v_slot integer;
  v_qid text;
  v_picked text[] := '{}'::text[];
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(p_questions, '[]'::jsonb)) AS elem
    WHERE elem ? 'slot'
  ) INTO v_has_slots;

  IF v_has_slots THEN
    FOR v_slot IN 1..greatest(1, COALESCE(p_question_count, 1)) LOOP
      SELECT elem->>'id' INTO v_qid
      FROM jsonb_array_elements(COALESCE(p_questions, '[]'::jsonb)) AS elem
      WHERE (elem->>'slot')::integer = v_slot
      ORDER BY md5(p_test_id::text || ':' || p_student_id::text || ':' || coalesce(elem->>'id', ''))
      LIMIT 1;
      IF v_qid IS NOT NULL THEN
        v_picked := array_append(v_picked, v_qid);
      END IF;
    END LOOP;
    SELECT ARRAY(
      SELECT qid
      FROM unnest(v_picked) AS qid
      ORDER BY md5(p_test_id::text || ':' || p_student_id::text || ':order:' || qid)
    ) INTO v_picked;
  ELSE
    SELECT ARRAY(
      SELECT elem->>'id'
      FROM jsonb_array_elements(COALESCE(p_questions, '[]'::jsonb)) AS elem
      ORDER BY md5(p_test_id::text || ':' || p_student_id::text || ':' || coalesce(elem->>'id', ''))
      LIMIT greatest(1, COALESCE(p_question_count, 1))
    ) INTO v_picked;
  END IF;

  RETURN COALESCE(v_picked, '{}'::text[]);
END;
$$;

-- Update student_start_course_instant_test to use deterministic per-student assignment
CREATE OR REPLACE FUNCTION public.student_start_course_instant_test(p_test_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.profiles%ROWTYPE;
  v_t public.instant_tests%ROWTYPE;
  v_pt public.instant_test_participants%ROWTYPE;
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_prn text;
  v_name text;
  v_picked text[];
BEGIN
  SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid() AND active = true;
  IF NOT FOUND OR v_me.role <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_t FROM public.instant_tests WHERE id = p_test_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_t.status <> 'active' OR v_t.active <> true THEN
    RAISE EXCEPTION 'test_not_active';
  END IF;

  SELECT * INTO v_pt
  FROM public.instant_test_participants
  WHERE test_id = v_t.id AND student_id = v_me.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_pt.approval_status = 'pending' THEN
    RAISE EXCEPTION 'pending_faculty_approval';
  END IF;

  IF v_pt.approval_status = 'rejected' THEN
    RAISE EXCEPTION 'join_request_rejected';
  END IF;

  IF v_pt.attendance_status = 'absent' THEN
    RAISE EXCEPTION 'marked_absent';
  END IF;

  v_prn := coalesce(NULLIF(trim(coalesce(v_pt.requested_prn, '')), ''), NULLIF(trim(coalesce(v_me.roll_no, '')), ''), v_me.email);
  v_name := coalesce(NULLIF(trim(coalesce(v_pt.requested_name, '')), ''), NULLIF(trim(coalesce(v_me.full_name, '')), ''), v_me.email);
  v_picked := public.pick_instant_question_ids_for_student(v_t.questions, v_t.question_count, v_t.id, v_me.id);

  INSERT INTO public.instant_test_attempts (
    test_id, institution_id, student_id, prn, student_name, assigned_question_ids
  ) VALUES (
    v_t.id, v_t.institution_id, v_me.id, v_prn, v_name, v_picked
  )
  ON CONFLICT (test_id, student_id) DO UPDATE
    SET assigned_question_ids = CASE
      WHEN coalesce(array_length(public.instant_test_attempts.assigned_question_ids, 1), 0) > 0
      THEN public.instant_test_attempts.assigned_question_ids
      ELSE EXCLUDED.assigned_question_ids
    END
  RETURNING * INTO v_attempt;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'test_id', v_t.id
  );
END;
$$;

-- Faculty-only preview of which question(s) each participant will receive
CREATE OR REPLACE FUNCTION public.faculty_preview_instant_assignments(p_test_id uuid)
RETURNS TABLE (
  student_id uuid,
  prn text,
  full_name text,
  assigned_question_ids text[],
  assigned_titles text[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t public.instant_tests%ROWTYPE;
BEGIN
  SELECT * INTO v_t FROM public.instant_tests WHERE id = p_test_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT (is_course_faculty(v_t.course_id) OR is_super_admin()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    p.student_id,
    coalesce(nullif(trim(coalesce(pt.requested_prn, '')), ''), p.roll_no, p.email) AS prn,
    coalesce(nullif(trim(coalesce(pt.requested_name, '')), ''), p.full_name, p.email) AS full_name,
    coalesce(
      NULLIF(a.assigned_question_ids, '{}'::text[]),
      public.pick_instant_question_ids_for_student(v_t.questions, v_t.question_count, v_t.id, p.student_id)
    ) AS assigned_question_ids,
    ARRAY(
      SELECT coalesce(q->>'title', qid)
      FROM unnest(
        coalesce(
          NULLIF(a.assigned_question_ids, '{}'::text[]),
          public.pick_instant_question_ids_for_student(v_t.questions, v_t.question_count, v_t.id, p.student_id)
        )
      ) WITH ORDINALITY AS u(qid, ord)
      LEFT JOIN LATERAL (
        SELECT elem AS q
        FROM jsonb_array_elements(v_t.questions) AS elem
        WHERE elem->>'id' = u.qid
        LIMIT 1
      ) j ON true
      ORDER BY u.ord
    ) AS assigned_titles
  FROM public.instant_test_participants pt
  JOIN public.profiles p ON p.id = pt.student_id
  LEFT JOIN public.instant_test_attempts a ON a.test_id = v_t.id AND a.student_id = pt.student_id
  WHERE pt.test_id = p_test_id
  ORDER BY prn;
END;
$$;

GRANT EXECUTE ON FUNCTION public.pick_instant_question_ids_for_student(jsonb, integer, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.faculty_preview_instant_assignments(uuid) TO authenticated;
