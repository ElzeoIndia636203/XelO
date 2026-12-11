-- 0142_assignments_classtest_evaluator.sql
-- Adds Class Test mode (with in-class activation), Assignment PDF/Word question papers,
-- Late submission acceptance + tracking, and 80/20 Online Evaluator annotations + auto score release.

DO $$
DECLARE
  v_con text;
BEGIN
  SELECT c.conname INTO v_con
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'pdf_assignments'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%kind%';

  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.pdf_assignments DROP CONSTRAINT %I', v_con);
  END IF;
END $$;

ALTER TABLE public.pdf_assignments
  ADD CONSTRAINT pdf_assignments_kind_check
  CHECK (kind IN ('assignment', 'class_test', 'assessment'));

ALTER TABLE public.pdf_assignments
  ADD COLUMN IF NOT EXISTS allow_late_submission boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS question_file_path text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS question_file_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS class_test_active boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS class_test_activated_at timestamptz,
  ADD COLUMN IF NOT EXISTS scores_released boolean NOT NULL DEFAULT true;

ALTER TABLE public.pdf_assignment_submissions
  ADD COLUMN IF NOT EXISTS is_late boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS annotations jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Toggle live Class Test submission window in the classroom
CREATE OR REPLACE FUNCTION public.toggle_class_test_active(
  p_assignment_id uuid,
  p_active boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_assign public.pdf_assignments%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_assign
  FROM public.pdf_assignments
  WHERE id = p_assignment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_faculty(v_assign.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_assign.kind <> 'class_test' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  UPDATE public.pdf_assignments
  SET
    class_test_active = p_active,
    class_test_activated_at = CASE
      WHEN p_active THEN coalesce(class_test_activated_at, v_now)
      ELSE class_test_activated_at
    END
  WHERE id = p_assignment_id;

  PERFORM public.audit(
    'toggle_class_test_active',
    'pdf_assignment',
    p_assignment_id::text,
    jsonb_build_object('active', p_active, 'course_id', v_assign.course_id),
    v_assign.institution_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.toggle_class_test_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_class_test_active(uuid, boolean) TO authenticated;

-- Student PDF submission with server-side Class Test activation and Late Submission enforcement
CREATE OR REPLACE FUNCTION public.submit_pdf_assignment_script(
  p_assignment_id uuid,
  p_storage_path text,
  p_file_name text,
  p_extracted_text text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_assign public.pdf_assignments%ROWTYPE;
  v_existing public.pdf_assignment_submissions%ROWTYPE;
  v_student uuid := public.me();
  v_now timestamptz := now();
  v_is_late boolean := false;
  v_sub_id uuid;
BEGIN
  IF v_student IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_assign
  FROM public.pdf_assignments
  WHERE id = p_assignment_id;

  IF NOT FOUND OR v_assign.active = false THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_student(v_assign.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_assign.kind = 'class_test' AND v_assign.class_test_active = false THEN
    RAISE EXCEPTION 'test_not_active';
  END IF;

  IF v_assign.due_at IS NOT NULL AND v_now > v_assign.due_at THEN
    IF v_assign.allow_late_submission = false THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    v_is_late := true;
  END IF;

  SELECT * INTO v_existing
  FROM public.pdf_assignment_submissions
  WHERE assignment_id = p_assignment_id
    AND student_id = v_student;

  IF FOUND AND v_existing.evaluated_at IS NOT NULL THEN
    RAISE EXCEPTION 'not_editable';
  END IF;

  INSERT INTO public.pdf_assignment_submissions (
    assignment_id,
    course_id,
    student_id,
    storage_path,
    file_name,
    extracted_text,
    is_late,
    submitted_at
  )
  VALUES (
    p_assignment_id,
    v_assign.course_id,
    v_student,
    trim(coalesce(p_storage_path, '')),
    trim(coalesce(p_file_name, '')),
    left(coalesce(p_extracted_text, ''), 12000),
    v_is_late,
    v_now
  )
  ON CONFLICT (assignment_id, student_id) DO UPDATE
  SET
    storage_path = EXCLUDED.storage_path,
    file_name = EXCLUDED.file_name,
    extracted_text = EXCLUDED.extracted_text,
    is_late = EXCLUDED.is_late,
    submitted_at = EXCLUDED.submitted_at
  RETURNING id INTO v_sub_id;

  PERFORM public.audit(
    'submit_pdf_assignment',
    'pdf_assignment_submission',
    v_sub_id::text,
    jsonb_build_object(
      'assignment_id', p_assignment_id,
      'kind', v_assign.kind,
      'is_late', v_is_late
    ),
    v_assign.institution_id
  );

  RETURN v_sub_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_pdf_assignment_script(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_pdf_assignment_script(uuid, text, text, text) TO authenticated;

-- Faculty Online Evaluator submission: saves Q-wise marks, annotations, feedback, evaluated_at, and notifies student
CREATE OR REPLACE FUNCTION public.save_online_evaluation(
  p_submission_id uuid,
  p_question_marks jsonb,
  p_total_awarded numeric,
  p_feedback text DEFAULT '',
  p_annotations jsonb DEFAULT '[]'::jsonb
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.pdf_assignment_submissions%ROWTYPE;
  v_assign public.pdf_assignments%ROWTYPE;
  v_actor uuid := public.me();
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_sub
  FROM public.pdf_assignment_submissions
  WHERE id = p_submission_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT * INTO v_assign
  FROM public.pdf_assignments
  WHERE id = v_sub.assignment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_faculty(v_sub.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.pdf_assignment_submissions
  SET
    question_marks = coalesce(p_question_marks, '{}'::jsonb),
    total_awarded = CASE
      WHEN v_assign.graded THEN greatest(0, coalesce(p_total_awarded, 0))
      ELSE 0
    END,
    feedback = trim(coalesce(p_feedback, '')),
    annotations = coalesce(p_annotations, '[]'::jsonb),
    evaluated_at = v_now,
    evaluated_by = v_actor
  WHERE id = p_submission_id;

  UPDATE public.pdf_assignments
  SET scores_released = true
  WHERE id = v_assign.id AND scores_released = false;

  PERFORM public.audit(
    'evaluate_pdf_assignment',
    'pdf_assignment_submission',
    p_submission_id::text,
    jsonb_build_object(
      'assignment_id', v_assign.id,
      'student_id', v_sub.student_id,
      'graded', v_assign.graded,
      'total_awarded', CASE WHEN v_assign.graded THEN greatest(0, coalesce(p_total_awarded, 0)) ELSE 0 END
    ),
    v_assign.institution_id
  );

  PERFORM public.notify(
    v_sub.student_id,
    'assignment_evaluated',
    v_assign.title || ' evaluated',
    CASE
      WHEN v_assign.graded THEN
        'Score released: ' || greatest(0, coalesce(p_total_awarded, 0))::text || ' / ' || v_assign.total_marks::text
      ELSE
        'Your submission has been reviewed by faculty.'
    END,
    '/app/student/courses/' || v_sub.course_id::text || '/classroom',
    v_assign.institution_id
  );

  RETURN v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.save_online_evaluation(uuid, jsonb, numeric, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_online_evaluation(uuid, jsonb, numeric, text, jsonb) TO authenticated;
