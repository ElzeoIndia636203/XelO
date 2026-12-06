-- =============================================================
-- 0116 Notify participating students when a scheduled instant test is edited
-- =============================================================

CREATE OR REPLACE FUNCTION public.faculty_update_scheduled_instant_test(
  p_test_id uuid,
  p_topic text,
  p_scheduled_at timestamptz DEFAULT NULL,
  p_total_duration_minutes integer DEFAULT 60,
  p_is_scheduled_exam boolean DEFAULT false,
  p_scheduled_exam_key text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t public.instant_tests%ROWTYPE;
  v_co public.courses%ROWTYPE;
  v_sid uuid;
  v_when_label text;
BEGIN
  SELECT * INTO v_t FROM public.instant_tests WHERE id = p_test_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = v_t.course_id;

  IF NOT (is_course_faculty(v_t.course_id) OR is_super_admin()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_t.status <> 'scheduled' THEN
    RAISE EXCEPTION 'test_not_scheduled';
  END IF;

  IF trim(coalesce(p_topic, '')) = '' OR coalesce(p_total_duration_minutes, 0) < 1 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  UPDATE public.instant_tests
  SET topic = trim(p_topic),
      scheduled_at = p_scheduled_at,
      total_duration_minutes = greatest(1, p_total_duration_minutes),
      is_scheduled_exam = coalesce(p_is_scheduled_exam, false),
      scheduled_exam_key = CASE
        WHEN coalesce(p_is_scheduled_exam, false) THEN nullif(trim(coalesce(p_scheduled_exam_key, '')), '')
        ELSE NULL
      END
  WHERE id = p_test_id;

  v_when_label := CASE
    WHEN p_scheduled_at IS NOT NULL THEN
      'Updated schedule: ' || to_char(p_scheduled_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI') || ' IST'
    ELSE 'Updated schedule'
  END;

  FOR v_sid IN
    SELECT p.student_id
    FROM public.instant_test_participants p
    WHERE p.test_id = p_test_id
  LOOP
    PERFORM public.notify(
      v_sid,
      'instant_test',
      coalesce(v_co.code, 'Course') || ' coding test updated: ' || trim(p_topic),
      v_when_label || ' · Code ' || v_t.test_code || ' · ' || greatest(1, p_total_duration_minutes) || ' min.',
      '/app/student/instant',
      v_t.institution_id
    );
  END LOOP;

  PERFORM public.audit(
    'faculty_update_scheduled_instant_test',
    'instant_test',
    p_test_id::text,
    jsonb_build_object(
      'topic', trim(p_topic),
      'scheduled_at', p_scheduled_at,
      'total_duration_minutes', p_total_duration_minutes,
      'is_scheduled_exam', coalesce(p_is_scheduled_exam, false),
      'scheduled_exam_key', p_scheduled_exam_key
    ),
    v_t.institution_id
  );
END;
$$;
