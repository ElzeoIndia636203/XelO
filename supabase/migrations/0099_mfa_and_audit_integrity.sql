-- Phase 6: Staff TOTP MFA enforcement (gradual rollout via app_security_config)
-- and audit_log integrity hardening.

CREATE TABLE IF NOT EXISTS public.app_security_config (
  key text PRIMARY KEY,
  value text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.app_security_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_security_config FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.app_security_config TO service_role;

INSERT INTO public.app_security_config (key, value)
VALUES ('mfa_required_roles', '')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.require_aal2()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_raw_roles text;
  v_req_roles text[];
  v_user_roles public.user_role[];
  v_needs_mfa boolean := false;
  v_aal text;
  v_claims_raw text;
BEGIN
  IF auth.role() = 'service_role' THEN
    RETURN;
  END IF;

  SELECT value INTO v_raw_roles
  FROM public.app_security_config
  WHERE key = 'mfa_required_roles';

  v_raw_roles := trim(coalesce(v_raw_roles, ''));
  IF v_raw_roles = '' THEN
    RETURN;
  END IF;

  SELECT ARRAY(
    SELECT lower(trim(x))
    FROM unnest(string_to_array(v_raw_roles, ',')) AS x
    WHERE trim(x) <> ''
  ) INTO v_req_roles;

  IF cardinality(v_req_roles) = 0 THEN
    RETURN;
  END IF;

  v_user_roles := public.effective_roles(auth.uid());
  SELECT EXISTS (
    SELECT 1
    FROM unnest(v_user_roles) AS r
    WHERE r::text = ANY(v_req_roles)
  ) INTO v_needs_mfa;

  IF NOT v_needs_mfa THEN
    RETURN;
  END IF;

  v_claims_raw := nullif(current_setting('request.jwt.claims', true), '');
  v_aal := coalesce(
    nullif(current_setting('request.jwt.claim.aal', true), ''),
    CASE WHEN v_claims_raw IS NOT NULL THEN v_claims_raw::jsonb->>'aal' ELSE NULL END,
    'aal1'
  );

  IF v_aal <> 'aal2' THEN
    RAISE EXCEPTION 'mfa_required';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.require_aal2() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.require_aal2() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_mfa_required_roles(p_roles text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean text := trim(coalesce(p_roles, ''));
BEGIN
  IF NOT is_super_admin() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  PERFORM public.require_aal2();

  INSERT INTO public.app_security_config (key, value, updated_at)
  VALUES ('mfa_required_roles', v_clean, now())
  ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = now();

  PERFORM public.audit(
    'mfa_policy_updated',
    'security_config',
    'mfa_required_roles',
    jsonb_build_object('roles', v_clean),
    NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_mfa_required_roles(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_mfa_required_roles(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.audit_client_event(
  p_action text,
  p_object_type text DEFAULT 'security',
  p_object_id text DEFAULT '',
  p_detail jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_act text := trim(coalesce(p_action, ''));
  v_role public.user_role := my_role();
  v_inst uuid := my_institution();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_act IN ('mfa_enrolled', 'mfa_unenrolled') THEN
    PERFORM public.audit(v_act, coalesce(nullif(trim(p_object_type), ''), 'mfa'), coalesce(p_object_id, v_uid::text), coalesce(p_detail, '{}'::jsonb), v_inst);
    RETURN;
  END IF;

  IF v_act = 'report_exported' AND v_role IN ('super_admin', 'vc', 'coe', 'dean', 'hod', 'faculty') THEN
    PERFORM public.audit(v_act, coalesce(nullif(trim(p_object_type), ''), 'report'), coalesce(p_object_id, ''), coalesce(p_detail, '{}'::jsonb), v_inst);
    RETURN;
  END IF;

  RAISE EXCEPTION 'forbidden';
END;
$$;

REVOKE ALL ON FUNCTION public.audit_client_event(text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_client_event(text, text, text, jsonb) TO authenticated, service_role;

-- Enforce require_aal2() on sensitive RPCs
CREATE OR REPLACE FUNCTION public.admin_set_active(p_user_id uuid, p_active boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prof public.profiles%ROWTYPE;
BEGIN
  IF NOT is_super_admin() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  PERFORM public.require_aal2();
  IF p_user_id = auth.uid() AND NOT p_active THEN
    RAISE EXCEPTION 'cannot_deactivate_self';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT p_active THEN
    PERFORM public.assert_can_modify_super_admin_target(auth.uid(), v_prof.email);
  END IF;

  UPDATE public.profiles SET active = p_active WHERE id = p_user_id;

  PERFORM public.audit(
    CASE WHEN p_active THEN 'enable_user' ELSE 'disable_user' END,
    'profile',
    p_user_id::text,
    jsonb_build_object('email', v_prof.email, 'active', p_active),
    v_prof.institution_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_assign_roles(
  p_user_id uuid,
  p_roles user_role[],
  p_institution_id uuid DEFAULT NULL,
  p_school_id uuid DEFAULT NULL,
  p_department_id uuid DEFAULT NULL,
  p_hod_department_id uuid DEFAULT NULL,
  p_dean_school_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prof public.profiles%ROWTYPE;
  v_clean user_role[];
  v_primary user_role;
  v_inst uuid;
  v_school uuid;
  v_dept uuid;
  v_hod_dept uuid;
  v_dean_school uuid;
BEGIN
  IF NOT is_super_admin() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  PERFORM public.require_aal2();

  SELECT ARRAY(
    SELECT DISTINCT r
    FROM unnest(COALESCE(p_roles, '{}'::user_role[])) AS r
  ) INTO v_clean;

  IF cardinality(v_clean) = 0 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_prof.role = 'super_admin' AND NOT ('super_admin' = ANY(v_clean)) THEN
    PERFORM public.assert_can_modify_super_admin_target(auth.uid(), v_prof.email);
  END IF;

  v_inst := COALESCE(p_institution_id, v_prof.institution_id);

  IF 'hod' = ANY(v_clean) THEN
    v_hod_dept := COALESCE(p_hod_department_id, p_department_id, v_prof.hod_department_id, v_prof.department_id);
    IF v_hod_dept IS NULL THEN
      RAISE EXCEPTION 'department_required';
    END IF;
    IF v_inst IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.departments d WHERE d.id = v_hod_dept AND d.institution_id = v_inst
    ) THEN
      RAISE EXCEPTION 'invalid_scope';
    END IF;
  ELSE
    v_hod_dept := NULL;
  END IF;

  IF 'dean' = ANY(v_clean) THEN
    v_dean_school := COALESCE(p_dean_school_id, p_school_id, v_prof.dean_school_id, v_prof.school_id);
    IF v_dean_school IS NULL THEN
      RAISE EXCEPTION 'school_required';
    END IF;
    IF v_inst IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.schools s WHERE s.id = v_dean_school AND s.institution_id = v_inst
    ) THEN
      RAISE EXCEPTION 'invalid_scope';
    END IF;
  ELSE
    v_dean_school := NULL;
  END IF;

  v_dept := COALESCE(p_department_id, v_prof.department_id, v_hod_dept);
  v_school := COALESCE(p_school_id, v_prof.school_id, v_dean_school);

  IF v_school IS NULL AND v_dept IS NOT NULL THEN
    SELECT d.school_id INTO v_school FROM public.departments d WHERE d.id = v_dept;
  END IF;

  v_primary := CASE
    WHEN 'super_admin' = ANY(v_clean) THEN 'super_admin'::user_role
    WHEN 'vc' = ANY(v_clean) THEN 'vc'::user_role
    WHEN 'coe' = ANY(v_clean) THEN 'coe'::user_role
    WHEN 'dean' = ANY(v_clean) THEN 'dean'::user_role
    WHEN 'hod' = ANY(v_clean) THEN 'hod'::user_role
    WHEN 'faculty' = ANY(v_clean) THEN 'faculty'::user_role
    ELSE 'student'::user_role
  END;

  UPDATE public.profiles
  SET role = v_primary,
      roles = v_clean,
      institution_id = v_inst,
      school_id = v_school,
      department_id = v_dept,
      hod_department_id = v_hod_dept,
      dean_school_id = v_dean_school
  WHERE id = p_user_id;

  UPDATE public.departments
  SET hod_id = NULL
  WHERE hod_id = p_user_id
    AND (v_hod_dept IS NULL OR id <> v_hod_dept);

  IF v_hod_dept IS NOT NULL THEN
    UPDATE public.departments
    SET hod_id = p_user_id
    WHERE id = v_hod_dept;
  END IF;

  UPDATE public.schools
  SET dean_id = NULL
  WHERE dean_id = p_user_id
    AND (v_dean_school IS NULL OR id <> v_dean_school);

  IF v_dean_school IS NOT NULL THEN
    UPDATE public.schools
    SET dean_id = p_user_id
    WHERE id = v_dean_school;
  END IF;

  PERFORM public.audit(
    'assign_roles',
    'profile',
    p_user_id::text,
    jsonb_build_object(
      'email', v_prof.email,
      'primary_role', v_primary::text,
      'roles', v_clean,
      'department_id', v_dept,
      'hod_department_id', v_hod_dept,
      'dean_school_id', v_dean_school
    ),
    v_inst
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_min_attendance(p_pct integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_inst uuid := my_institution();
BEGIN
  IF my_role() NOT IN ('coe', 'vc') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  PERFORM public.require_aal2();
  IF p_pct < 0 OR p_pct > 100 THEN
    RAISE EXCEPTION 'invalid_pct';
  END IF;
  UPDATE institutions SET min_attendance_pct = p_pct
   WHERE id = v_inst;
  PERFORM public.audit(
    'set_min_attendance',
    'institution',
    v_inst::text,
    jsonb_build_object('pct', p_pct),
    v_inst
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_assessment(
  p_assessment_id uuid,
  p_approve boolean,
  p_remark text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_a assessments%ROWTYPE;
  v_c courses%ROWTYPE;
  v_remark text := nullif(trim(coalesce(p_remark, '')), '');
  v_hash text;
BEGIN
  SELECT * INTO v_a FROM assessments WHERE id = p_assessment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  SELECT * INTO v_c FROM courses WHERE id = v_a.course_id;
  IF my_role() <> 'hod'
     OR v_c.institution_id <> my_institution()
     OR v_c.department_id <> my_department()
     OR v_c.faculty_id = auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  PERFORM public.require_aal2();

  IF v_a.stage <> 'hod_pending' OR v_a.hod_status <> 'sent' THEN
    RAISE EXCEPTION 'not_pending';
  END IF;

  IF NOT p_approve AND v_remark IS NULL THEN
    RAISE EXCEPTION 'remark_required';
  END IF;

  v_hash := md5(coalesce((
    SELECT string_agg(question_id::text, ',' ORDER BY question_id)
      FROM assessment_questions
     WHERE assessment_id = p_assessment_id AND approved = true
  ), ''));

  INSERT INTO approvals (institution_id, object_type, object_id, approver_id, decision, remark, content_hash)
  VALUES (
    v_a.institution_id,
    'assessment',
    p_assessment_id,
    auth.uid(),
    CASE WHEN p_approve THEN 'approved'::approval_decision ELSE 'declined'::approval_decision END,
    v_remark,
    v_hash
  );

  IF p_approve THEN
    UPDATE assessments
       SET stage = 'scheduled',
           hod_status = 'approved',
           hod_remark = v_remark
     WHERE id = p_assessment_id;
  ELSE
    UPDATE assessments
       SET stage = 'generate',
           hod_status = 'declined',
           hod_remark = v_remark
     WHERE id = p_assessment_id;
  END IF;

  PERFORM public.notify(
    v_c.faculty_id,
    CASE WHEN p_approve THEN 'endsem_approved' ELSE 'endsem_declined' END,
    'End-sem set ' || CASE WHEN p_approve THEN 'approved' ELSE 'returned' END || ': ' || v_c.code,
    coalesce(v_remark, 'Approved by HOD.'),
    '/faculty/c/' || v_c.id::text || '/assessments',
    v_c.institution_id
  );

  PERFORM public.audit(
    CASE WHEN p_approve THEN 'approve_assessment' ELSE 'decline_assessment' END,
    'assessment',
    p_assessment_id::text,
    jsonb_build_object('remark', v_remark, 'hash', v_hash),
    v_a.institution_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.schedule_assessment(
  p_assessment_id uuid,
  p_at timestamptz,
  p_room text
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_a assessments%ROWTYPE;
  v_c courses%ROWTYPE;
  v_stu record;
BEGIN
  SELECT * INTO v_a FROM assessments WHERE id = p_assessment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF NOT is_course_faculty(v_a.course_id) THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM public.require_aal2();
  IF v_a.hod_status <> 'approved' OR v_a.stage NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'not_approved';
  END IF;
  IF p_at IS NULL OR length(trim(coalesce(p_room, ''))) = 0 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  UPDATE assessments
     SET scheduled_at = p_at,
         room = trim(p_room)
   WHERE id = p_assessment_id;

  SELECT * INTO v_c FROM courses WHERE id = v_a.course_id;

  FOR v_stu IN
    SELECT e.student_id FROM enrollments e
     WHERE e.course_id = v_a.course_id AND e.batch_id = v_a.batch_id
  LOOP
    PERFORM public.notify(
      v_stu.student_id,
      'endsem_scheduled',
      'End-sem scheduled: ' || v_c.code,
      'Room ' || trim(p_room) || ' on ' || to_char(p_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI'),
      '/student/endsem',
      v_a.institution_id
    );
  END LOOP;

  PERFORM public.audit(
    'schedule_assessment',
    'assessment',
    p_assessment_id::text,
    jsonb_build_object('scheduled_at', p_at, 'room', trim(p_room)),
    v_a.institution_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_final_marks(
  p_course_id uuid,
  p_approve boolean,
  p_remark text DEFAULT NULL
)
RETURNS final_marks_status
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co public.courses%ROWTYPE;
  v_role user_role := my_role();
  v_remark text := nullif(trim(coalesce(p_remark, '')), '');
  v_next final_marks_status;
  v_hash text;
  v_payload jsonb;
  v_coe RECORD;
  v_hod RECORD;
  v_stu RECORD;
BEGIN
  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_co.institution_id <> my_institution() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  PERFORM public.require_aal2();

  IF v_co.final_status = 'sent' THEN
    IF v_role <> 'hod' OR v_co.department_id <> my_department() OR v_co.faculty_id = auth.uid() THEN
      RAISE EXCEPTION 'forbidden';
    END IF;
    IF NOT p_approve AND v_remark IS NULL THEN
      RAISE EXCEPTION 'remark_required';
    END IF;
    v_next := CASE WHEN p_approve THEN 'hod_approved'::final_marks_status ELSE 'returned'::final_marks_status END;
  ELSIF v_co.final_status = 'hod_approved' THEN
    IF v_role <> 'coe' THEN
      RAISE EXCEPTION 'forbidden';
    END IF;
    IF NOT p_approve AND v_remark IS NULL THEN
      RAISE EXCEPTION 'remark_required';
    END IF;
    v_next := CASE WHEN p_approve THEN 'coe_accepted'::final_marks_status ELSE 'returned'::final_marks_status END;
  ELSE
    RAISE EXCEPTION 'not_pending';
  END IF;

  SELECT jsonb_build_object(
    'course_id', v_co.id,
    'rubric', v_co.rubric,
    'attendance', coalesce((
      SELECT jsonb_agg(jsonb_build_object('s', a.student_id, 'st', a.state) ORDER BY a.student_id, a.at)
      FROM public.attendance a
      JOIN public.session_runs sr ON sr.id = a.session_run_id
      JOIN public.sessions s ON s.id = sr.session_id
      WHERE s.course_id = p_course_id
    ), '[]'::jsonb),
    'viva', coalesce((
      SELECT jsonb_agg(jsonb_build_object('s', v.student_id, 'sess', v.session_id, 'm', v.marks) ORDER BY v.student_id, v.session_id)
      FROM public.viva v
      JOIN public.sessions s ON s.id = v.session_id
      WHERE s.course_id = p_course_id
    ), '[]'::jsonb),
    'attempts', coalesce((
      SELECT jsonb_agg(jsonb_build_object('s', ta.student_id, 'b', ta.bank, 'sc', ta.score) ORDER BY ta.student_id, ta.session_id, ta.bank)
      FROM public.test_attempts ta
      JOIN public.sessions s ON s.id = ta.session_id
      WHERE s.course_id = p_course_id
    ), '[]'::jsonb)
  ) INTO v_payload;

  v_hash := encode(sha256(convert_to(v_payload::text, 'UTF8')), 'hex');

  UPDATE public.courses
  SET final_status = v_next
  WHERE id = p_course_id;

  INSERT INTO public.approvals (
    institution_id, object_type, object_id, approver_id, decision, remark, content_hash
  )
  VALUES (
    v_co.institution_id,
    'final_marks',
    p_course_id,
    auth.uid(),
    CASE WHEN p_approve THEN 'approved'::approval_decision ELSE 'returned'::approval_decision END,
    v_remark,
    v_hash
  );

  PERFORM public.notify(
    v_co.faculty_id,
    'final_marks_decision',
    CASE
      WHEN v_next = 'hod_approved' THEN 'Final marks approved by HOD: ' || v_co.code
      WHEN v_next = 'coe_accepted' THEN 'Final marks accepted by CoE: ' || v_co.code
      ELSE 'Final marks returned: ' || v_co.code
    END,
    COALESCE(v_remark, 'Status updated to ' || v_next::text),
    '/faculty/c/' || p_course_id::text || '/reports',
    v_co.institution_id
  );

  IF v_next = 'hod_approved' THEN
    FOR v_coe IN
      SELECT p.id FROM public.profiles p
      WHERE p.institution_id = v_co.institution_id AND p.role = 'coe' AND p.active = true
    LOOP
      PERFORM public.notify(
        v_coe.id,
        'final_marks_coe',
        'HOD-approved marks ready: ' || v_co.code,
        v_co.title || ' approved by HOD and ready for CoE acceptance.',
        '/oversight?tab=internals',
        v_co.institution_id
      );
    END LOOP;
  ELSIF v_next = 'coe_accepted' THEN
    FOR v_stu IN
      SELECT DISTINCT e.student_id
      FROM public.enrollments e
      JOIN public.batches b ON b.id = e.batch_id
      WHERE b.course_id = p_course_id
    LOOP
      PERFORM public.notify(
        v_stu.student_id,
        'final_marks_published',
        'Final lab marks published: ' || v_co.code,
        v_co.title || ' final internal lab marks have been accepted by CoE.',
        '/student/c/' || p_course_id::text || '/lab-file',
        v_co.institution_id
      );
    END LOOP;
  ELSIF v_next = 'returned' AND v_role = 'coe' THEN
    FOR v_hod IN
      SELECT p.id FROM public.profiles p
      WHERE p.institution_id = v_co.institution_id AND p.department_id = v_co.department_id AND p.role = 'hod' AND p.active = true
    LOOP
      PERFORM public.notify(
        v_hod.id,
        'final_marks_decision',
        'CoE returned final marks: ' || v_co.code,
        v_remark,
        '/hod?tab=marks',
        v_co.institution_id
      );
    END LOOP;
  END IF;

  PERFORM public.audit(
    CASE
      WHEN v_next = 'hod_approved' THEN 'hod_approve_final_marks'
      WHEN v_next = 'coe_accepted' THEN 'coe_accept_final_marks'
      ELSE 'return_final_marks'
    END,
    'course',
    p_course_id::text,
    jsonb_build_object('status', v_next::text, 'remark', v_remark, 'content_hash', v_hash),
    v_co.institution_id
  );

  RETURN v_next;
END;
$$;

REVOKE UPDATE, DELETE ON public.audit_log FROM PUBLIC, anon, authenticated;
