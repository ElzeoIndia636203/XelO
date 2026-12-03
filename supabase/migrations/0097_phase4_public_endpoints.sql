-- Phase 4: Public endpoints hardening
-- 1. lab_file_verifications table + issue/revoke RPCs
-- 2. Revoke anon/authenticated EXECUTE on verify_lab_file(uuid, uuid) and preflight_sign_in(text)

CREATE TABLE IF NOT EXISTS public.lab_file_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text UNIQUE NOT NULL,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 year'),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_lab_file_verif_course_student
  ON public.lab_file_verifications (course_id, student_id, created_at DESC);

ALTER TABLE public.lab_file_verifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.lab_file_verifications FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.lab_file_verifications TO service_role;

CREATE OR REPLACE FUNCTION public.issue_lab_file_verification(
  p_course_id uuid,
  p_student_id uuid,
  p_token_hash text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_hash text := trim(coalesce(p_token_hash, ''));
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF NOT (
    (v_uid = p_student_id AND public.is_course_student(p_course_id))
    OR public.is_course_faculty(p_course_id)
    OR public.can_oversee_course(p_course_id)
    OR public.is_super_admin()
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.lab_file_verifications (token_hash, course_id, student_id, created_by)
  VALUES (v_hash, p_course_id, p_student_id, v_uid)
  ON CONFLICT (token_hash) DO UPDATE
    SET revoked_at = NULL,
        expires_at = now() + interval '1 year'
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_lab_file_verification(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_lab_file_verification(uuid, uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.revoke_lab_file_verifications(
  p_course_id uuid,
  p_student_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer := 0;
  v_inst uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF NOT (
    public.is_course_faculty(p_course_id)
    OR public.can_oversee_course(p_course_id)
    OR public.is_super_admin()
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.lab_file_verifications
  SET revoked_at = now()
  WHERE course_id = p_course_id
    AND (p_student_id IS NULL OR student_id = p_student_id)
    AND revoked_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  SELECT institution_id INTO v_inst FROM public.courses WHERE id = p_course_id;

  INSERT INTO public.audit_log (institution_id, actor_id, action, object_type, object_id, detail)
  VALUES (
    v_inst,
    v_uid,
    'lab_file_verification_revoked',
    'course',
    p_course_id,
    jsonb_build_object('student_id', p_student_id, 'revoked_count', v_count)
  );

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_lab_file_verifications(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_lab_file_verifications(uuid, uuid) TO authenticated, service_role;

-- Revoke anon/authenticated from legacy public RPCs (now served via edge functions)
REVOKE EXECUTE ON FUNCTION public.verify_lab_file(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_lab_file(uuid, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.preflight_sign_in(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preflight_sign_in(text) TO service_role;
