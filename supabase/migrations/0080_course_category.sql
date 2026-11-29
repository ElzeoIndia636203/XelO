ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS course_category text NOT NULL DEFAULT 'regular'
  CHECK (course_category IN ('regular', 'backpaper', 'value_added'));

DROP FUNCTION IF EXISTS public.create_course(text, text, text, text, text, text, text, uuid);

CREATE OR REPLACE FUNCTION public.create_course(
  p_code text,
  p_title text,
  p_ltpc text DEFAULT '0-0-2-1',
  p_programme text DEFAULT 'B.Tech',
  p_semester text DEFAULT 'IV',
  p_section text DEFAULT 'A',
  p_academic_year text DEFAULT '2026-27',
  p_department_id uuid DEFAULT NULL,
  p_course_category text DEFAULT 'regular'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_prof public.profiles%ROWTYPE;
  v_dept uuid;
  v_cat text := lower(trim(coalesce(p_course_category, 'regular')));
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid AND active = true;
  IF NOT FOUND OR v_prof.role NOT IN ('faculty', 'hod') OR v_prof.institution_id IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_cat = '' THEN
    v_cat := 'regular';
  END IF;
  IF v_cat NOT IN ('regular', 'backpaper', 'value_added') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  v_dept := COALESCE(p_department_id, v_prof.department_id);
  IF v_dept IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.departments WHERE id = v_dept AND institution_id = v_prof.institution_id
  ) THEN
    RAISE EXCEPTION 'invalid_scope';
  END IF;

  IF trim(coalesce(p_code, '')) = '' OR trim(coalesce(p_title, '')) = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  INSERT INTO public.courses (
    institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, section, academic_year, course_category
  )
  VALUES (
    v_prof.institution_id,
    v_dept,
    v_uid,
    upper(trim(p_code)),
    trim(p_title),
    trim(coalesce(p_ltpc, '0-0-2-1')),
    trim(coalesce(p_programme, 'B.Tech')),
    trim(coalesce(p_semester, 'IV')),
    trim(coalesce(p_section, 'A')),
    trim(coalesce(p_academic_year, '2026-27')),
    v_cat
  )
  RETURNING id INTO v_id;

  PERFORM public.audit(
    'create_course',
    'course',
    v_id::text,
    jsonb_build_object('code', upper(trim(p_code)), 'title', trim(p_title), 'course_category', v_cat),
    v_prof.institution_id
  );

  RETURN v_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_course(text, text, text, text, text, text, text, uuid, text) TO authenticated;
