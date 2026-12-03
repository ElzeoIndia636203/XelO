-- Phase 3: Function, view, and table exposure lockdown
-- 1. live_lab_stats(uuid[]) scoped to caller's overseen/taught courses; revoked from PUBLIC/anon
-- 2. effective_roles(uuid) & has_role(user_role, uuid) block reading other users' roles unless super_admin/service_role
-- 3. dept_question_titles set to security_invoker = true, readable only by service_role
-- 4. Revoke PUBLIC/anon EXECUTE on all public functions (except temporary Phase 3 preflight_sign_in & verify_lab_file; revoked in Phase 4)
-- 5. Revoke all anon privileges on public tables, views, sequences & lock down default privileges

CREATE OR REPLACE FUNCTION public.live_lab_stats(p_course_ids uuid[])
RETURNS TABLE (
  course_code  text,
  batch_name   text,
  room         text,
  slot         text,
  session_n    int,
  topic        text,
  started_at   timestamptz,
  ended_at     timestamptz,
  enrolled     int,
  present      int,
  pre_done     int,
  passed       int,
  struggling   int
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR my_role() = 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    c.code,
    b.name,
    b.room,
    b.slot,
    s.n::int,
    s.topic,
    sr.started_at,
    sr.ended_at,
    (SELECT count(*)::int FROM enrollments e WHERE e.course_id = c.id AND e.batch_id = b.id) AS enrolled,
    (SELECT count(*)::int FROM attendance a WHERE a.session_run_id = sr.id AND a.state IN ('present', 'late')) AS present,
    (SELECT count(DISTINCT ta.student_id)::int
       FROM test_attempts ta
       JOIN enrollments e ON e.student_id = ta.student_id AND e.course_id = c.id AND e.batch_id = b.id
      WHERE ta.session_id = s.id AND ta.bank = 'pre' AND ta.submitted_at IS NOT NULL) AS pre_done,
    (SELECT count(*)::int FROM (
       SELECT sub.student_id
         FROM submissions sub
         JOIN enrollments e ON e.student_id = sub.student_id AND e.course_id = c.id AND e.batch_id = b.id
        WHERE sub.session_id = s.id AND sub.context = 'lab' AND sub.mode = 'submit'
          AND sub.hidden_total > 0 AND sub.hidden_passed = sub.hidden_total
        GROUP BY sub.student_id
       HAVING count(DISTINCT sub.question_id) >= 2
     ) p_cnt) AS passed,
    (SELECT count(DISTINCT a2.student_id)::int
       FROM attendance a2
      WHERE a2.session_run_id = sr.id AND a2.state IN ('present', 'late')
        AND NOT EXISTS (
          SELECT 1 FROM submissions sub2
           WHERE sub2.session_id = s.id
             AND sub2.student_id = a2.student_id
             AND sub2.context = 'lab'
             AND sub2.mode = 'submit'
        )) AS struggling
  FROM session_runs sr
  JOIN sessions s ON s.id = sr.session_id
  JOIN courses c  ON c.id = s.course_id
  JOIN batches b  ON b.id = sr.batch_id
  WHERE s.course_id = ANY(p_course_ids)
    AND s.status = 'active'
    AND (is_super_admin() OR can_oversee_course(c.id) OR is_course_faculty(c.id))
  ORDER BY sr.started_at DESC NULLS LAST;
END;
$$;

CREATE OR REPLACE FUNCTION public.effective_roles(p_user_id uuid DEFAULT auth.uid())
RETURNS user_role[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS DISTINCT FROM auth.uid()
     AND auth.role() IN ('anon', 'authenticated')
     AND NOT public.is_super_admin()
  THEN
    RETURN '{}'::public.user_role[];
  END IF;

  RETURN COALESCE(
    (
      SELECT CASE
        WHEN cardinality(p.roles) > 0 THEN p.roles
        ELSE ARRAY[p.role]
      END
      FROM public.profiles p
      WHERE p.id = p_user_id AND p.active = true
    ),
    '{}'::public.user_role[]
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.has_role(p_role user_role, p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_role = ANY(public.effective_roles(p_user_id));
$$;

ALTER VIEW public.dept_question_titles SET (security_invoker = true);
REVOKE ALL ON public.dept_question_titles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dept_question_titles TO service_role;

DO $$
DECLARE
  r RECORD;
  v_auth_has boolean;
  v_sig text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname, p.oid::regprocedure::text AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p')
  LOOP
    v_sig := r.sig;
    v_auth_has := has_function_privilege('authenticated', r.oid, 'EXECUTE');

    IF v_auth_has THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);

    -- Temporary Phase 3 allowlist: preflight_sign_in(text) & verify_lab_file(uuid,uuid)
    -- Both are revoked from anon in Phase 4 when replaced by edge functions.
    IF r.proname NOT IN ('preflight_sign_in', 'verify_lab_file') THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', v_sig);
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
