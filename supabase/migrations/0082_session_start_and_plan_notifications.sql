-- Migration 0082: Student notifications for
-- 1. Lab session started (faculty ne start_session_run call kiya)
-- 2. Session plan saved/updated (save_session_plan)

-- ── 1. Lab session started ─────────────────────────────────────────────────
-- Jab faculty kisi batch ke liye lab kholta hai, batch ke sabhi students ko notify karo.

CREATE OR REPLACE FUNCTION start_session_run(
  p_session_id uuid,
  p_batch_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess    public.sessions%ROWTYPE;
  v_batch   public.batches%ROWTYPE;
  v_course  public.courses%ROWTYPE;
  v_run_id  uuid;
  v_is_new  boolean := false;
  v_stu     RECORD;
BEGIN
  SELECT * INTO v_sess FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT is_course_faculty(v_sess.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_sess.status NOT IN ('active', 'conducted') THEN
    RAISE EXCEPTION 'not_editable';
  END IF;

  SELECT * INTO v_batch FROM public.batches WHERE id = p_batch_id AND course_id = v_sess.course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT id INTO v_run_id
  FROM public.session_runs
  WHERE session_id = p_session_id AND batch_id = p_batch_id;

  IF v_run_id IS NOT NULL THEN
    RETURN v_run_id;
  END IF;

  v_is_new := true;

  INSERT INTO public.session_runs (institution_id, session_id, batch_id, attendance_done)
  VALUES (v_sess.institution_id, p_session_id, p_batch_id, false)
  ON CONFLICT (session_id, batch_id) DO NOTHING
  RETURNING id INTO v_run_id;

  IF v_run_id IS NULL THEN
    SELECT id INTO v_run_id
    FROM public.session_runs
    WHERE session_id = p_session_id AND batch_id = p_batch_id;
    v_is_new := false;
  END IF;

  -- Notify batch students only on first open (new run)
  IF v_is_new THEN
    SELECT * INTO v_course FROM public.courses WHERE id = v_sess.course_id;

    FOR v_stu IN
      SELECT e.student_id
      FROM public.enrollments e
      WHERE e.batch_id = p_batch_id
    LOOP
      PERFORM public.notify(
        v_stu.student_id,
        'lab_started',
        v_course.code || ' · Lab started: ' || v_sess.title,
        'Your lab session has started. Check in now and begin the pre-test.',
        '/student/lab/' || p_session_id::text,
        v_sess.institution_id
      );
    END LOOP;
  END IF;

  RETURN v_run_id;
END;
$$;

-- ── 2. Session plan saved ──────────────────────────────────────────────────
-- Jab faculty session plan save karta hai (naya plan ya update), enrolled students ko notify karo.

CREATE OR REPLACE FUNCTION save_session_plan(
  p_course_id uuid,
  p_topics    text[],
  p_dates     date[],
  p_cos       uuid[]    DEFAULT NULL,
  p_btls      integer[] DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co   public.courses%ROWTYPE;
  v_len  integer;
  v_i    integer;
  v_dt   date;
  v_co_id uuid;
  v_btl  integer;
  v_stu  RECORD;
BEGIN
  IF NOT is_course_faculty(p_course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.sessions WHERE course_id = p_course_id AND status IN ('active', 'conducted')
  ) THEN
    RAISE EXCEPTION 'sessions_already_active';
  END IF;

  v_len := COALESCE(array_length(p_topics, 1), 0);
  IF v_len = 0 OR v_len <> COALESCE(array_length(p_dates, 1), 0) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  DELETE FROM public.sessions WHERE course_id = p_course_id;

  FOR v_i IN 1..v_len LOOP
    v_dt    := p_dates[v_i];
    v_co_id := CASE WHEN p_cos  IS NOT NULL AND array_length(p_cos,  1) >= v_i THEN p_cos[v_i]  ELSE NULL END;
    v_btl   := CASE WHEN p_btls IS NOT NULL AND array_length(p_btls, 1) >= v_i THEN COALESCE(p_btls[v_i], 3) ELSE 3 END;

    INSERT INTO public.sessions (
      course_id, institution_id, n, topic, co_id, btl,
      scheduled_date, status, pre_open, pre_close, post_close
    )
    VALUES (
      p_course_id,
      v_co.institution_id,
      v_i,
      trim(p_topics[v_i]),
      v_co_id,
      GREATEST(1, LEAST(6, v_btl)),
      v_dt,
      'none',
      ((v_dt - 1)::timestamp + time '18:00') AT TIME ZONE 'Asia/Kolkata',
      (v_dt::timestamp  + time '09:59') AT TIME ZONE 'Asia/Kolkata',
      (v_dt::timestamp  + time '23:59') AT TIME ZONE 'Asia/Kolkata'
    );
  END LOOP;

  -- Notify all enrolled students that the session schedule was updated
  FOR v_stu IN
    SELECT DISTINCT e.student_id
    FROM public.enrollments e
    JOIN public.batches b ON b.id = e.batch_id
    WHERE b.course_id = p_course_id
  LOOP
    PERFORM public.notify(
      v_stu.student_id,
      'session_plan_updated',
      v_co.code || ' · Lab schedule updated',
      v_co.title || ' lab schedule has been set for ' || v_len || ' sessions. Check your calendar.',
      '/student/c/' || p_course_id::text || '/classroom',
      v_co.institution_id
    );
  END LOOP;

  PERFORM public.audit(
    'save_session_plan',
    'course',
    p_course_id::text,
    jsonb_build_object('sessions', v_len),
    v_co.institution_id
  );
END;
$$;
