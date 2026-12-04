-- Enforce XeIO rule: AI-drafted / unapproved practice questions cannot be published to students

CREATE OR REPLACE FUNCTION public.practice_all_questions_approved(p_questions jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_array_length(coalesce(p_questions, '[]'::jsonb)) > 0
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(coalesce(p_questions, '[]'::jsonb)) AS q
      WHERE coalesce((q->>'approved')::boolean, false) = false
    );
$$;

REVOKE ALL ON FUNCTION public.practice_all_questions_approved(jsonb) FROM PUBLIC, anon, authenticated;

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

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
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

  RETURN coalesce(p_published, false);
END;
$$;
