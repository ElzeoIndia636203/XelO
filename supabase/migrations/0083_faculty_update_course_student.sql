-- Allow course faculty to edit a student's name, roll number (PRN), and phone
-- from the Batches selection bar (for both joined enrollments and pending invites).

CREATE OR REPLACE FUNCTION public.faculty_update_course_student(
  p_course_id uuid,
  p_enrollment_id uuid DEFAULT NULL,
  p_pending_id uuid DEFAULT NULL,
  p_full_name text DEFAULT NULL,
  p_roll_no text DEFAULT NULL,
  p_phone text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_course public.courses%ROWTYPE;
  v_name text := trim(coalesce(p_full_name, ''));
  v_roll text := trim(coalesce(p_roll_no, ''));
  v_phone text := nullif(trim(coalesce(p_phone, '')), '');
  v_enr public.enrollments%ROWTYPE;
  v_pend public.pending_enrollments%ROWTYPE;
  v_prof public.profiles%ROWTYPE;
BEGIN
  IF NOT is_course_faculty(p_course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_course FROM public.courses WHERE id = p_course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_name = '' OR v_roll = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF (p_enrollment_id IS NULL AND p_pending_id IS NULL)
     OR (p_enrollment_id IS NOT NULL AND p_pending_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF p_enrollment_id IS NOT NULL THEN
    SELECT * INTO v_enr
    FROM public.enrollments
    WHERE id = p_enrollment_id AND course_id = p_course_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT * INTO v_prof FROM public.profiles WHERE id = v_enr.student_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    UPDATE public.profiles
    SET
      full_name = v_name,
      roll_no = v_roll,
      phone = CASE WHEN p_phone IS NOT NULL THEN v_phone ELSE phone END
    WHERE id = v_enr.student_id;

    UPDATE public.invites
    SET full_name = v_name, roll_no = v_roll
    WHERE lower(email) = lower(v_prof.email);

    PERFORM public.audit(
      'faculty_update_course_student',
      'profile',
      v_enr.student_id::text,
      jsonb_build_object(
        'course_id', p_course_id,
        'full_name', v_name,
        'roll_no', v_roll
      ),
      v_course.institution_id
    );
  ELSE
    SELECT * INTO v_pend
    FROM public.pending_enrollments
    WHERE id = p_pending_id AND course_id = p_course_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    UPDATE public.pending_enrollments
    SET full_name = v_name, roll_no = v_roll
    WHERE id = p_pending_id;

    UPDATE public.invites
    SET full_name = v_name, roll_no = v_roll
    WHERE lower(email) = lower(v_pend.email);

    PERFORM public.audit(
      'faculty_update_course_student',
      'pending_enrollment',
      p_pending_id::text,
      jsonb_build_object(
        'course_id', p_course_id,
        'full_name', v_name,
        'roll_no', v_roll
      ),
      v_course.institution_id
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.faculty_update_course_student(uuid, uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.faculty_update_course_student(uuid, uuid, uuid, text, text, text) TO authenticated;
