-- Phase 5: Notification target scoping & push rate limiting

CREATE TABLE IF NOT EXISTS public.push_rate_limits (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  window_bucket bigint NOT NULL,
  hits integer NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, window_bucket)
);

ALTER TABLE public.push_rate_limits ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.push_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.check_push_rate_limit(
  p_user_id uuid,
  p_limit integer DEFAULT 30,
  p_window_seconds integer DEFAULT 60
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bucket bigint := floor(extract(epoch FROM now()) / greatest(1, p_window_seconds))::bigint;
  v_hits integer;
BEGIN
  INSERT INTO public.push_rate_limits (user_id, window_bucket, hits)
  VALUES (p_user_id, v_bucket, 1)
  ON CONFLICT (user_id, window_bucket)
  DO UPDATE SET hits = public.push_rate_limits.hits + 1
  RETURNING hits INTO v_hits;

  DELETE FROM public.push_rate_limits WHERE window_bucket < v_bucket - 5;

  RETURN v_hits <= greatest(1, p_limit);
END;
$$;

REVOKE ALL ON FUNCTION public.check_push_rate_limit(uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_push_rate_limit(uuid, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.filter_push_target_users(
  p_actor_id uuid,
  p_user_ids uuid[]
)
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_is_admin boolean;
  v_is_oversight boolean;
  v_result uuid[];
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id = p_actor_id;
  IF NOT FOUND OR NOT v_actor.active THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  v_is_admin := (v_actor.role = 'super_admin' OR 'super_admin' = ANY(v_actor.roles));
  v_is_oversight := (
    v_actor.role IN ('vc', 'coe', 'dean', 'hod')
    OR v_actor.roles && ARRAY['vc', 'coe', 'dean', 'hod']::public.user_role[]
  );

  IF v_is_admin THEN
    SELECT coalesce(array_agg(p.id), ARRAY[]::uuid[])
    INTO v_result
    FROM public.profiles p
    WHERE p.id = ANY(coalesce(p_user_ids, ARRAY[]::uuid[]))
      AND p.active = true;
    RETURN v_result;
  END IF;

  IF v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_is_oversight THEN
    SELECT coalesce(array_agg(p.id), ARRAY[]::uuid[])
    INTO v_result
    FROM public.profiles p
    WHERE p.id = ANY(coalesce(p_user_ids, ARRAY[]::uuid[]))
      AND p.active = true
      AND p.institution_id = v_actor.institution_id;
    RETURN v_result;
  END IF;

  IF v_actor.role = 'faculty' OR 'faculty' = ANY(v_actor.roles) THEN
    SELECT coalesce(array_agg(DISTINCT e.student_id), ARRAY[]::uuid[])
    INTO v_result
    FROM public.enrollments e
    JOIN public.courses c ON c.id = e.course_id
    JOIN public.profiles p ON p.id = e.student_id
    WHERE e.student_id = ANY(coalesce(p_user_ids, ARRAY[]::uuid[]))
      AND c.faculty_id = p_actor_id
      AND c.institution_id = v_actor.institution_id
      AND p.active = true;
    RETURN v_result;
  END IF;

  RAISE EXCEPTION 'forbidden';
END;
$$;

REVOKE ALL ON FUNCTION public.filter_push_target_users(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.filter_push_target_users(uuid, uuid[]) TO service_role;
