-- Section Timetables: Faculty feed using HOD-approved courses only ->
-- HOD approval per section -> Automatic publish to Student Current-Sem Timetable.

CREATE TABLE IF NOT EXISTS public.section_timetables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
  faculty_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  class_label text NOT NULL CHECK (length(trim(class_label)) > 0),
  semester text NOT NULL DEFAULT '',
  section text NOT NULL DEFAULT '',
  period_count integer NOT NULL DEFAULT 6 CHECK (period_count BETWEEN 1 AND 12),
  periods jsonb NOT NULL DEFAULT '[]'::jsonb,
  entries jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'approved', 'declined')),
  hod_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  hod_remark text NOT NULL DEFAULT '',
  submitted_at timestamptz,
  decided_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (faculty_id, class_label)
);

CREATE INDEX IF NOT EXISTS idx_section_timetables_dept_status
  ON public.section_timetables(department_id, status);

CREATE INDEX IF NOT EXISTS idx_section_timetables_section_sem
  ON public.section_timetables(institution_id, lower(section), lower(semester), status);

ALTER TABLE public.section_timetables ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS section_timetables_read ON public.section_timetables;
CREATE POLICY section_timetables_read ON public.section_timetables
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR faculty_id = public.me()
    OR (
      institution_id = public.my_institution()
      AND public.my_role() IN ('hod', 'dean', 'coe', 'vc')
    )
    OR (
      status = 'approved'
      AND institution_id = public.my_institution()
      AND EXISTS (
        SELECT 1
        FROM public.enrollments e
        JOIN public.courses c ON c.id = e.course_id
        WHERE e.student_id = public.me()
          AND (section_timetables.department_id IS NULL OR c.department_id = section_timetables.department_id)
          AND (
            (
              trim(section_timetables.section) <> ''
              AND lower(trim(c.section)) = lower(trim(section_timetables.section))
              AND (trim(section_timetables.semester) = '' OR lower(trim(c.semester)) = lower(trim(section_timetables.semester)))
            )
            OR EXISTS (
              SELECT 1
              FROM jsonb_each(section_timetables.entries) AS slot(k, v)
              WHERE v->>'courseId' = c.id::text
            )
          )
      )
    )
  );

-- Faculty saves draft or submits section timetable for HOD approval.
-- Server validates that every courseId referenced in entries is HOD-approved.
CREATE OR REPLACE FUNCTION public.submit_staff_timetable(
  p_class_label text,
  p_semester text DEFAULT '',
  p_section text DEFAULT '',
  p_department_id uuid DEFAULT NULL,
  p_period_count integer DEFAULT 6,
  p_periods jsonb DEFAULT '[]'::jsonb,
  p_entries jsonb DEFAULT '{}'::jsonb,
  p_send_for_approval boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_prof public.profiles%ROWTYPE;
  v_dept_id uuid;
  v_class text := left(trim(coalesce(p_class_label, '')), 120);
  v_sem text := left(trim(coalesce(p_semester, '')), 40);
  v_sec text := left(trim(coalesce(p_section, '')), 40);
  v_cnt integer := GREATEST(1, LEAST(12, COALESCE(p_period_count, 6)));
  v_status text := CASE WHEN COALESCE(p_send_for_approval, true) THEN 'sent' ELSE 'draft' END;
  v_now timestamptz := now();
  v_tt_id uuid;
  v_slot RECORD;
  v_course_id uuid;
  v_hod RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_prof.role NOT IN ('faculty', 'hod', 'dean', 'coe', 'vc', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_class = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF jsonb_typeof(COALESCE(p_periods, '[]'::jsonb)) <> 'array' OR jsonb_typeof(COALESCE(p_entries, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  -- Strictly verify every courseId in slots is HOD-approved (plan_status = 'approved')
  FOR v_slot IN SELECT value FROM jsonb_each(COALESCE(p_entries, '{}'::jsonb))
  LOOP
    IF COALESCE(v_slot.value->>'courseId', '') <> '' THEN
      BEGIN
        v_course_id := (v_slot.value->>'courseId')::uuid;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'invalid_input';
      END;

      IF NOT EXISTS (
        SELECT 1 FROM public.courses c
        WHERE c.id = v_course_id
          AND c.institution_id = v_prof.institution_id
          AND c.plan_status = 'approved'
      ) THEN
        RAISE EXCEPTION 'course_not_approved';
      END IF;
    END IF;
  END LOOP;

  v_dept_id := COALESCE(p_department_id, v_prof.hod_department_id, v_prof.department_id);

  INSERT INTO public.section_timetables (
    institution_id, department_id, faculty_id, class_label, semester, section,
    period_count, periods, entries, status, hod_remark, submitted_at, updated_at
  )
  VALUES (
    v_prof.institution_id, v_dept_id, v_uid, v_class, v_sem, v_sec,
    v_cnt, COALESCE(p_periods, '[]'::jsonb), COALESCE(p_entries, '{}'::jsonb),
    v_status, '', CASE WHEN v_status = 'sent' THEN v_now ELSE NULL END, v_now
  )
  ON CONFLICT (faculty_id, class_label) DO UPDATE
  SET
    department_id = COALESCE(EXCLUDED.department_id, public.section_timetables.department_id),
    semester = EXCLUDED.semester,
    section = EXCLUDED.section,
    period_count = EXCLUDED.period_count,
    periods = EXCLUDED.periods,
    entries = EXCLUDED.entries,
    status = EXCLUDED.status,
    hod_remark = CASE WHEN EXCLUDED.status = 'sent' THEN '' ELSE public.section_timetables.hod_remark END,
    submitted_at = COALESCE(EXCLUDED.submitted_at, public.section_timetables.submitted_at),
    updated_at = v_now
  RETURNING id INTO v_tt_id;

  -- Keep staff_profiles in sync as well
  INSERT INTO public.staff_profiles (
    user_id, institution_id, period_count, timetable_periods, timetable_entries, updated_at
  )
  VALUES (
    v_uid, v_prof.institution_id, v_cnt, COALESCE(p_periods, '[]'::jsonb), COALESCE(p_entries, '{}'::jsonb), v_now
  )
  ON CONFLICT (user_id) DO UPDATE
  SET
    period_count = v_cnt,
    timetable_periods = COALESCE(p_periods, '[]'::jsonb),
    timetable_entries = COALESCE(p_entries, '{}'::jsonb),
    updated_at = v_now;

  IF v_status = 'sent' AND v_dept_id IS NOT NULL THEN
    FOR v_hod IN
      SELECT p.id
      FROM public.profiles p
      WHERE p.institution_id = v_prof.institution_id
        AND p.active = true
        AND (p.role = 'hod' OR 'hod' = ANY(COALESCE(p.roles, ARRAY[]::user_role[])))
        AND COALESCE(p.hod_department_id, p.department_id) = v_dept_id
    LOOP
      PERFORM public.notify(
        v_hod.id,
        'timetable_submitted',
        'Timetable approval needed · ' || v_class,
        v_prof.full_name || ' submitted a timetable for ' || v_class || ' (' || v_cnt::text || ' periods/day).',
        '/hod',
        v_prof.institution_id
      );
    END LOOP;
  END IF;

  PERFORM public.audit(
    'submit_staff_timetable',
    'section_timetable',
    v_tt_id::text,
    jsonb_build_object('class_label', v_class, 'status', v_status),
    v_prof.institution_id
  );

  RETURN v_tt_id;
END;
$$;

-- HOD fetches pending & recently reviewed timetables for their department/institution
CREATE OR REPLACE FUNCTION public.hod_pending_timetables()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_prof public.profiles%ROWTYPE;
  v_dept_id uuid;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_prof.role NOT IN ('hod', 'dean', 'coe', 'vc', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  v_dept_id := COALESCE(v_prof.hod_department_id, v_prof.department_id);

  SELECT COALESCE(jsonb_agg(item ORDER BY item_sort DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      st.updated_at AS item_sort,
      jsonb_build_object(
        'id', st.id,
        'institution_id', st.institution_id,
        'department_id', st.department_id,
        'faculty_id', st.faculty_id,
        'faculty_name', COALESCE(fp.full_name, ''),
        'faculty_email', COALESCE(fp.email, ''),
        'class_label', st.class_label,
        'semester', st.semester,
        'section', st.section,
        'period_count', st.period_count,
        'periods', st.periods,
        'entries', st.entries,
        'status', st.status,
        'hod_remark', st.hod_remark,
        'submitted_at', st.submitted_at,
        'decided_at', st.decided_at,
        'updated_at', st.updated_at
      ) AS item
    FROM public.section_timetables st
    JOIN public.profiles fp ON fp.id = st.faculty_id
    WHERE (public.is_super_admin() OR st.institution_id = v_prof.institution_id)
      AND (
        v_prof.role IN ('dean', 'coe', 'vc', 'super_admin')
        OR v_dept_id IS NULL
        OR st.department_id = v_dept_id
      )
      AND st.status IN ('sent', 'approved', 'declined')
  ) q;

  RETURN v_rows;
END;
$$;

-- HOD approves or declines a faculty section timetable and notifies students on approval
CREATE OR REPLACE FUNCTION public.decide_staff_timetable(
  p_timetable_id uuid,
  p_approve boolean,
  p_remark text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_prof public.profiles%ROWTYPE;
  v_tt public.section_timetables%ROWTYPE;
  v_dept_id uuid;
  v_remark text := left(trim(coalesce(p_remark, '')), 300);
  v_next text := CASE WHEN p_approve THEN 'approved' ELSE 'declined' END;
  v_now timestamptz := now();
  v_stu RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_prof.role NOT IN ('hod', 'dean', 'coe', 'vc', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_tt FROM public.section_timetables WHERE id = p_timetable_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT (public.is_super_admin() OR v_tt.institution_id = v_prof.institution_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  v_dept_id := COALESCE(v_prof.hod_department_id, v_prof.department_id);
  IF v_prof.role = 'hod' AND v_dept_id IS NOT NULL AND v_tt.department_id IS NOT NULL AND v_tt.department_id <> v_dept_id THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_tt.status <> 'sent' THEN
    RAISE EXCEPTION 'not_pending';
  END IF;

  IF NOT p_approve AND v_remark = '' THEN
    RAISE EXCEPTION 'remark_required';
  END IF;

  UPDATE public.section_timetables
  SET
    status = v_next,
    hod_id = v_uid,
    hod_remark = v_remark,
    decided_at = v_now,
    updated_at = v_now
  WHERE id = v_tt.id;

  PERFORM public.notify(
    v_tt.faculty_id,
    'timetable_decision',
    'Timetable ' || v_next || ' · ' || v_tt.class_label,
    CASE
      WHEN p_approve THEN 'Your timetable for ' || v_tt.class_label || ' has been approved by HOD and published to students.'
      ELSE 'Your timetable for ' || v_tt.class_label || ' was declined: ' || v_remark
    END,
    '/faculty',
    v_tt.institution_id
  );

  IF p_approve THEN
    FOR v_stu IN
      SELECT DISTINCT e.student_id
      FROM public.enrollments e
      JOIN public.courses c ON c.id = e.course_id
      WHERE c.institution_id = v_tt.institution_id
        AND (v_tt.department_id IS NULL OR c.department_id = v_tt.department_id)
        AND (
          (
            trim(v_tt.section) <> ''
            AND lower(trim(c.section)) = lower(trim(v_tt.section))
            AND (trim(v_tt.semester) = '' OR lower(trim(c.semester)) = lower(trim(v_tt.semester)))
          )
          OR EXISTS (
            SELECT 1 FROM jsonb_each(v_tt.entries) AS slot(k, v)
            WHERE v->>'courseId' = c.id::text
          )
        )
    LOOP
      PERFORM public.notify(
        v_stu.student_id,
        'timetable_published',
        'Current-sem timetable updated · ' || v_tt.class_label,
        'Your HOD-approved class timetable for ' || v_tt.class_label || ' is now available on your Home page.',
        '/student',
        v_tt.institution_id
      );
    END LOOP;
  END IF;

  PERFORM public.audit(
    'decide_staff_timetable',
    'section_timetable',
    v_tt.id::text,
    jsonb_build_object('approved', p_approve, 'remark', v_remark, 'class_label', v_tt.class_label),
    v_tt.institution_id
  );
END;
$$;

-- Student fetches HOD-approved timetables matching their enrolled sections
CREATE OR REPLACE FUNCTION public.student_approved_timetables()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT COALESCE(jsonb_agg(item ORDER BY item_updated DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      st.updated_at AS item_updated,
      jsonb_build_object(
        'id', st.id,
        'institution_id', st.institution_id,
        'department_id', st.department_id,
        'faculty_id', st.faculty_id,
        'faculty_name', COALESCE(fp.full_name, ''),
        'class_label', st.class_label,
        'semester', st.semester,
        'section', st.section,
        'period_count', st.period_count,
        'periods', st.periods,
        'entries', st.entries,
        'status', st.status,
        'hod_remark', st.hod_remark,
        'submitted_at', st.submitted_at,
        'decided_at', st.decided_at,
        'updated_at', st.updated_at
      ) AS item
    FROM public.section_timetables st
    JOIN public.profiles fp ON fp.id = st.faculty_id
    WHERE st.status = 'approved'
      AND EXISTS (
        SELECT 1
        FROM public.enrollments e
        JOIN public.courses c ON c.id = e.course_id
        WHERE e.student_id = v_uid
          AND c.institution_id = st.institution_id
          AND (st.department_id IS NULL OR c.department_id = st.department_id)
          AND (
            (
              trim(st.section) <> ''
              AND lower(trim(c.section)) = lower(trim(st.section))
              AND (trim(st.semester) = '' OR lower(trim(c.semester)) = lower(trim(st.semester)))
            )
            OR EXISTS (
              SELECT 1 FROM jsonb_each(st.entries) AS slot(k, v)
              WHERE v->>'courseId' = c.id::text
            )
          )
      )
  ) q;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_staff_timetable(text, text, text, uuid, integer, jsonb, jsonb, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hod_pending_timetables() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.decide_staff_timetable(uuid, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.student_approved_timetables() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.submit_staff_timetable(text, text, text, uuid, integer, jsonb, jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hod_pending_timetables() TO authenticated;
GRANT EXECUTE ON FUNCTION public.decide_staff_timetable(uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_approved_timetables() TO authenticated;
