-- Phase 2: Proctoring storage hardening
-- 1. Helper can_read_proctor_object(object_name) scoped by institution & course
-- 2. Helper can_upload_proctor_object(object_name) checking active proctored attempt
-- 3. Replace proctor_staff_select & proctor_student_insert policies; enforce MIME & 200-object cap
-- 4. Retention candidate helper for scheduled purge-proctor-media edge function (90 days)

CREATE OR REPLACE FUNCTION public.can_read_proctor_object(object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_first text := split_part(coalesce(object_name, ''), '/', 1);
  v_student_id uuid;
  v_student_inst uuid;
  v_caller_role public.user_role;
  v_caller_inst uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF is_super_admin() THEN
    RETURN true;
  END IF;

  IF v_first !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN false;
  END IF;

  v_student_id := v_first::uuid;

  SELECT institution_id
  INTO v_student_inst
  FROM public.profiles
  WHERE id = v_student_id;

  IF v_student_inst IS NULL THEN
    RETURN false;
  END IF;

  v_caller_inst := my_institution();
  v_caller_role := my_role();

  IF v_caller_inst IS NULL OR v_caller_inst <> v_student_inst THEN
    RETURN false;
  END IF;

  IF v_caller_role IN ('hod', 'dean', 'coe', 'vc') THEN
    RETURN true;
  END IF;

  IF v_caller_role = 'faculty' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.enrollments e
      JOIN public.courses c ON c.id = e.course_id
      WHERE e.student_id = v_student_id
        AND c.faculty_id = v_uid
        AND c.institution_id = v_student_inst
    );
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.can_read_proctor_object(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_proctor_object(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.can_upload_proctor_object(object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_first text := split_part(coalesce(object_name, ''), '/', 1);
  v_count bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF v_first <> v_uid::text THEN
    RETURN false;
  END IF;

  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE $q$
      SELECT count(*)
      FROM storage.objects o
      WHERE o.bucket_id = 'proctor'
        AND split_part(o.name, '/', 1) = $1
    $q$
    INTO v_count
    USING v_uid::text;

    IF v_count >= 200 THEN
      RETURN false;
    END IF;
  END IF;

  -- Must have an active (not submitted) end-sem or instant attempt with proctoring enabled
  IF EXISTS (
    SELECT 1
    FROM public.exam_papers ep
    JOIN public.assessments a ON a.id = ep.assessment_id
    WHERE ep.student_id = v_uid
      AND ep.submitted_at IS NULL
      AND coalesce(a.proctor_level, 0) > 0
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.instant_test_attempts ita
    JOIN public.instant_tests it ON it.id = ita.test_id
    WHERE ita.student_id = v_uid
      AND ita.submitted_at IS NULL
      AND ita.ended_reason IS NULL
      AND coalesce(it.proctor_level, 0) > 0
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.can_upload_proctor_object(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_proctor_object(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_proctor_purge_candidates(p_retention_days integer DEFAULT 90)
RETURNS TABLE(student_id uuid, cutoff_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cutoff AS (
    SELECT now() - make_interval(days => greatest(1, coalesce(p_retention_days, 90))) AS ts
  ),
  finalized AS (
    SELECT ep.student_id, max(coalesce(a.ended_at, ep.submitted_at)) AS last_finalized
    FROM public.exam_papers ep
    JOIN public.assessments a ON a.id = ep.assessment_id
    WHERE ep.submitted_at IS NOT NULL
    GROUP BY ep.student_id
    UNION ALL
    SELECT ita.student_id, max(ita.submitted_at) AS last_finalized
    FROM public.instant_test_attempts ita
    WHERE ita.submitted_at IS NOT NULL
    GROUP BY ita.student_id
  ),
  per_student AS (
    SELECT f.student_id, max(f.last_finalized) AS last_finalized
    FROM finalized f
    GROUP BY f.student_id
  )
  SELECT ps.student_id, ps.last_finalized
  FROM per_student ps, cutoff c
  WHERE ps.last_finalized < c.ts
    AND NOT EXISTS (
      SELECT 1 FROM public.exam_papers ep2
      WHERE ep2.student_id = ps.student_id AND ep2.submitted_at IS NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.instant_test_attempts ita2
      WHERE ita2.student_id = ps.student_id AND ita2.submitted_at IS NULL
    );
$$;

REVOKE ALL ON FUNCTION public.get_proctor_purge_candidates(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_proctor_purge_candidates(integer) TO service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    BEGIN
      UPDATE storage.buckets
      SET
        public = false,
        file_size_limit = 5242880,
        allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
      WHERE id = 'proctor';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'objects'
  ) THEN
    BEGIN
      EXECUTE 'DROP POLICY IF EXISTS proctor_staff_select ON storage.objects';
      EXECUTE $p$
        CREATE POLICY proctor_staff_select ON storage.objects
          FOR SELECT TO authenticated
          USING (
            bucket_id = 'proctor'
            AND public.can_read_proctor_object(name)
          )
      $p$;

      EXECUTE 'DROP POLICY IF EXISTS proctor_student_insert ON storage.objects';
      EXECUTE $p$
        CREATE POLICY proctor_student_insert ON storage.objects
          FOR INSERT TO authenticated
          WITH CHECK (
            bucket_id = 'proctor'
            AND public.can_upload_proctor_object(name)
            AND lower(coalesce(metadata->>'mimetype', '')) IN ('image/jpeg', 'image/png', 'image/webp')
          )
      $p$;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END IF;
END $$;
