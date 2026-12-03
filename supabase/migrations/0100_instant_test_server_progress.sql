-- Phase 1: Server-owned progress, per-question durations, lazy expiry, and atomic submissions

ALTER TABLE public.instant_test_attempts
  ADD COLUMN IF NOT EXISTS current_idx integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_idx integer[] NOT NULL DEFAULT '{}'::integer[],
  ADD COLUMN IF NOT EXISTS question_started_at jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS pretest_draft jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Validate 60s minimum per question at instant test creation
CREATE OR REPLACE FUNCTION public.validate_instant_test_durations()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF coalesce(NEW.total_duration_minutes, 0) < greatest(1, coalesce(NEW.question_count, 1)) THEN
    RAISE EXCEPTION 'duration_too_short_for_questions';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_instant_tests_validate_duration ON public.instant_tests;
CREATE TRIGGER trg_instant_tests_validate_duration
  BEFORE INSERT ON public.instant_tests
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_instant_test_durations();

-- Returns per-question durations in seconds; sum never exceeds total_duration_minutes * 60
CREATE OR REPLACE FUNCTION public.instant_question_durations(p_test_id uuid)
RETURNS integer[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t public.instant_tests%ROWTYPE;
  v_n integer;
  v_total_sec integer;
  v_per_q integer;
  v_out integer[] := '{}'::integer[];
  v_rem integer;
  v_d integer;
  i integer;
BEGIN
  SELECT * INTO v_t FROM public.instant_tests WHERE id = p_test_id;
  IF NOT FOUND THEN
    RETURN '{}'::integer[];
  END IF;

  v_n := greatest(1, coalesce(v_t.question_count, 1));
  v_total_sec := greatest(60, coalesce(v_t.total_duration_minutes, 60)) * 60;

  IF coalesce(v_t.same_duration_per_q, true) THEN
    v_per_q := greatest(1, floor(v_total_sec::numeric / v_n)::integer);
    FOR i IN 1..v_n LOOP
      v_out := array_append(v_out, v_per_q);
    END LOOP;
    RETURN v_out;
  END IF;

  v_rem := v_total_sec;
  FOR i IN 0..(v_n - 1) LOOP
    v_d := greatest(60, coalesce((v_t.question_durations ->> i)::integer, 1) * 60);
    IF v_d > v_rem THEN
      v_d := greatest(0, v_rem);
    END IF;
    v_out := array_append(v_out, v_d);
    v_rem := greatest(0, v_rem - v_d);
  END LOOP;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.instant_question_durations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.instant_question_durations(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.instant_attempt_progress_json(p_attempt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_durations integer[];
  v_n integer;
  v_total_deadline timestamptz;
  v_deadlines jsonb := '{}'::jsonb;
  v_q_start timestamptz;
  v_q_dl timestamptz;
  v_cur_dl timestamptz;
  v_rem_cur integer := 0;
  v_rem_tot integer := 0;
  i integer;
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RETURN '{}'::jsonb;
  END IF;

  v_durations := public.instant_question_durations(v_attempt.test_id);
  v_n := greatest(1, coalesce(array_length(v_attempt.assigned_question_ids, 1), array_length(v_durations, 1), 1));
  v_total_deadline := public.instant_test_deadline(p_attempt_id);

  FOR i IN 0..(v_n - 1) LOOP
    IF (v_attempt.question_started_at ? i::text) THEN
      v_q_start := (v_attempt.question_started_at ->> i::text)::timestamptz;
      v_q_dl := least(
        v_total_deadline,
        v_q_start + make_interval(secs => coalesce(v_durations[i + 1], 60))
      );
      v_deadlines := jsonb_set(v_deadlines, ARRAY[i::text], to_jsonb(v_q_dl), true);
      IF i = v_attempt.current_idx THEN
        v_cur_dl := v_q_dl;
      END IF;
    END IF;
  END LOOP;

  IF v_attempt.submitted_at IS NULL THEN
    v_rem_tot := greatest(0, floor(extract(epoch FROM (v_total_deadline - now())))::integer);
    IF v_cur_dl IS NOT NULL THEN
      v_rem_cur := greatest(0, floor(extract(epoch FROM (v_cur_dl - now())))::integer);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'current_idx', v_attempt.current_idx,
    'locked_idx', to_jsonb(coalesce(v_attempt.locked_idx, '{}'::integer[])),
    'question_started_at', coalesce(v_attempt.question_started_at, '{}'::jsonb),
    'question_durations', to_jsonb(v_durations),
    'deadlines', v_deadlines,
    'remaining_sec_current', v_rem_cur,
    'remaining_sec_total', v_rem_tot
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instant_attempt_progress_json(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.instant_attempt_progress_json(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.advance_expired_instant_questions(p_attempt_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_durations integer[];
  v_n integer;
  v_total_deadline timestamptz;
  v_idx integer;
  v_locked integer[];
  v_q_started jsonb;
  v_start_ts timestamptz;
  v_dl timestamptz;
  v_next integer;
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND OR v_attempt.submitted_at IS NOT NULL THEN
    RETURN;
  END IF;

  v_durations := public.instant_question_durations(v_attempt.test_id);
  v_n := greatest(1, coalesce(array_length(v_attempt.assigned_question_ids, 1), array_length(v_durations, 1), 1));
  v_total_deadline := public.instant_test_deadline(p_attempt_id);
  v_idx := least(greatest(0, v_attempt.current_idx), v_n - 1);
  v_locked := coalesce(v_attempt.locked_idx, '{}'::integer[]);
  v_q_started := coalesce(v_attempt.question_started_at, '{}'::jsonb);

  IF NOT (v_q_started ? v_idx::text) THEN
    v_q_started := jsonb_set(v_q_started, ARRAY[v_idx::text], to_jsonb(coalesce(v_attempt.started_at, now())), true);
  END IF;

  -- If total deadline has passed, lock remaining & close attempt
  IF now() >= v_total_deadline THEN
    FOR v_next IN 0..(v_n - 1) LOOP
      IF NOT (v_next = ANY(v_locked)) THEN
        v_locked := array_append(v_locked, v_next);
      END IF;
    END LOOP;
    UPDATE public.instant_test_attempts
    SET
      locked_idx = v_locked,
      question_started_at = v_q_started,
      submitted_at = v_total_deadline,
      ended_reason = coalesce(nullif(ended_reason, ''), 'time_expired')
    WHERE id = p_attempt_id;
    RETURN;
  END IF;

  LOOP
    EXIT WHEN v_idx >= v_n;
    v_start_ts := coalesce((v_q_started ->> v_idx::text)::timestamptz, now());
    v_dl := least(v_total_deadline, v_start_ts + make_interval(secs => coalesce(v_durations[v_idx + 1], 60)));

    EXIT WHEN now() < v_dl;

    IF NOT (v_idx = ANY(v_locked)) THEN
      v_locked := array_append(v_locked, v_idx);
    END IF;

    v_next := v_idx + 1;
    WHILE v_next < v_n AND (v_next = ANY(v_locked)) LOOP
      v_next := v_next + 1;
    END LOOP;

    IF v_next >= v_n THEN
      UPDATE public.instant_test_attempts
      SET
        current_idx = v_n - 1,
        locked_idx = v_locked,
        question_started_at = v_q_started,
        submitted_at = v_dl,
        ended_reason = coalesce(nullif(ended_reason, ''), 'time_expired')
      WHERE id = p_attempt_id;
      RETURN;
    END IF;

    v_idx := v_next;
    IF NOT (v_q_started ? v_idx::text) THEN
      v_q_started := jsonb_set(v_q_started, ARRAY[v_idx::text], to_jsonb(v_dl), true);
    END IF;
  END LOOP;

  UPDATE public.instant_test_attempts
  SET
    current_idx = v_idx,
    locked_idx = v_locked,
    question_started_at = v_q_started
  WHERE id = p_attempt_id;
END;
$$;

REVOKE ALL ON FUNCTION public.advance_expired_instant_questions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_expired_instant_questions(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.student_lock_instant_question(
  p_attempt_id uuid,
  p_idx integer,
  p_reason text DEFAULT 'manual'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_durations integer[];
  v_n integer;
  v_locked integer[];
  v_q_started jsonb;
  v_next integer;
  v_reason text := lower(trim(coalesce(p_reason, 'manual')));
  v_total_deadline timestamptz;
  v_dl timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  PERFORM public.advance_expired_instant_questions(p_attempt_id);

  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_attempt.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  v_durations := public.instant_question_durations(v_attempt.test_id);
  v_n := greatest(1, coalesce(array_length(v_attempt.assigned_question_ids, 1), array_length(v_durations, 1), 1));
  IF p_idx < 0 OR p_idx >= v_n THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  -- Idempotent no-op if already locked or already submitted
  IF p_idx = ANY(coalesce(v_attempt.locked_idx, '{}'::integer[])) OR v_attempt.submitted_at IS NOT NULL THEN
    RETURN public.instant_attempt_progress_json(p_attempt_id);
  END IF;

  IF p_idx <> v_attempt.current_idx THEN
    -- Allow locking an earlier unlocked question only if its timeout passed
    IF v_reason = 'timeout' AND (v_attempt.question_started_at ? p_idx::text) THEN
      v_total_deadline := public.instant_test_deadline(p_attempt_id);
      v_dl := least(
        v_total_deadline,
        (v_attempt.question_started_at ->> p_idx::text)::timestamptz + make_interval(secs => coalesce(v_durations[p_idx + 1], 60))
      );
      IF now() < v_dl THEN
        RAISE EXCEPTION 'cannot_skip_question';
      END IF;
    ELSE
      RAISE EXCEPTION 'cannot_skip_question';
    END IF;
  END IF;

  v_locked := array_append(coalesce(v_attempt.locked_idx, '{}'::integer[]), p_idx);
  v_q_started := coalesce(v_attempt.question_started_at, '{}'::jsonb);

  v_next := p_idx + 1;
  WHILE v_next < v_n AND (v_next = ANY(v_locked)) LOOP
    v_next := v_next + 1;
  END LOOP;

  IF v_next >= v_n THEN
    UPDATE public.instant_test_attempts
    SET
      locked_idx = v_locked,
      question_started_at = v_q_started,
      submitted_at = coalesce(submitted_at, now()),
      ended_reason = coalesce(nullif(ended_reason, ''), CASE WHEN v_reason = 'timeout' THEN 'time_expired' ELSE 'completed' END)
    WHERE id = p_attempt_id;
  ELSE
    IF NOT (v_q_started ? v_next::text) THEN
      v_q_started := jsonb_set(v_q_started, ARRAY[v_next::text], to_jsonb(now()), true);
    END IF;
    UPDATE public.instant_test_attempts
    SET
      current_idx = v_next,
      locked_idx = v_locked,
      question_started_at = v_q_started
    WHERE id = p_attempt_id;
  END IF;

  RETURN public.instant_attempt_progress_json(p_attempt_id);
END;
$$;

REVOKE ALL ON FUNCTION public.student_lock_instant_question(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_lock_instant_question(uuid, integer, text) TO authenticated, service_role;

-- Update student_get_instant_attempt to advance expired questions & return server_now, progress, pretest_draft, and safe proctor_config
CREATE OR REPLACE FUNCTION public.student_get_instant_attempt(p_attempt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_t public.instant_tests%ROWTYPE;
  v_att_status text;
  v_sanitized_qs jsonb := '[]'::jsonb;
  v_sanitized_pre jsonb := '[]'::jsonb;
  v_q jsonb;
  v_pq jsonb;
  v_assigned text[];
  v_qid text;
  v_deadline timestamptz;
  v_remaining integer;
  v_safe_proctor jsonb;
BEGIN
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_attempt.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_t FROM public.instant_tests WHERE id = v_attempt.test_id;

  SELECT attendance_status INTO v_att_status
  FROM public.instant_test_participants
  WHERE test_id = v_attempt.test_id
    AND student_id = v_attempt.student_id
  LIMIT 1;

  v_assigned := v_attempt.assigned_question_ids;
  IF coalesce(array_length(v_assigned, 1), 0) = 0 THEN
    v_assigned := public.pick_instant_question_ids(v_t.questions, v_t.question_count);
    UPDATE public.instant_test_attempts
    SET assigned_question_ids = v_assigned
    WHERE id = v_attempt.id;
  END IF;

  PERFORM public.advance_expired_instant_questions(v_attempt.id);
  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id;

  v_deadline := public.instant_test_deadline(v_attempt.id);
  v_remaining := CASE
    WHEN v_attempt.submitted_at IS NOT NULL THEN 0
    ELSE greatest(0, floor(extract(epoch FROM (v_deadline - now())))::integer)
  END;

  FOREACH v_qid IN ARRAY v_assigned LOOP
    SELECT value INTO v_q
    FROM jsonb_array_elements(v_t.questions)
    WHERE value->>'id' = v_qid
    LIMIT 1;
    IF v_q IS NOT NULL THEN
      v_sanitized_qs := v_sanitized_qs || jsonb_build_array(
        jsonb_build_object(
          'id', v_q->>'id',
          'title', v_q->>'title',
          'statement', v_q->>'statement',
          'input_spec', coalesce(v_q->>'input_spec', ''),
          'output_spec', coalesce(v_q->>'output_spec', ''),
          'constraints', coalesce(v_q->>'constraints', ''),
          'sample_input', coalesce(v_q->>'sample_input', ''),
          'sample_output', coalesce(v_q->>'sample_output', ''),
          'difficulty', coalesce(v_q->>'difficulty', v_t.difficulty),
          'marks', coalesce((v_q->>'marks')::numeric, 0),
          'co_code', coalesce(v_q->>'co_code', v_t.co_code),
          'visible_tests', coalesce(v_q->'visible_tests', '[]'::jsonb),
          'hidden_count', jsonb_array_length(coalesce(v_q->'hidden_tests', '[]'::jsonb))
        )
      );
    END IF;
  END LOOP;

  FOR v_pq IN SELECT value FROM jsonb_array_elements(COALESCE(v_t.pretest_questions, '[]'::jsonb))
  LOOP
    v_sanitized_pre := v_sanitized_pre || jsonb_build_array(
      jsonb_build_object(
        'id', v_pq->>'id',
        'stem', v_pq->>'stem',
        'options', coalesce(v_pq->'options', '[]'::jsonb)
      )
    );
  END LOOP;

  v_safe_proctor := jsonb_build_object(
    'version', coalesce((v_t.proctor_config->'version')::int, 1),
    'level', coalesce((v_t.proctor_config->'level')::int, v_t.proctor_level, 2),
    'media', coalesce(v_t.proctor_config->'media', v_t.proctor_media, '{"camera":false,"microphone":false,"screenShare":true}'::jsonb),
    'ladder', coalesce(v_t.proctor_config->'ladder', '{"toast":1,"modal":2,"flag":3,"visit":5}'::jsonb),
    'score', coalesce(v_t.proctor_config->'score', '{"start":100,"clean":85,"reviewRequired":60,"dedupeSeconds":60}'::jsonb),
    'sampling', coalesce(v_t.proctor_config->'sampling', '{"faceMs":1000,"landmarksMs":1000,"objectsMs":3000,"identityMs":60000,"screenFrameMs":10000,"heartbeatMs":15000,"autosaveMs":10000}'::jsonb)
  );

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'test_id', v_t.id,
    'test_code', v_t.test_code,
    'topic', v_t.topic,
    'total_marks', v_t.total_marks,
    'status', v_t.status,
    'attendance_status', v_att_status,
    'cheating_marked', v_attempt.cheating_marked,
    'ended_reason', v_attempt.ended_reason,
    'allowed_langs', v_t.allowed_langs,
    'prn', v_attempt.prn,
    'student_name', v_attempt.student_name,
    'started_at', v_attempt.started_at,
    'server_now', now(),
    'deadline', v_deadline,
    'remaining_seconds', v_remaining,
    'submitted_at', v_attempt.submitted_at,
    'total_score', v_attempt.total_score,
    'pretest_count', v_t.pretest_count,
    'pretest_marks', v_t.pretest_marks,
    'pretest_score', v_attempt.pretest_score,
    'pretest_answers', v_attempt.pretest_answers,
    'pretest_draft', coalesce(v_attempt.pretest_draft, '{}'::jsonb),
    'pretest_questions', v_sanitized_pre,
    'coding_score', v_attempt.coding_score,
    'coding_override_score', v_attempt.coding_override_score,
    'viva_marks', v_t.viva_marks,
    'viva_score', v_attempt.viva_score,
    'final_score', v_attempt.final_score,
    'same_duration_per_q', v_t.same_duration_per_q,
    'total_duration_minutes', v_t.total_duration_minutes,
    'question_durations', v_t.question_durations,
    'progress', public.instant_attempt_progress_json(v_attempt.id),
    'proctor_config', v_safe_proctor,
    'answers', v_attempt.answers,
    'questions', v_sanitized_qs
  );
END;
$$;

-- Update student_save_instant_draft: return flag (no error) for locked/submitted, 5s grace on previous question
DROP FUNCTION IF EXISTS public.student_save_instant_draft(uuid, text, text, text);
CREATE FUNCTION public.student_save_instant_draft(
  p_attempt_id uuid,
  p_question_id text,
  p_lang text,
  p_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_existing jsonb;
  v_merged jsonb;
  v_q_idx integer;
  v_cur_start timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  PERFORM public.advance_expired_instant_questions(p_attempt_id);

  SELECT * INTO v_attempt FROM public.instant_test_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_attempt.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF v_attempt.submitted_at IS NOT NULL THEN
    RETURN jsonb_build_object('saved', false, 'reason', 'already_submitted');
  END IF;

  v_q_idx := array_position(v_attempt.assigned_question_ids, p_question_id);
  IF v_q_idx IS NULL THEN
    RETURN jsonb_build_object('saved', false, 'reason', 'not_assigned');
  END IF;
  v_q_idx := v_q_idx - 1;

  IF v_q_idx = ANY(coalesce(v_attempt.locked_idx, '{}'::integer[])) THEN
    -- Allow 5-second grace for the immediately previous question
    IF v_q_idx = v_attempt.current_idx - 1 AND (v_attempt.question_started_at ? v_attempt.current_idx::text) THEN
      v_cur_start := (v_attempt.question_started_at ->> v_attempt.current_idx::text)::timestamptz;
      IF now() > v_cur_start + interval '5 seconds' THEN
        RETURN jsonb_build_object('saved', false, 'reason', 'question_locked');
      END IF;
    ELSE
      RETURN jsonb_build_object('saved', false, 'reason', 'question_locked');
    END IF;
  ELSIF v_q_idx <> v_attempt.current_idx THEN
    RETURN jsonb_build_object('saved', false, 'reason', 'not_current_question');
  END IF;

  v_existing := COALESCE(v_attempt.answers -> p_question_id, '{}'::jsonb);
  v_merged := v_existing || jsonb_build_object(
    'lang', coalesce(nullif(trim(p_lang), ''), 'c'),
    'code', coalesce(p_code, ''),
    'updated_at', now()
  );

  UPDATE public.instant_test_attempts
  SET answers = jsonb_set(coalesce(answers, '{}'::jsonb), ARRAY[p_question_id], v_merged, true)
  WHERE id = p_attempt_id;

  RETURN jsonb_build_object('saved', true);
END;
$$;

REVOKE ALL ON FUNCTION public.student_save_instant_draft(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_save_instant_draft(uuid, text, text, text) TO authenticated, service_role;

-- Atomic record_instant_submission (service_role only, called by run-code)
CREATE OR REPLACE FUNCTION public.record_instant_submission(
  p_attempt_id uuid,
  p_question_id text,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN public.record_instant_question_submission(p_attempt_id, p_question_id, p_patch);
END;
$$;

REVOKE ALL ON FUNCTION public.record_instant_submission(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_instant_submission(uuid, text, jsonb) TO service_role;

-- Optional pg_cron auto-expiry every minute; lazy expiry is the fallback
CREATE OR REPLACE FUNCTION public.auto_submit_expired_instant_attempts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row RECORD;
  v_count integer := 0;
BEGIN
  FOR v_row IN
    SELECT id FROM public.instant_test_attempts
    WHERE submitted_at IS NULL
    LIMIT 200
  LOOP
    PERFORM public.advance_expired_instant_questions(v_row.id);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_submit_expired_instant_attempts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_submit_expired_instant_attempts() TO service_role;
REVOKE ALL ON FUNCTION public.validate_instant_test_durations() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'xeio_expire_instant_attempts',
      '* * * * *',
      'SELECT public.auto_submit_expired_instant_attempts();'
    );
  END IF;
EXCEPTION
  WHEN undefined_function OR insufficient_privilege OR invalid_schema_name THEN
    NULL;
END;
$$;
