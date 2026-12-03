-- Phase 3: Atomic student record updates with activation, phone uniqueness,
-- masked phone audit logging, and session revocation.

CREATE OR REPLACE FUNCTION public.mask_phone_audit(p_phone text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean text := regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g');
  v_len integer := length(v_clean);
BEGIN
  IF v_clean = '' THEN
    RETURN NULL;
  END IF;
  IF v_len <= 4 THEN
    RETURN repeat('*', v_len);
  END IF;
  RETURN repeat('*', v_len - 4) || right(v_clean, 4);
END;
$$;

REVOKE ALL ON FUNCTION public.mask_phone_audit(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mask_phone_audit(text) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_user_sessions(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;
  IF to_regclass('auth.refresh_tokens') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.refresh_tokens WHERE user_id = $1' USING p_user_id::text;
  END IF;
  IF to_regclass('auth.sessions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.sessions WHERE user_id = $1' USING p_user_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_user_sessions(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.update_course_student_records(
  p_actor_id uuid,
  p_course_id uuid,
  p_enrollment_id uuid DEFAULT NULL,
  p_pending_id uuid DEFAULT NULL,
  p_full_name text DEFAULT NULL,
  p_roll_no text DEFAULT NULL,
  p_new_email text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_update_phone boolean DEFAULT false,
  p_is_activated boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_course public.courses%ROWTYPE;
  v_enr public.enrollments%ROWTYPE;
  v_pend public.pending_enrollments%ROWTYPE;
  v_prof public.profiles%ROWTYPE;
  v_name text := trim(coalesce(p_full_name, ''));
  v_roll text := trim(coalesce(p_roll_no, ''));
  v_new_email text := lower(trim(coalesce(p_new_email, '')));
  v_old_email text;
  v_email_changed boolean := false;
  v_new_phone text := nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g'), '');
  v_new_phone_digits text := regexp_replace(coalesce(v_new_phone, ''), '[^0-9]', '', 'g');
  v_old_phone text;
  v_is_admin boolean := false;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id = p_actor_id;
  IF NOT FOUND OR NOT v_actor.active THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  v_is_admin := (v_actor.role = 'super_admin' OR 'super_admin' = ANY(v_actor.roles));

  SELECT * INTO v_course FROM public.courses WHERE id = p_course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT v_is_admin AND v_course.faculty_id <> p_actor_id THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_name = '' OR v_roll = '' OR v_new_email = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF (p_enrollment_id IS NULL AND p_pending_id IS NULL)
     OR (p_enrollment_id IS NOT NULL AND p_pending_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF p_enrollment_id IS NOT NULL THEN
    SELECT * INTO v_enr
    FROM public.enrollments
    WHERE id = p_enrollment_id AND course_id = p_course_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT * INTO v_prof FROM public.profiles WHERE id = v_enr.student_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    v_old_email := lower(trim(v_prof.email));
    v_email_changed := (v_new_email <> v_old_email);
    v_old_phone := v_prof.phone;

    IF p_is_activated AND NOT v_is_admin THEN
      IF v_email_changed THEN
        RAISE EXCEPTION 'activated_student_email_forbidden';
      END IF;
      IF p_update_phone AND v_new_phone IS DISTINCT FROM v_old_phone THEN
        RAISE EXCEPTION 'activated_student_phone_forbidden';
      END IF;
    END IF;

    IF v_email_changed THEN
      IF EXISTS (
        SELECT 1 FROM public.profiles
        WHERE lower(email) = v_new_email AND id <> v_enr.student_id
      ) THEN
        RAISE EXCEPTION 'already_exists';
      END IF;
    END IF;

    IF p_update_phone AND v_new_phone_digits <> '' THEN
      IF EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id <> v_enr.student_id
          AND phone IS NOT NULL
          AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) = right(v_new_phone_digits, 10)
          AND length(regexp_replace(phone, '[^0-9]', '', 'g')) >= 10
      ) THEN
        RAISE EXCEPTION 'phone_already_in_use';
      END IF;
    END IF;

    UPDATE public.profiles
    SET
      full_name = v_name,
      roll_no = v_roll,
      email = v_new_email,
      phone = CASE WHEN p_update_phone THEN v_new_phone ELSE phone END
    WHERE id = v_enr.student_id;

    UPDATE public.invites
    SET
      full_name = v_name,
      roll_no = v_roll,
      email = v_new_email
    WHERE lower(email) = v_old_email;

    INSERT INTO public.audit_log (institution_id, actor_id, action, object_type, object_id, detail)
    VALUES (
      v_course.institution_id,
      p_actor_id,
      'faculty_update_course_student',
      'profile',
      v_enr.student_id::text,
      jsonb_build_object(
        'course_id', p_course_id,
        'full_name', v_name,
        'roll_no', v_roll,
        'email_changed', v_email_changed,
        'old_email', CASE WHEN v_email_changed THEN v_old_email ELSE NULL END,
        'new_email', CASE WHEN v_email_changed THEN v_new_email ELSE NULL END,
        'phone_changed', p_update_phone AND (v_new_phone IS DISTINCT FROM v_old_phone),
        'old_phone_masked', CASE WHEN p_update_phone AND (v_new_phone IS DISTINCT FROM v_old_phone) THEN public.mask_phone_audit(v_old_phone) ELSE NULL END,
        'new_phone_masked', CASE WHEN p_update_phone AND (v_new_phone IS DISTINCT FROM v_old_phone) THEN public.mask_phone_audit(v_new_phone) ELSE NULL END
      )
    );

    RETURN jsonb_build_object(
      'ok', true,
      'student_id', v_enr.student_id,
      'old_email', v_old_email,
      'new_email', v_new_email,
      'email_changed', v_email_changed
    );
  END IF;

  -- Pending enrollment
  SELECT * INTO v_pend
  FROM public.pending_enrollments
  WHERE id = p_pending_id AND course_id = p_course_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  v_old_email := lower(trim(v_pend.email));
  v_email_changed := (v_new_email <> v_old_email);

  IF v_email_changed THEN
    IF EXISTS (
      SELECT 1 FROM public.pending_enrollments
      WHERE course_id = p_course_id AND lower(email) = v_new_email AND id <> v_pend.id
    ) THEN
      RAISE EXCEPTION 'already_exists';
    END IF;
  END IF;

  UPDATE public.pending_enrollments
  SET full_name = v_name, roll_no = v_roll, email = v_new_email
  WHERE id = v_pend.id;

  UPDATE public.invites
  SET full_name = v_name, roll_no = v_roll, email = v_new_email
  WHERE lower(email) = v_old_email;

  INSERT INTO public.audit_log (institution_id, actor_id, action, object_type, object_id, detail)
  VALUES (
    v_course.institution_id,
    p_actor_id,
    'faculty_update_course_student',
    'pending_enrollment',
    v_pend.id::text,
    jsonb_build_object(
      'course_id', p_course_id,
      'full_name', v_name,
      'roll_no', v_roll,
      'email_changed', v_email_changed,
      'old_email', CASE WHEN v_email_changed THEN v_old_email ELSE NULL END,
      'new_email', CASE WHEN v_email_changed THEN v_new_email ELSE NULL END
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'old_email', v_old_email,
    'new_email', v_new_email,
    'email_changed', v_email_changed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_course_student_records(uuid, uuid, uuid, uuid, text, text, text, text, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_course_student_records(uuid, uuid, uuid, uuid, text, text, text, text, boolean, boolean) TO service_role;
