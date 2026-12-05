-- =============================================================
-- 0111 Course Marking Scheme & Session Plan HOD Approval
-- =============================================================

ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS marking_scheme jsonb NOT NULL DEFAULT '{
    "internal_marks": 50,
    "co_rubric": [],
    "model_marks": 10,
    "lab_internals_marks": 10,
    "endsem_test_marks": 20,
    "endsem_viva_marks": 10
  }'::jsonb,
  ADD COLUMN IF NOT EXISTS session_plan_schedule jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS session_plan_status plan_approval_status NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS session_plan_remark text;

-- Update guard_courses to also protect session_plan_status and session_plan_remark
CREATE OR REPLACE FUNCTION guard_courses()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT is_api_user() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.plan_status <> 'draft'
       OR NEW.final_status <> 'none'
       OR NEW.plan_remark IS NOT NULL
       OR NEW.session_plan_status <> 'draft'
       OR NEW.session_plan_remark IS NOT NULL THEN
      RAISE EXCEPTION 'forbidden';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.plan_status IS DISTINCT FROM OLD.plan_status
       OR NEW.final_status IS DISTINCT FROM OLD.final_status
       OR NEW.plan_remark IS DISTINCT FROM OLD.plan_remark
       OR NEW.session_plan_status IS DISTINCT FROM OLD.session_plan_status
       OR NEW.session_plan_remark IS DISTINCT FROM OLD.session_plan_remark
       OR NEW.faculty_id IS DISTINCT FROM OLD.faculty_id
       OR NEW.institution_id IS DISTINCT FROM OLD.institution_id
       OR NEW.department_id IS DISTINCT FROM OLD.department_id THEN
      RAISE EXCEPTION 'forbidden';
    END IF;

    IF OLD.plan_status IN ('sent', 'approved') THEN
      RAISE EXCEPTION 'plan_locked';
    END IF;

    IF OLD.plan_status = 'declined' THEN
      NEW.plan_status := 'draft';
      NEW.plan_remark := NULL;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

-- Faculty saves session_plan_schedule (FA windows/dates, Model date, End-sem date) and sends to HOD
CREATE OR REPLACE FUNCTION send_session_plan(
  p_course_id uuid,
  p_schedule jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co public.courses%ROWTYPE;
  v_hod uuid;
BEGIN
  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_co.faculty_id <> auth.uid() AND NOT public.has_role('super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_co.plan_status <> 'approved' THEN
    RAISE EXCEPTION 'course_plan_not_approved';
  END IF;

  IF v_co.session_plan_status NOT IN ('draft', 'declined') THEN
    RAISE EXCEPTION 'already_sent_or_approved';
  END IF;

  UPDATE public.courses
  SET session_plan_schedule = coalesce(p_schedule, '{}'::jsonb),
      session_plan_status = 'sent',
      session_plan_remark = NULL
  WHERE id = p_course_id;

  PERFORM public.audit(
    'session_plan_sent',
    'course',
    p_course_id::text,
    jsonb_build_object('code', v_co.code),
    v_co.institution_id
  );

  FOR v_hod IN
    SELECT id FROM public.profiles
    WHERE institution_id = v_co.institution_id
      AND active = true
      AND (
        id = ANY(v_co.approval_hod_ids)
        OR (role = 'hod' AND department_id = v_co.department_id)
      )
  LOOP
    PERFORM public.notify(
      v_hod,
      'Session plan awaiting approval: ' || v_co.code,
      v_co.title || ' session, FA, model and end-sem schedule is ready for review.',
      '/hod?tab=approvals',
      v_co.institution_id
    );
  END LOOP;
END;
$$;

-- HOD approves or declines the final session plan
CREATE OR REPLACE FUNCTION decide_session_plan(
  p_course_id uuid,
  p_approve boolean,
  p_remark text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co public.courses%ROWTYPE;
  v_remark text := nullif(trim(coalesce(p_remark, '')), '');
  v_payload jsonb;
  v_hash text;
BEGIN
  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.has_role('hod')
     OR v_co.institution_id <> public.my_institution()
     OR NOT (
       v_co.department_id = public.my_hod_department()
       OR auth.uid() = ANY(v_co.approval_hod_ids)
     )
     OR (v_co.faculty_id = auth.uid() AND NOT (auth.uid() = ANY(v_co.approval_hod_ids))) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_co.session_plan_status <> 'sent' THEN
    RAISE EXCEPTION 'not_pending';
  END IF;

  IF NOT p_approve AND v_remark IS NULL THEN
    RAISE EXCEPTION 'remark_required';
  END IF;

  UPDATE public.courses
  SET session_plan_status = CASE WHEN p_approve THEN 'approved'::plan_approval_status ELSE 'declined'::plan_approval_status END,
      session_plan_remark = CASE WHEN p_approve THEN NULL ELSE v_remark END
  WHERE id = p_course_id;

  v_payload := jsonb_build_object(
    'course_id', v_co.id,
    'code', v_co.code,
    'session_plan_schedule', v_co.session_plan_schedule
  );
  v_hash := encode(digest(v_payload::text, 'sha256'), 'hex');

  INSERT INTO public.approvals (institution_id, object_type, object_id, approver_id, decision, remark, content_hash)
  VALUES (
    v_co.institution_id,
    'session_plan',
    v_co.id,
    auth.uid(),
    CASE WHEN p_approve THEN 'approved'::approval_decision ELSE 'declined'::approval_decision END,
    v_remark,
    v_hash
  );

  PERFORM public.audit(
    CASE WHEN p_approve THEN 'session_plan_approved' ELSE 'session_plan_declined' END,
    'course',
    v_co.id::text,
    jsonb_build_object('remark', v_remark, 'hash', v_hash),
    v_co.institution_id
  );

  PERFORM public.notify(
    v_co.faculty_id,
    CASE WHEN p_approve THEN 'Session plan approved: ' || v_co.code ELSE 'Session plan declined: ' || v_co.code END,
    CASE WHEN p_approve THEN 'Your session, FA, model and end-sem schedule was approved by HOD.' ELSE 'HOD remark: ' || v_remark END,
    '/faculty/course/' || v_co.id || '/sessions',
    v_co.institution_id
  );
END;
$$;

-- Include Session plan approvals in hod_pending_approvals()
CREATE OR REPLACE FUNCTION hod_pending_approvals()
RETURNS TABLE (
  id text,
  kind text,
  course_code text,
  course_title text,
  what text,
  age_hours numeric,
  entity_id uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst uuid := public.my_institution();
  v_dept uuid := public.my_hod_department();
BEGIN
  IF NOT public.has_role('hod') AND NOT public.has_role('super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    'plan-' || c.id::text AS id,
    'Course plan'::text AS kind,
    c.code AS course_code,
    c.title AS course_title,
    'Awaiting HOD approval'::text AS what,
    1::numeric AS age_hours,
    c.id AS entity_id
  FROM public.courses c
  WHERE c.institution_id = v_inst
    AND c.plan_status = 'sent'
    AND (
      public.has_role('super_admin')
      OR c.department_id = v_dept
      OR auth.uid() = ANY(c.approval_hod_ids)
    )

  UNION ALL

  SELECT
    'session-plan-' || c.id::text AS id,
    'Session plan'::text AS kind,
    c.code AS course_code,
    c.title AS course_title,
    'FA, model & end-sem schedule awaiting HOD approval'::text AS what,
    1::numeric AS age_hours,
    c.id AS entity_id
  FROM public.courses c
  WHERE c.institution_id = v_inst
    AND c.session_plan_status = 'sent'
    AND (
      public.has_role('super_admin')
      OR c.department_id = v_dept
      OR auth.uid() = ANY(c.approval_hod_ids)
    )

  UNION ALL

  SELECT
    'final-' || c.id::text AS id,
    'Final marks'::text AS kind,
    c.code AS course_code,
    c.title AS course_title,
    'Awaiting HOD approval & CoE submission'::text AS what,
    1::numeric AS age_hours,
    c.id AS entity_id
  FROM public.courses c
  WHERE c.institution_id = v_inst
    AND c.final_status = 'sent'
    AND (
      public.has_role('super_admin')
      OR c.department_id = v_dept
      OR auth.uid() = ANY(c.approval_hod_ids)
    )

  UNION ALL

  SELECT
    'endsem-' || a.id::text AS id,
    'End-sem set'::text AS kind,
    c.code AS course_code,
    c.title AS course_title,
    '30-question end-sem set awaiting HOD approval'::text AS what,
    1::numeric AS age_hours,
    a.id AS entity_id
  FROM public.assessments a
  JOIN public.courses c ON c.id = a.course_id
  WHERE c.institution_id = v_inst
    AND a.hod_status = 'sent'
    AND (
      public.has_role('super_admin')
      OR c.department_id = v_dept
      OR auth.uid() = ANY(c.approval_hod_ids)
    );
END;
$$;

GRANT EXECUTE ON FUNCTION send_session_plan(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION decide_session_plan(uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION hod_pending_approvals() TO authenticated;
