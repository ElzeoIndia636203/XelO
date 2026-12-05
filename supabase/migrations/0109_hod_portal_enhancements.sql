-- =============================================================
-- 0109 HOD Portal Enhancements
--   1. hod_endsem_preview(p_assessment_id)
--   2. hod_live_exams(p_course_ids)
--   3. hod_course_endsem_statuses(p_course_ids)
--   4. hod_department_question_bank(p_department_id, ...)
-- =============================================================

CREATE OR REPLACE FUNCTION hod_endsem_preview(p_assessment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_a public.assessments%ROWTYPE;
  v_co public.courses%ROWTYPE;
  v_batch_name text := '';
  v_fac_name text := '';
  v_fac_email text := '';
  v_outcomes jsonb := '[]'::jsonb;
  v_questions jsonb := '[]'::jsonb;
  v_total_gen integer := 0;
  v_selected_cnt integer := 0;
  v_dup_cnt integer := 0;
  v_invalid_cnt integer := 0;
  v_co_counts jsonb := '{}'::jsonb;
  v_diff_counts jsonb := '{}'::jsonb;
BEGIN
  IF NOT (
    public.has_role('hod')
    OR public.has_role('dean')
    OR public.has_role('coe')
    OR public.has_role('vc')
    OR public.has_role('super_admin')
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_a FROM public.assessments WHERE id = p_assessment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = v_a.course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.can_oversee_course(v_a.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT name INTO v_batch_name FROM public.batches WHERE id = v_a.batch_id;
  SELECT full_name, email INTO v_fac_name, v_fac_email FROM public.profiles WHERE id = v_co.faculty_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', o.id,
        'code', o.code,
        'statement', o.statement,
        'btl', o.btl
      ) ORDER BY o.code
    ),
    '[]'::jsonb
  )
  INTO v_outcomes
  FROM public.course_outcomes o
  WHERE o.course_id = v_co.id;

  SELECT count(*)::integer INTO v_total_gen
  FROM public.assessment_questions aq
  WHERE aq.assessment_id = p_assessment_id;

  WITH selected_qs AS (
    SELECT
      q.id,
      q.title,
      q.statement,
      q.co_code,
      q.difficulty::text AS difficulty,
      coalesce(q.valid, false) AS valid,
      (SELECT count(*)::integer FROM public.test_cases tc WHERE tc.question_id = q.id AND NOT tc.hidden) AS visible_tests,
      (SELECT count(*)::integer FROM public.test_cases tc WHERE tc.question_id = q.id AND tc.hidden) AS hidden_tests,
      EXISTS (
        SELECT 1
        FROM public.dept_question_titles dqt
        WHERE dqt.institution_id = v_co.institution_id
          AND dqt.department_id = v_co.department_id
          AND dqt.normalized_title = lower(trim(q.title))
          AND dqt.question_id <> q.id
      ) AS duplicate_in_bank
    FROM public.assessment_questions aq
    JOIN public.questions q ON q.id = aq.question_id
    WHERE aq.assessment_id = p_assessment_id
      AND aq.approved = true
    ORDER BY q.co_code, q.difficulty, q.created_at
  )
  SELECT
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', sq.id,
          'title', sq.title,
          'statement', sq.statement,
          'co_code', sq.co_code,
          'difficulty', sq.difficulty,
          'valid', sq.valid,
          'visible_tests', sq.visible_tests,
          'hidden_tests', sq.hidden_tests,
          'duplicate_in_bank', sq.duplicate_in_bank
        )
      ),
      '[]'::jsonb
    ),
    count(*)::integer,
    count(*) FILTER (WHERE sq.duplicate_in_bank)::integer,
    count(*) FILTER (WHERE NOT sq.valid)::integer
  INTO v_questions, v_selected_cnt, v_dup_cnt, v_invalid_cnt
  FROM selected_qs sq;

  SELECT COALESCE(jsonb_object_agg(co_code, cnt), '{}'::jsonb)
  INTO v_co_counts
  FROM (
    SELECT q.co_code, count(*)::integer AS cnt
    FROM public.assessment_questions aq
    JOIN public.questions q ON q.id = aq.question_id
    WHERE aq.assessment_id = p_assessment_id AND aq.approved = true
    GROUP BY q.co_code
  ) t;

  SELECT COALESCE(jsonb_object_agg(difficulty, cnt), '{}'::jsonb)
  INTO v_diff_counts
  FROM (
    SELECT q.difficulty::text AS difficulty, count(*)::integer AS cnt
    FROM public.assessment_questions aq
    JOIN public.questions q ON q.id = aq.question_id
    WHERE aq.assessment_id = p_assessment_id AND aq.approved = true
    GROUP BY q.difficulty
  ) t;

  RETURN jsonb_build_object(
    'assessment', jsonb_build_object(
      'id', v_a.id,
      'course_id', v_co.id,
      'course_code', v_co.code,
      'course_title', v_co.title,
      'batch_id', v_a.batch_id,
      'batch_name', coalesce(v_batch_name, ''),
      'faculty_name', coalesce(v_fac_name, ''),
      'faculty_email', coalesce(v_fac_email, ''),
      'stage', v_a.stage,
      'hod_status', v_a.hod_status,
      'hod_remark', v_a.hod_remark,
      'rules', v_a.rules,
      'scheduled_at', v_a.scheduled_at,
      'room', v_a.room
    ),
    'outcomes', v_outcomes,
    'questions', v_questions,
    'checks', jsonb_build_object(
      'selected_count', v_selected_cnt,
      'total_generated', v_total_gen,
      'duplicate_count', v_dup_cnt,
      'invalid_count', v_invalid_cnt,
      'co_counts', v_co_counts,
      'difficulty_counts', v_diff_counts
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION hod_live_exams(p_course_ids uuid[])
RETURNS TABLE (
  assessment_id uuid,
  course_id uuid,
  course_code text,
  course_title text,
  batch_name text,
  room text,
  stage text,
  scheduled_at timestamptz,
  activated_at timestamptz,
  enrolled integer,
  started integer,
  submitted integer,
  absent integer,
  flagged integer,
  unreviewed_events integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF my_role() NOT IN ('hod', 'dean', 'coe', 'vc', 'faculty', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    a.id AS assessment_id,
    c.id AS course_id,
    c.code AS course_code,
    c.title AS course_title,
    coalesce(b.name, '') AS batch_name,
    a.room,
    a.stage::text AS stage,
    a.scheduled_at,
    a.activated_at,
    (SELECT count(*)::integer FROM public.enrollments e WHERE e.course_id = c.id AND (e.batch_id IS NULL OR e.batch_id = a.batch_id)) AS enrolled,
    (SELECT count(*)::integer FROM public.exam_papers ep WHERE ep.assessment_id = a.id) AS started,
    (SELECT count(*)::integer FROM public.exam_papers ep WHERE ep.assessment_id = a.id AND ep.submitted_at IS NOT NULL) AS submitted,
    GREATEST(
      0,
      (SELECT count(*)::integer FROM public.enrollments e WHERE e.course_id = c.id AND (e.batch_id IS NULL OR e.batch_id = a.batch_id))
      - (SELECT count(*)::integer FROM public.exam_papers ep WHERE ep.assessment_id = a.id)
    ) AS absent,
    (SELECT count(*)::integer FROM public.exam_papers ep WHERE ep.assessment_id = a.id AND ep.flagged = true) AS flagged,
    (
      SELECT count(*)::integer
      FROM public.proctor_events pe
      JOIN public.exam_papers ep ON ep.id = pe.paper_id
      WHERE ep.assessment_id = a.id AND pe.reviewed_at IS NULL
    ) AS unreviewed_events
  FROM public.assessments a
  JOIN public.courses c ON c.id = a.course_id
  LEFT JOIN public.batches b ON b.id = a.batch_id
  WHERE a.course_id = ANY(p_course_ids)
    AND public.can_oversee_course(a.course_id)
    AND a.ended_at IS NULL
    AND (
      a.stage = 'live'
      OR (a.stage = 'scheduled' AND a.scheduled_at IS NOT NULL AND a.scheduled_at::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)
    )
  ORDER BY coalesce(a.activated_at, a.scheduled_at) ASC NULLS LAST;
END;
$$;

CREATE OR REPLACE FUNCTION hod_course_endsem_statuses(p_course_ids uuid[])
RETURNS TABLE (
  course_id uuid,
  assessment_count integer,
  latest_stage text,
  hod_status text,
  live_exam_now boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF my_role() NOT IN ('hod', 'dean', 'coe', 'vc', 'faculty', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    c.id AS course_id,
    count(a.id)::integer AS assessment_count,
    (
      SELECT a2.stage::text
      FROM public.assessments a2
      WHERE a2.course_id = c.id
      ORDER BY a2.created_at DESC
      LIMIT 1
    ) AS latest_stage,
    (
      SELECT a2.hod_status::text
      FROM public.assessments a2
      WHERE a2.course_id = c.id
      ORDER BY a2.created_at DESC
      LIMIT 1
    ) AS hod_status,
    bool_or(a.stage = 'live' AND a.ended_at IS NULL) AS live_exam_now
  FROM public.courses c
  LEFT JOIN public.assessments a ON a.course_id = c.id
  WHERE c.id = ANY(p_course_ids)
    AND public.can_oversee_course(c.id)
  GROUP BY c.id;
END;
$$;

CREATE OR REPLACE FUNCTION hod_department_question_bank(
  p_department_id uuid DEFAULT NULL,
  p_course_id uuid DEFAULT NULL,
  p_difficulty text DEFAULT NULL,
  p_search text DEFAULT NULL
)
RETURNS TABLE (
  question_id uuid,
  course_id uuid,
  course_code text,
  course_title text,
  batch_name text,
  co_code text,
  difficulty text,
  title text,
  approved boolean,
  valid boolean,
  usage_count integer,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst uuid := public.my_institution();
  v_dept uuid := coalesce(p_department_id, public.my_hod_department());
  v_search text := nullif(lower(trim(coalesce(p_search, ''))), '');
BEGIN
  IF NOT (
    public.has_role('hod')
    OR public.has_role('dean')
    OR public.has_role('coe')
    OR public.has_role('vc')
    OR public.has_role('super_admin')
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF NOT public.has_role('super_admin') AND NOT public.has_role('coe') AND NOT public.has_role('vc') AND NOT public.has_role('dean') THEN
    IF v_dept IS NULL OR v_dept <> public.my_hod_department() THEN
      RAISE EXCEPTION 'forbidden';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    q.id AS question_id,
    c.id AS course_id,
    c.code AS course_code,
    c.title AS course_title,
    coalesce(b.name, '') AS batch_name,
    q.co_code,
    q.difficulty::text AS difficulty,
    q.title,
    coalesce(aq.approved, false) AS approved,
    coalesce(q.valid, false) AS valid,
    (
      SELECT count(*)::integer
      FROM public.exam_papers ep
      WHERE q.id = ANY(ep.q_ids)
    ) AS usage_count,
    q.created_at
  FROM public.questions q
  JOIN public.courses c ON c.id = q.course_id
  LEFT JOIN public.assessments a ON a.id = q.assessment_id
  LEFT JOIN public.batches b ON b.id = a.batch_id
  LEFT JOIN public.assessment_questions aq ON aq.assessment_id = q.assessment_id AND aq.question_id = q.id
  WHERE q.kind = 'endsem'
    AND c.institution_id = v_inst
    AND (v_dept IS NULL OR c.department_id = v_dept)
    AND (p_course_id IS NULL OR c.id = p_course_id)
    AND (p_difficulty IS NULL OR p_difficulty = '' OR q.difficulty::text = p_difficulty)
    AND (
      v_search IS NULL
      OR lower(q.title) LIKE '%' || v_search || '%'
      OR lower(q.co_code) LIKE '%' || v_search || '%'
      OR lower(c.code) LIKE '%' || v_search || '%'
    )
  ORDER BY q.created_at DESC
  LIMIT 300;
END;
$$;

GRANT EXECUTE ON FUNCTION hod_endsem_preview(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION hod_live_exams(uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION hod_course_endsem_statuses(uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION hod_department_question_bank(uuid, uuid, text, text) TO authenticated;
