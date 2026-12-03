-- Phase 4: Save pre-test MCQ draft for instant tests (rejected once submitted)

CREATE OR REPLACE FUNCTION public.student_save_instant_pretest_draft(
  p_attempt_id uuid,
  p_draft jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
BEGIN
  SELECT * INTO v_attempt
  FROM public.instant_test_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_attempt.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF v_attempt.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'already_submitted';
  END IF;
  IF COALESCE(v_attempt.pretest_answers, '{}'::jsonb) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'already_submitted';
  END IF;

  UPDATE public.instant_test_attempts
  SET pretest_draft = COALESCE(p_draft, '{}'::jsonb)
  WHERE id = p_attempt_id;

  RETURN jsonb_build_object('saved', true);
END;
$$;

REVOKE ALL ON FUNCTION public.student_save_instant_pretest_draft(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_save_instant_pretest_draft(uuid, jsonb) TO authenticated;
