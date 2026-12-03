-- Phase 4: Atomic rate limiting for run-code (all contexts) and atomic
-- instant-test question submission + final_score recomputation.

CREATE TABLE IF NOT EXISTS public.run_code_rate_limits (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  window_bucket bigint NOT NULL,
  hits integer NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, window_bucket)
);

ALTER TABLE public.run_code_rate_limits ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.run_code_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.check_run_code_rate_limit(
  p_user_id uuid,
  p_limit integer DEFAULT 20,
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
  INSERT INTO public.run_code_rate_limits (user_id, window_bucket, hits)
  VALUES (p_user_id, v_bucket, 1)
  ON CONFLICT (user_id, window_bucket)
  DO UPDATE SET hits = public.run_code_rate_limits.hits + 1
  RETURNING hits INTO v_hits;

  DELETE FROM public.run_code_rate_limits WHERE window_bucket < v_bucket - 5;

  RETURN v_hits <= greatest(1, p_limit);
END;
$$;

REVOKE ALL ON FUNCTION public.check_run_code_rate_limit(uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_run_code_rate_limit(uuid, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.record_instant_question_submission(
  p_attempt_id uuid,
  p_question_id text,
  p_answer jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_answers jsonb;
  v_coding numeric(6,2);
  v_eff_coding numeric(6,2);
  v_final numeric(6,2);
BEGIN
  SELECT * INTO v_attempt
  FROM public.instant_test_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_attempt.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'already_submitted';
  END IF;

  v_answers := jsonb_set(
    coalesce(v_attempt.answers, '{}'::jsonb),
    ARRAY[p_question_id],
    coalesce(p_answer, '{}'::jsonb),
    true
  );

  SELECT round(coalesce(sum(coalesce((val->>'marks_awarded')::numeric, 0)), 0), 2)
  INTO v_coding
  FROM jsonb_each(v_answers) AS t(k, val);

  v_eff_coding := CASE
    WHEN v_attempt.coding_override_score IS NOT NULL
      THEN least(v_coding, v_attempt.coding_override_score)
    ELSE v_coding
  END;

  v_final := round(
    coalesce(v_attempt.pretest_score, 0) + v_eff_coding + coalesce(v_attempt.viva_score, 0),
    2
  );

  UPDATE public.instant_test_attempts
  SET
    answers = v_answers,
    coding_score = v_coding,
    total_score = v_final,
    final_score = v_final
  WHERE id = p_attempt_id;

  RETURN jsonb_build_object(
    'coding_score', v_coding,
    'final_score', v_final
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_instant_question_submission(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_instant_question_submission(uuid, text, jsonb) TO service_role;
