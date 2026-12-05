-- Store AI-generated / faculty-edited course syllabus on courses and provide faculty RPC to save it

ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS syllabus jsonb;

CREATE OR REPLACE FUNCTION public.faculty_save_course_syllabus(
  p_course_id uuid,
  p_syllabus jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co public.courses%ROWTYPE;
BEGIN
  IF NOT public.is_course_faculty(p_course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_co.plan_status IN ('sent', 'approved') THEN
    RAISE EXCEPTION 'plan_locked';
  END IF;

  IF p_syllabus IS NULL OR jsonb_typeof(p_syllabus) <> 'object' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  UPDATE public.courses
  SET syllabus = p_syllabus,
      plan_status = CASE WHEN v_co.plan_status = 'declined' THEN 'draft' ELSE v_co.plan_status END,
      plan_remark = CASE WHEN v_co.plan_status = 'declined' THEN NULL ELSE v_co.plan_remark END
  WHERE id = p_course_id;
END;
$$;

REVOKE ALL ON FUNCTION public.faculty_save_course_syllabus(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_save_course_syllabus(uuid, jsonb) TO authenticated;
