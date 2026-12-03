-- Phase 8: Replace hardcoded protected email in assert_can_modify_super_admin_target
-- with a role/flag-based rule (is_protected flag + active super_admin / last-super-admin guard).

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_protected boolean NOT NULL DEFAULT false;

-- Extend profile column guard so is_protected cannot be modified via API roles.
CREATE OR REPLACE FUNCTION guard_profiles_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF is_api_user() THEN
    IF NEW.institution_id IS DISTINCT FROM OLD.institution_id
      OR NEW.email IS DISTINCT FROM OLD.email
      OR NEW.role IS DISTINCT FROM OLD.role
      OR NEW.school_id IS DISTINCT FROM OLD.school_id
      OR NEW.department_id IS DISTINCT FROM OLD.department_id
      OR NEW.roll_no IS DISTINCT FROM OLD.roll_no
      OR NEW.active IS DISTINCT FROM OLD.active
      OR NEW.plan_override IS DISTINCT FROM OLD.plan_override
      OR NEW.calendar_token IS DISTINCT FROM OLD.calendar_token
      OR NEW.is_protected IS DISTINCT FROM OLD.is_protected THEN
      RAISE EXCEPTION 'forbidden';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION assert_can_modify_super_admin_target(
  p_actor_id uuid,
  p_target_email text
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_email text := lower(btrim(COALESCE(p_target_email, '')));
  v_prof RECORD;
  v_active_super_admins integer;
BEGIN
  IF v_target_email = '' THEN
    RETURN;
  END IF;

  SELECT id, role, active, is_protected
  INTO v_prof
  FROM public.profiles
  WHERE lower(email) = v_target_email
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Protected accounts (DB-level flag) cannot be modified or removed via UI/RPC.
  IF v_prof.is_protected THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  -- Active super_admin accounts cannot be removed or deactivated via UI/RPC,
  -- and the last remaining active super_admin is always protected.
  IF v_prof.role = 'super_admin' AND v_prof.active THEN
    SELECT count(*) INTO v_active_super_admins
    FROM public.profiles
    WHERE role = 'super_admin' AND active = true;

    IF v_active_super_admins <= 1 OR p_actor_id IS DISTINCT FROM v_prof.id THEN
      RAISE EXCEPTION 'forbidden';
    END IF;

    RAISE EXCEPTION 'forbidden';
  END IF;
END;
$$;

-- Keep faculty_list_course_students aligned with the new is_protected column on profiles.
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
    CASE WHEN v_admin THEN p.whatsapp_opt_in ELSE false END AS whatsapp_opt_in,
    p.is_protected
  FROM public.enrollments e
  JOIN public.profiles p ON p.id = e.student_id
  WHERE e.course_id = p_course_id
  ORDER BY coalesce(p.roll_no, ''), coalesce(p.full_name, '');
END;
$$;
