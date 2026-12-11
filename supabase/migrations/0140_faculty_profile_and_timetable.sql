-- Faculty/HOD extended profile (name, joining date, validated official email,
-- mobile verification, auto HOD/Dean reporting hierarchy, and dynamic timetable).

ALTER TABLE public.staff_profiles
  ADD COLUMN IF NOT EXISTS full_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS joining_date date,
  ADD COLUMN IF NOT EXISTS official_email text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS official_email_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS official_email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS phone_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS department_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dean_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS hod_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS period_count integer NOT NULL DEFAULT 6,
  ADD COLUMN IF NOT EXISTS timetable_periods jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS timetable_entries jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.staff_profiles
  DROP CONSTRAINT IF EXISTS chk_staff_profiles_period_count;

ALTER TABLE public.staff_profiles
  ADD CONSTRAINT chk_staff_profiles_period_count
  CHECK (period_count BETWEEN 1 AND 12);

-- Resolve automatic reporting authority (HOD) & School Dean for caller inside same institution
CREATE OR REPLACE FUNCTION public.get_staff_reporting_hierarchy(
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := COALESCE(p_user_id, public.me());
  v_prof public.profiles%ROWTYPE;
  v_inst public.institutions%ROWTYPE;
  v_dept public.departments%ROWTYPE;
  v_school public.schools%ROWTYPE;
  v_hod public.profiles%ROWTYPE;
  v_dean public.profiles%ROWTYPE;
  v_dept_id uuid;
  v_school_id uuid;
BEGIN
  IF public.me() IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT (v_uid = public.me() OR public.is_super_admin() OR v_prof.institution_id = public.my_institution()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_inst FROM public.institutions WHERE id = v_prof.institution_id;

  v_dept_id := COALESCE(v_prof.hod_department_id, v_prof.department_id);
  IF v_dept_id IS NOT NULL THEN
    SELECT * INTO v_dept FROM public.departments WHERE id = v_dept_id;
  END IF;

  v_school_id := COALESCE(v_prof.dean_school_id, v_prof.school_id, v_dept.school_id);
  IF v_school_id IS NOT NULL THEN
    SELECT * INTO v_school FROM public.schools WHERE id = v_school_id;
  END IF;

  -- Automatic HOD resolution for department (if user is faculty, finds dept HOD;
  -- if user itself is HOD, finds self or alternate dept HOD + labels Dean above)
  IF v_dept_id IS NOT NULL THEN
    SELECT * INTO v_hod
    FROM public.profiles p
    WHERE p.institution_id = v_prof.institution_id
      AND p.active = true
      AND (p.role = 'hod' OR 'hod' = ANY(COALESCE(p.roles, ARRAY[]::user_role[])))
      AND COALESCE(p.hod_department_id, p.department_id) = v_dept_id
    ORDER BY (CASE WHEN p.id <> v_prof.id THEN 0 ELSE 1 END), p.created_at
    LIMIT 1;
  END IF;

  -- Automatic Dean resolution via school.dean_id or dean profile in same school/institution
  IF v_school.dean_id IS NOT NULL THEN
    SELECT * INTO v_dean FROM public.profiles WHERE id = v_school.dean_id AND active = true;
  END IF;

  IF v_dean.id IS NULL THEN
    SELECT * INTO v_dean
    FROM public.profiles p
    WHERE p.institution_id = v_prof.institution_id
      AND p.active = true
      AND (p.role = 'dean' OR 'dean' = ANY(COALESCE(p.roles, ARRAY[]::user_role[])))
      AND (
        v_school_id IS NULL
        OR COALESCE(p.dean_school_id, p.school_id) = v_school_id
        OR COALESCE(p.dean_school_id, p.school_id) IS NULL
      )
    ORDER BY (CASE WHEN COALESCE(p.dean_school_id, p.school_id) = v_school_id THEN 0 ELSE 1 END), p.created_at
    LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'institution_name', COALESCE(v_inst.name, ''),
    'email_domain', COALESCE(v_inst.email_domain, ''),
    'department_id', v_dept.id,
    'department_name', COALESCE(v_dept.name, ''),
    'school_id', v_school.id,
    'school_name', COALESCE(v_school.name, ''),
    'hod_id', v_hod.id,
    'hod_name', COALESCE(v_hod.full_name, ''),
    'hod_email', COALESCE(v_hod.email, ''),
    'dean_id', v_dean.id,
    'dean_name', COALESCE(v_dean.full_name, ''),
    'dean_email', COALESCE(v_dean.email, '')
  );
END;
$$;

-- Server-side official email domain validation & timestamp recording
CREATE OR REPLACE FUNCTION public.validate_staff_official_email(
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_prof public.profiles%ROWTYPE;
  v_inst public.institutions%ROWTYPE;
  v_clean text := lower(trim(coalesce(p_email, '')));
  v_domain text;
  v_expected_domain text;
  v_now timestamptz := now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_prof.role NOT IN ('faculty', 'hod', 'dean', 'coe', 'vc', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_clean !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' THEN
    RAISE EXCEPTION 'invalid_email';
  END IF;

  SELECT * INTO v_inst FROM public.institutions WHERE id = v_prof.institution_id;
  v_domain := split_part(v_clean, '@', 2);
  v_expected_domain := lower(trim(coalesce(v_inst.email_domain, '')));

  IF v_expected_domain <> '' AND v_domain <> v_expected_domain THEN
    RAISE EXCEPTION 'email_domain_mismatch';
  END IF;

  INSERT INTO public.staff_profiles (
    user_id, institution_id, official_email, official_email_verified, official_email_verified_at, updated_at
  )
  VALUES (
    v_uid, v_prof.institution_id, v_clean, true, v_now, v_now
  )
  ON CONFLICT (user_id) DO UPDATE
  SET
    official_email = v_clean,
    official_email_verified = true,
    official_email_verified_at = v_now,
    updated_at = v_now;

  PERFORM public.audit(
    'validate_official_email',
    'staff_profile',
    v_uid::text,
    jsonb_build_object('email', v_clean, 'domain', v_domain),
    v_prof.institution_id
  );

  RETURN jsonb_build_object(
    'valid', true,
    'email', v_clean,
    'domain', v_domain,
    'verified_at', v_now
  );
END;
$$;

-- Issue a 6-digit verification OTP for faculty/staff mobile number verification
CREATE OR REPLACE FUNCTION public.request_staff_mobile_otp(
  p_phone text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_prof public.profiles%ROWTYPE;
  v_clean text := trim(coalesce(p_phone, ''));
  v_digits text := regexp_replace(v_clean, '\D', '', 'g');
  v_norm text;
  v_code text;
  v_otp_id uuid;
  v_expires timestamptz := now() + interval '5 minutes';
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_prof.role NOT IN ('faculty', 'hod', 'dean', 'coe', 'vc', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF length(v_digits) = 10 AND v_digits ~ '^[6-9][0-9]{9}$' THEN
    v_norm := '+91 ' || v_digits;
  ELSIF length(v_digits) = 12 AND left(v_digits, 2) = '91' AND substring(v_digits FROM 3 FOR 1) ~ '^[6-9]$' THEN
    v_norm := '+91 ' || substr(v_digits, 3);
  ELSIF length(v_digits) BETWEEN 10 AND 15 AND left(v_clean, 1) = '+' THEN
    v_norm := '+' || v_digits;
  ELSE
    RAISE EXCEPTION 'invalid_phone';
  END IF;

  -- Expire any previous pending staff mobile OTPs for this user
  UPDATE public.in_app_otps
  SET status = 'expired'
  WHERE user_id = v_uid AND purpose = 'staff_mobile_verify' AND status = 'pending';

  v_code := lpad(((floor(random() * 900000) + 100000)::int)::text, 6, '0');

  INSERT INTO public.in_app_otps (
    institution_id, user_id, purpose, context_label, display_code, status, expires_at
  )
  VALUES (
    v_prof.institution_id, v_uid, 'staff_mobile_verify', v_norm, v_code, 'pending', v_expires
  )
  RETURNING id INTO v_otp_id;

  -- Save normalized phone cleanly
  UPDATE public.profiles SET phone = v_norm WHERE id = v_uid;

  INSERT INTO public.staff_profiles (
    user_id, institution_id, phone, phone_verified, updated_at
  )
  VALUES (
    v_uid, v_prof.institution_id, v_norm, false, now()
  )
  ON CONFLICT (user_id) DO UPDATE
  SET
    phone = v_norm,
    phone_verified = false,
    updated_at = now();

  RETURN jsonb_build_object(
    'otp_id', v_otp_id,
    'phone', v_norm,
    'display_code', v_code,
    'expires_at', v_expires
  );
END;
$$;

-- Confirm the 6-digit OTP and mark staff mobile number verified
CREATE OR REPLACE FUNCTION public.verify_staff_mobile_otp(
  p_otp_id uuid,
  p_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_otp public.in_app_otps%ROWTYPE;
  v_clean_code text := trim(coalesce(p_code, ''));
  v_now timestamptz := now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_otp
  FROM public.in_app_otps
  WHERE id = p_otp_id AND user_id = v_uid AND purpose = 'staff_mobile_verify'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_otp.status <> 'pending' THEN
    RAISE EXCEPTION 'otp_not_pending';
  END IF;

  IF v_otp.expires_at < v_now THEN
    UPDATE public.in_app_otps SET status = 'expired' WHERE id = v_otp.id;
    RAISE EXCEPTION 'otp_expired';
  END IF;

  IF v_otp.display_code <> v_clean_code THEN
    UPDATE public.in_app_otps
    SET
      attempts = attempts + 1,
      status = CASE WHEN attempts + 1 >= 5 THEN 'locked' ELSE 'pending' END
    WHERE id = v_otp.id;
    RAISE EXCEPTION 'invalid_otp';
  END IF;

  UPDATE public.in_app_otps
  SET status = 'approved', verified_at = v_now
  WHERE id = v_otp.id;

  UPDATE public.staff_profiles
  SET
    phone = v_otp.context_label,
    phone_verified = true,
    phone_verified_at = v_now,
    updated_at = v_now
  WHERE user_id = v_uid;

  PERFORM public.audit(
    'verify_staff_mobile',
    'staff_profile',
    v_uid::text,
    jsonb_build_object('phone', v_otp.context_label),
    v_otp.institution_id
  );

  RETURN jsonb_build_object(
    'verified', true,
    'phone', v_otp.context_label,
    'verified_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_staff_reporting_hierarchy(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validate_staff_official_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.request_staff_mobile_otp(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_staff_mobile_otp(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_staff_reporting_hierarchy(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_staff_official_email(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_staff_mobile_otp(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_staff_mobile_otp(uuid, text) TO authenticated;
