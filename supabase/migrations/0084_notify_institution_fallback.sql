-- Fallback institution_id lookup in notify() for students whose profiles.institution_id is NULL
-- (e.g. students who joined via instant test or course code without an institution-level profile).

CREATE OR REPLACE FUNCTION public.notify(
  p_user_id uuid,
  p_kind text,
  p_title text,
  p_body text DEFAULT '',
  p_link text DEFAULT '',
  p_institution_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst uuid := p_institution_id;
  v_link text := trim(coalesce(p_link, ''));
  v_id uuid;
BEGIN
  IF v_link <> '' AND left(v_link, 1) <> '/' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF v_inst IS NULL THEN
    SELECT institution_id INTO v_inst FROM public.profiles WHERE id = p_user_id;
  END IF;

  IF v_inst IS NULL THEN
    SELECT c.institution_id INTO v_inst
    FROM public.enrollments e
    JOIN public.courses c ON c.id = e.course_id
    WHERE e.student_id = p_user_id
    LIMIT 1;
  END IF;

  IF v_inst IS NULL THEN
    SELECT t.institution_id INTO v_inst
    FROM public.instant_test_attempts a
    JOIN public.instant_tests t ON t.id = a.test_id
    WHERE a.student_id = p_user_id
    ORDER BY a.started_at DESC
    LIMIT 1;
  END IF;

  IF v_inst IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  INSERT INTO public.notifications (institution_id, user_id, kind, title, body, link)
  VALUES (v_inst, p_user_id, p_kind, trim(p_title), coalesce(p_body, ''), v_link)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;
