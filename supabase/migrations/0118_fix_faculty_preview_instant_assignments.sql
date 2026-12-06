-- =============================================================
-- 0118 Fix pt.student_id and ORDER BY ambiguity in faculty_preview_instant_assignments
-- =============================================================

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
    pt.student_id,
    coalesce(nullif(trim(coalesce(pt.requested_prn, '')), ''), p.roll_no, p.email) AS prn,
    coalesce(nullif(trim(coalesce(pt.requested_name, '')), ''), p.full_name, p.email) AS full_name,
    coalesce(
      NULLIF(a.assigned_question_ids, '{}'::text[]),
      public.pick_instant_question_ids_for_student(v_t.questions, v_t.question_count, v_t.id, pt.student_id)
    ) AS assigned_question_ids,
    ARRAY(
      SELECT coalesce(q->>'title', qid)
      FROM unnest(
        coalesce(
          NULLIF(a.assigned_question_ids, '{}'::text[]),
          public.pick_instant_question_ids_for_student(v_t.questions, v_t.question_count, v_t.id, pt.student_id)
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
  ORDER BY 2;
END;
$$;
