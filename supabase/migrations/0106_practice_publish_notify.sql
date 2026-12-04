-- Notify enrolled students when a practice set is published

CREATE OR REPLACE FUNCTION public.notify_practice_set_published(p_set_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ps public.practice_sets%ROWTYPE;
  v_co public.courses%ROWTYPE;
  v_stu RECORD;
  v_q_count int;
BEGIN
  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id;
  IF NOT FOUND OR NOT v_ps.published THEN
    RETURN;
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = v_ps.course_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_q_count := coalesce(jsonb_array_length(coalesce(v_ps.questions, '[]'::jsonb)), 0);

  FOR v_stu IN
    SELECT DISTINCT e.student_id
    FROM public.enrollments e
    JOIN public.profiles p ON p.id = e.student_id
    WHERE e.course_id = v_ps.course_id
      AND p.active = true
  LOOP
    PERFORM public.notify(
      v_stu.student_id,
      'practice_published',
      'New practice set: ' || v_ps.title,
      v_co.code || ' · ' || v_q_count || ' practice question' || CASE WHEN v_q_count = 1 THEN '' ELSE 's' END || ' available.',
      '/student/practice/' || p_set_id::text,
      v_co.institution_id
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_practice_set_published(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.faculty_upsert_practice_set(
  p_course_id uuid,
  p_title text,
  p_topic text DEFAULT '',
  p_co_code text DEFAULT '',
  p_allowed_langs text[] DEFAULT ARRAY['c', 'cpp', 'java', 'python']::text[],
  p_questions jsonb DEFAULT '[]'::jsonb,
  p_published boolean DEFAULT false,
  p_set_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co public.courses%ROWTYPE;
  v_prev_published boolean := false;
  v_id uuid;
BEGIN
  IF NOT public.is_course_faculty(p_course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF trim(coalesce(p_title, '')) = '' OR jsonb_typeof(coalesce(p_questions, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF coalesce(p_published, false) AND NOT public.practice_all_questions_approved(p_questions) THEN
    RAISE EXCEPTION 'approval_required';
  END IF;

  IF p_set_id IS NOT NULL THEN
    SELECT published INTO v_prev_published
    FROM public.practice_sets
    WHERE id = p_set_id AND course_id = p_course_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    UPDATE public.practice_sets
    SET title = trim(p_title),
        topic = trim(coalesce(p_topic, '')),
        co_code = trim(coalesce(p_co_code, '')),
        allowed_langs = CASE WHEN coalesce(array_length(p_allowed_langs, 1), 0) > 0 THEN p_allowed_langs ELSE ARRAY['c']::text[] END,
        questions = coalesce(p_questions, '[]'::jsonb),
        published = coalesce(p_published, false),
        updated_at = now()
    WHERE id = p_set_id AND course_id = p_course_id
    RETURNING id INTO v_id;

    IF coalesce(p_published, false) AND NOT coalesce(v_prev_published, false) THEN
      PERFORM public.notify_practice_set_published(v_id);
    END IF;

    RETURN v_id;
  END IF;

  INSERT INTO public.practice_sets (
    institution_id, course_id, created_by, title, topic, co_code, allowed_langs, published, questions
  ) VALUES (
    v_co.institution_id,
    v_co.id,
    auth.uid(),
    trim(p_title),
    trim(coalesce(p_topic, '')),
    trim(coalesce(p_co_code, '')),
    CASE WHEN coalesce(array_length(p_allowed_langs, 1), 0) > 0 THEN p_allowed_langs ELSE ARRAY['c']::text[] END,
    coalesce(p_published, false),
    coalesce(p_questions, '[]'::jsonb)
  )
  RETURNING id INTO v_id;

  IF coalesce(p_published, false) THEN
    PERFORM public.notify_practice_set_published(v_id);
  END IF;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.faculty_toggle_practice_publish(
  p_set_id uuid,
  p_published boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ps public.practice_sets%ROWTYPE;
BEGIN
  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF NOT public.is_course_faculty(v_ps.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF coalesce(p_published, false) AND NOT public.practice_all_questions_approved(v_ps.questions) THEN
    RAISE EXCEPTION 'approval_required';
  END IF;

  UPDATE public.practice_sets
  SET published = coalesce(p_published, false),
      updated_at = now()
  WHERE id = p_set_id;

  IF coalesce(p_published, false) AND NOT coalesce(v_ps.published, false) THEN
    PERFORM public.notify_practice_set_published(p_set_id);
  END IF;

  RETURN coalesce(p_published, false);
END;
$$;
