-- Phase 5: Sync roll_no/full_name from profiles on instant test join + enable Realtime for attendance/status

CREATE OR REPLACE FUNCTION public.student_request_join_instant_test(
  p_code text,
  p_prn text DEFAULT NULL,
  p_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.profiles%ROWTYPE;
  v_t public.instant_tests%ROWTYPE;
  v_pt public.instant_test_participants%ROWTYPE;
  v_attempt public.instant_test_attempts%ROWTYPE;
  v_clean text := upper(trim(coalesce(p_code, '')));
  v_profile_prn text;
  v_input_prn text := NULLIF(trim(coalesce(p_prn, '')), '');
  v_prn text;
  v_name text;
  v_roster_prn text;
BEGIN
  SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid() AND active = true;
  IF NOT FOUND OR v_me.role <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_clean = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT * INTO v_t
  FROM public.instant_tests
  WHERE upper(test_code) = v_clean
    AND status IN ('scheduled', 'active')
    AND (v_me.institution_id IS NULL OR institution_id = v_me.institution_id)
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  v_profile_prn := NULLIF(trim(coalesce(v_me.roll_no, '')), '');
  IF v_profile_prn IS NULL THEN
    IF v_input_prn IS NULL THEN
      RAISE EXCEPTION 'roll_no_required';
    END IF;
    -- Validate format if a roster entry exists for this student in this course
    SELECT NULLIF(trim(coalesce(i.roll_no, '')), '') INTO v_roster_prn
    FROM public.invites i
    WHERE i.course_id = v_t.course_id
      AND lower(i.email) = lower(v_me.email)
    LIMIT 1;
    IF v_roster_prn IS NOT NULL AND upper(v_roster_prn) <> upper(v_input_prn) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.profiles
    SET roll_no = v_input_prn
    WHERE id = v_me.id AND NULLIF(trim(coalesce(roll_no, '')), '') IS NULL;
    v_prn := v_input_prn;
  ELSE
    v_prn := v_profile_prn;
  END IF;

  v_name := coalesce(NULLIF(trim(coalesce(v_me.full_name, '')), ''), NULLIF(trim(coalesce(p_name, '')), ''), v_me.email);

  SELECT * INTO v_pt
  FROM public.instant_test_participants
  WHERE test_id = v_t.id AND student_id = v_me.id;

  IF FOUND AND v_pt.approval_status = 'approved' THEN
    IF v_t.status = 'active' AND v_t.active = true AND v_pt.attendance_status <> 'absent' THEN
      INSERT INTO public.instant_test_attempts (
        test_id, institution_id, student_id, prn, student_name
      ) VALUES (
        v_t.id, v_t.institution_id, v_me.id, v_prn, v_name
      )
      ON CONFLICT (test_id, student_id) DO UPDATE
        SET prn = EXCLUDED.prn,
            student_name = EXCLUDED.student_name
      RETURNING * INTO v_attempt;

      RETURN jsonb_build_object(
        'status', 'approved',
        'attempt_id', v_attempt.id,
        'test_id', v_t.id,
        'topic', v_t.topic,
        'test_code', v_t.test_code
      );
    END IF;

    RETURN jsonb_build_object(
      'status', 'approved_waiting_start',
      'test_id', v_t.id,
      'topic', v_t.topic,
      'test_code', v_t.test_code
    );
  END IF;

  INSERT INTO public.instant_test_participants (
    test_id, institution_id, student_id, attendance_status,
    approval_status, requested_via_code, requested_prn, requested_name, requested_at
  ) VALUES (
    v_t.id, v_t.institution_id, v_me.id, 'pending',
    'pending', true, v_prn, v_name, now()
  )
  ON CONFLICT (test_id, student_id) DO UPDATE
    SET approval_status = 'pending',
        attendance_status = 'pending',
        requested_via_code = true,
        requested_prn = EXCLUDED.requested_prn,
        requested_name = EXCLUDED.requested_name,
        requested_at = now(),
        approved_by = NULL,
        approved_at = NULL;

  IF v_t.created_by IS NOT NULL THEN
    PERFORM public.notify(
      v_t.created_by,
      'instant_join_request',
      'Live test join request: ' || v_name,
      v_prn || ' requested to join "' || v_t.topic || '" using code ' || v_t.test_code || '.',
      '/app/faculty/c/' || v_t.course_id || '/instant',
      v_t.institution_id
    );
  END IF;

  PERFORM public.audit(
    'request_join_instant_test',
    'instant_test',
    v_t.id::text,
    jsonb_build_object('student_id', v_me.id, 'test_code', v_t.test_code),
    v_t.institution_id
  );

  RETURN jsonb_build_object(
    'status', 'pending',
    'test_id', v_t.id,
    'topic', v_t.topic,
    'test_code', v_t.test_code
  );
END;
$$;

REVOKE ALL ON FUNCTION public.student_request_join_instant_test(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_request_join_instant_test(text, text, text) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'instant_test_participants'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.instant_test_participants;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'instant_tests'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.instant_tests;
    END IF;
  END IF;
END;
$$;
