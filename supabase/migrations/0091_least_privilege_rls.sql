-- Phase 6: Least-privilege RLS & column-level protection for profiles,
-- invites, approvals, and subscription_requests.

-- 1. Narrow profiles_read: faculty may read only their own row plus students
--    enrolled in courses they teach. HOD/dean/coe/vc keep institution scope.
DROP POLICY IF EXISTS profiles_read ON public.profiles;
CREATE POLICY profiles_read ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR is_super_admin()
    OR (
      institution_id = my_institution()
      AND my_role() IN ('vc', 'coe', 'dean', 'hod')
    )
    OR (
      my_role() = 'faculty'
      AND EXISTS (
        SELECT 1
        FROM public.enrollments e
        JOIN public.courses c ON c.id = e.course_id
        WHERE e.student_id = profiles.id
          AND c.faculty_id = auth.uid()
      )
    )
  );

-- Restrict phone and whatsapp_opt_in at the column level so direct table
-- queries from authenticated users cannot read them; only owner RPC,
-- super_admin RPC, and service_role notification functions can access them.
REVOKE SELECT ON public.profiles FROM authenticated;
GRANT SELECT (
  id,
  institution_id,
  email,
  full_name,
  role,
  school_id,
  department_id,
  roll_no,
  active,
  plan_override,
  calendar_token,
  created_at,
  roles,
  hod_department_id,
  dean_school_id
) ON public.profiles TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_contact_preferences()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_phone text;
  v_opt boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT phone, whatsapp_opt_in
  INTO v_phone, v_opt
  FROM public.profiles
  WHERE id = v_uid;

  RETURN jsonb_build_object(
    'phone', v_phone,
    'whatsapp_opt_in', coalesce(v_opt, false)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_contact_preferences() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_contact_preferences() TO authenticated;

-- Update faculty_list_course_students so phone & whatsapp_opt_in are redacted
-- unless the caller is super_admin.
CREATE OR REPLACE FUNCTION public.faculty_list_course_students(p_course_id uuid)
RETURNS SETOF public.profiles
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin boolean := is_super_admin();
BEGIN
  IF NOT (is_course_faculty(p_course_id) OR can_oversee_course(p_course_id) OR v_admin) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.institution_id,
    p.email,
    p.full_name,
    p.role,
    p.school_id,
    p.department_id,
    p.roll_no,
    p.active,
    p.plan_override,
    p.calendar_token,
    p.created_at,
    p.roles,
    p.hod_department_id,
    p.dean_school_id,
    CASE WHEN v_admin THEN p.phone ELSE NULL::text END AS phone,
    CASE WHEN v_admin THEN p.whatsapp_opt_in ELSE false END AS whatsapp_opt_in
  FROM public.enrollments e
  JOIN public.profiles p ON p.id = e.student_id
  WHERE e.course_id = p_course_id
  ORDER BY coalesce(p.roll_no, ''), coalesce(p.full_name, '');
END;
$$;

-- 2. Narrow invites_read: faculty cannot read institution-wide invites
DROP POLICY IF EXISTS invites_read ON public.invites;
CREATE POLICY invites_read ON public.invites
  FOR SELECT TO authenticated
  USING (
    is_super_admin()
    OR (
      institution_id = my_institution()
      AND my_role() IN ('vc', 'coe', 'dean', 'hod')
    )
  );

-- 3. Narrow approvals_read: faculty may read approvals only for courses they teach
DROP POLICY IF EXISTS approvals_read ON public.approvals;
CREATE POLICY approvals_read ON public.approvals
  FOR SELECT TO authenticated
  USING (
    is_super_admin()
    OR (
      institution_id = my_institution()
      AND my_role() IN ('vc', 'coe', 'dean', 'hod')
    )
    OR (
      my_role() = 'faculty'
      AND EXISTS (
        SELECT 1
        FROM public.courses c
        WHERE c.id = approvals.object_id
          AND c.faculty_id = auth.uid()
      )
    )
  );

-- 4. Narrow subscription_requests_read: faculty cannot read subscription requests
DROP POLICY IF EXISTS subscription_requests_read ON public.subscription_requests;
CREATE POLICY subscription_requests_read ON public.subscription_requests
  FOR SELECT TO authenticated
  USING (
    is_super_admin()
    OR (
      institution_id = my_institution()
      AND my_role() IN ('vc', 'coe', 'dean', 'hod')
    )
  );
