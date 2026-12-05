-- =============================================================
-- 0110 HOD Student Performance (yearwise & coursewise)
-- =============================================================

CREATE OR REPLACE FUNCTION hod_student_performance(
  p_department_id uuid DEFAULT NULL,
  p_academic_year text DEFAULT NULL,
  p_course_id uuid DEFAULT NULL,
  p_semester text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst uuid := public.my_institution();
  v_dept uuid := coalesce(p_department_id, public.my_hod_department());
  v_min_att integer := 75;
  v_years jsonb := '[]'::jsonb;
  v_semesters jsonb := '[]'::jsonb;
  v_course_summaries jsonb := '[]'::jsonb;
  v_student_rows jsonb := '[]'::jsonb;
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

  SELECT coalesce(min_attendance_pct, 75) INTO v_min_att FROM public.institutions WHERE id = v_inst;

  PERFORM public.audit(
    'bulk_read_hod_student_performance',
    'course',
    p_course_id::text,
    jsonb_build_object('department_id', v_dept, 'academic_year', p_academic_year, 'semester', p_semester),
    v_inst
  );

  SELECT COALESCE(jsonb_agg(ay ORDER BY ay DESC), '[]'::jsonb)
  INTO v_years
  FROM (
    SELECT DISTINCT c.academic_year AS ay
    FROM public.courses c
    WHERE c.institution_id = v_inst
      AND (v_dept IS NULL OR c.department_id = v_dept)
  ) t;

  SELECT COALESCE(jsonb_agg(sem ORDER BY sem ASC), '[]'::jsonb)
  INTO v_semesters
  FROM (
    SELECT DISTINCT c.semester AS sem
    FROM public.courses c
    WHERE c.institution_id = v_inst
      AND (v_dept IS NULL OR c.department_id = v_dept)
  ) t;

  WITH scoped_courses AS (
    SELECT c.id, c.code, c.title, c.academic_year, c.semester, c.faculty_id
    FROM public.courses c
    WHERE c.institution_id = v_inst
      AND (v_dept IS NULL OR c.department_id = v_dept)
      AND (p_academic_year IS NULL OR p_academic_year = '' OR c.academic_year = p_academic_year)
      AND (p_semester IS NULL OR p_semester = '' OR c.semester = p_semester)
      AND (p_course_id IS NULL OR c.id = p_course_id)
  ),
  sess_counts AS (
    SELECT s.course_id,
           count(*) FILTER (WHERE s.status = 'conducted')::integer AS conducted
    FROM public.sessions s
    JOIN scoped_courses sc ON sc.id = s.course_id
    GROUP BY s.course_id
  ),
  enr_counts AS (
    SELECT e.course_id, count(*)::integer AS enrolled
    FROM public.enrollments e
    JOIN scoped_courses sc ON sc.id = e.course_id
    GROUP BY e.course_id
  ),
  att_stats AS (
    SELECT s.course_id,
           count(*) FILTER (WHERE a.state IN ('present', 'late'))::numeric AS present_cnt,
           count(*)::numeric AS total_cnt
    FROM public.attendance a
    JOIN public.session_runs sr ON sr.id = a.session_run_id
    JOIN public.sessions s ON s.id = sr.session_id
    JOIN scoped_courses sc ON sc.id = s.course_id
    WHERE s.status = 'conducted'
    GROUP BY s.course_id
  ),
  passed_sess AS (
    SELECT sub.course_id, sub.student_id, sub.session_id
    FROM public.submissions sub
    JOIN public.sessions s ON s.id = sub.session_id
    JOIN scoped_courses sc ON sc.id = sub.course_id
    WHERE s.status = 'conducted'
      AND sub.context = 'lab'
      AND sub.mode = 'submit'
      AND sub.hidden_total > 0
      AND sub.hidden_passed = sub.hidden_total
    GROUP BY sub.course_id, sub.student_id, sub.session_id
    HAVING count(DISTINCT sub.question_id) >= 2
  ),
  comp_stats AS (
    SELECT ps.course_id, count(*)::numeric AS passed_pairs
    FROM passed_sess ps
    GROUP BY ps.course_id
  ),
  viva_stats AS (
    SELECT s.course_id, round(avg(v.marks), 1) AS avg_viva
    FROM public.viva v
    JOIN public.sessions s ON s.id = v.session_id
    JOIN scoped_courses sc ON sc.id = s.course_id
    GROUP BY s.course_id
  ),
  student_course_scores AS (
    SELECT
      e.course_id,
      e.student_id,
      coalesce(round(100.0 * count(*) FILTER (WHERE a.state IN ('present', 'late')) / nullif(count(a.id), 0), 1), 0) AS att_pct,
      coalesce((SELECT count(*)::integer FROM passed_sess ps WHERE ps.course_id = e.course_id AND ps.student_id = e.student_id), 0) AS passed_cnt,
      coalesce((SELECT avg(v.marks) FROM public.viva v JOIN public.sessions s2 ON s2.id = v.session_id WHERE s2.course_id = e.course_id AND v.student_id = e.student_id), 0) AS viva_avg
    FROM public.enrollments e
    JOIN scoped_courses sc ON sc.id = e.course_id
    LEFT JOIN public.session_runs sr ON sr.batch_id = e.batch_id
    LEFT JOIN public.sessions s ON s.id = sr.session_id AND s.course_id = e.course_id AND s.status = 'conducted'
    LEFT JOIN public.attendance a ON a.session_run_id = sr.id AND a.student_id = e.student_id
    GROUP BY e.course_id, e.student_id
  ),
  course_agg AS (
    SELECT
      scs.course_id,
      count(*) FILTER (WHERE scs.att_pct < v_min_att)::integer AS below_att_cnt
    FROM student_course_scores scs
    GROUP BY scs.course_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'course_id', sc.id,
        'academic_year', sc.academic_year,
        'semester', sc.semester,
        'course_code', sc.code,
        'course_title', sc.title,
        'faculty_name', coalesce(p.full_name, ''),
        'enrolled', coalesce(ec.enrolled, 0),
        'sessions_conducted', coalesce(snc.conducted, 0),
        'attendance_pct', coalesce(round(100.0 * ast.present_cnt / nullif(ast.total_cnt, 0), 1), 0),
        'completion_pct', coalesce(round(100.0 * cs.passed_pairs / nullif(coalesce(ec.enrolled, 0) * coalesce(snc.conducted, 0), 0), 1), 0),
        'avg_viva', coalesce(vs.avg_viva, 0),
        'below_att_count', coalesce(ca.below_att_cnt, 0)
      )
      ORDER BY sc.academic_year DESC, sc.semester ASC, sc.code ASC
    ),
    '[]'::jsonb
  )
  INTO v_course_summaries
  FROM scoped_courses sc
  LEFT JOIN public.profiles p ON p.id = sc.faculty_id
  LEFT JOIN enr_counts ec ON ec.course_id = sc.id
  LEFT JOIN sess_counts snc ON snc.course_id = sc.id
  LEFT JOIN att_stats ast ON ast.course_id = sc.id
  LEFT JOIN comp_stats cs ON cs.course_id = sc.id
  LEFT JOIN viva_stats vs ON vs.course_id = sc.id
  LEFT JOIN course_agg ca ON ca.course_id = sc.id;

  IF p_course_id IS NOT NULL AND public.can_oversee_course(p_course_id) THEN
    WITH conducted_s AS (
      SELECT s.id
      FROM public.sessions s
      WHERE s.course_id = p_course_id AND s.status = 'conducted'
    ),
    passed_s AS (
      SELECT sub.student_id, sub.session_id
      FROM public.submissions sub
      JOIN conducted_s cs ON cs.id = sub.session_id
      WHERE sub.course_id = p_course_id
        AND sub.context = 'lab'
        AND sub.mode = 'submit'
        AND sub.hidden_total > 0
        AND sub.hidden_passed = sub.hidden_total
      GROUP BY sub.student_id, sub.session_id
      HAVING count(DISTINCT sub.question_id) >= 2
    )
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'student_id', p.id,
          'roll_no', coalesce(p.roll_no, ''),
          'full_name', coalesce(p.full_name, ''),
          'batch_name', coalesce(b.name, ''),
          'attendance_pct', coalesce((
            SELECT round(100.0 * count(*) FILTER (WHERE a.state IN ('present', 'late')) / nullif(count(*), 0), 1)
            FROM public.attendance a
            JOIN public.session_runs sr ON sr.id = a.session_run_id
            JOIN conducted_s cs ON cs.id = sr.session_id
            WHERE a.student_id = e.student_id
          ), 0),
          'sessions_passed', (SELECT count(*)::integer FROM passed_s ps WHERE ps.student_id = e.student_id),
          'sessions_conducted', (SELECT count(*)::integer FROM conducted_s),
          'pre_avg', coalesce((
            SELECT round(avg(ta.score), 1)
            FROM public.test_attempts ta
            JOIN conducted_s cs ON cs.id = ta.session_id
            WHERE ta.student_id = e.student_id AND ta.bank = 'pre' AND ta.score IS NOT NULL
          ), 0),
          'post_avg', coalesce((
            SELECT round(avg(ta.score), 1)
            FROM public.test_attempts ta
            JOIN conducted_s cs ON cs.id = ta.session_id
            WHERE ta.student_id = e.student_id AND ta.bank = 'post' AND ta.score IS NOT NULL
          ), 0),
          'viva_avg', coalesce((
            SELECT round(avg(v.marks), 1)
            FROM public.viva v
            JOIN conducted_s cs ON cs.id = v.session_id
            WHERE v.student_id = e.student_id
          ), 0)
        )
        ORDER BY p.roll_no NULLS LAST, p.full_name
      ),
      '[]'::jsonb
    )
    INTO v_student_rows
    FROM public.enrollments e
    JOIN public.profiles p ON p.id = e.student_id
    LEFT JOIN public.batches b ON b.id = e.batch_id
    WHERE e.course_id = p_course_id;
  END IF;

  RETURN jsonb_build_object(
    'years', v_years,
    'semesters', v_semesters,
    'course_summaries', v_course_summaries,
    'student_rows', v_student_rows
  );
END;
$$;

GRANT EXECUTE ON FUNCTION hod_student_performance(uuid, text, uuid, text) TO authenticated;
