-- Live Portal Liveness Class Attendance (>80% duration auto-attendance,
-- manual faculty override at end of class, confirm-to-common-portal RPC,
-- and low-attendance <75% student alert notifications).

CREATE TABLE IF NOT EXISTS public.class_attendance_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
  planned_duration_seconds int NOT NULL DEFAULT 3000 CHECK (planned_duration_seconds BETWEEN 60 AND 28800),
  started_at timestamptz,
  ended_at timestamptz,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'ended', 'confirmed')),
  confirmed_at timestamptz,
  confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, batch_id)
);

CREATE TABLE IF NOT EXISTS public.class_attendance_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_session_id uuid NOT NULL REFERENCES public.class_attendance_sessions(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  active_seconds int NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
  auto_state public.attendance_state NOT NULL DEFAULT 'absent',
  manual_override_state public.attendance_state,
  manual_override_reason text NOT NULL DEFAULT '',
  final_state public.attendance_state NOT NULL DEFAULT 'absent',
  source text NOT NULL DEFAULT 'portal' CHECK (source IN ('portal', 'engagement', 'lab', 'manual')),
  first_seen_at timestamptz,
  last_heartbeat_at timestamptz,
  overridden_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  overridden_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, batch_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_class_att_sessions_course
  ON public.class_attendance_sessions(course_id, session_id);

CREATE INDEX IF NOT EXISTS idx_class_att_entries_lookup
  ON public.class_attendance_entries(course_id, session_id, batch_id);

CREATE INDEX IF NOT EXISTS idx_class_att_entries_student
  ON public.class_attendance_entries(student_id);

-- Enrich engagement_attendance with active_seconds & last_heartbeat_at when live
ALTER TABLE public.engagement_attendance
  ADD COLUMN IF NOT EXISTS active_seconds int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz;

ALTER TABLE public.class_attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_attendance_entries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS class_att_sessions_read ON public.class_attendance_sessions;
CREATE POLICY class_att_sessions_read ON public.class_attendance_sessions
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR public.can_oversee_course(course_id)
    OR public.is_course_faculty(course_id)
    OR public.is_course_student(course_id)
  );

DROP POLICY IF EXISTS class_att_entries_read ON public.class_attendance_entries;
CREATE POLICY class_att_entries_read ON public.class_attendance_entries
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR public.can_oversee_course(course_id)
    OR public.is_course_faculty(course_id)
    OR student_id = public.me()
  );

-- Helper function: compute effective class duration in seconds (minimum 60s)
CREATE OR REPLACE FUNCTION public._class_attendance_effective_duration(
  p_planned_seconds int,
  p_started_at timestamptz,
  p_ended_at timestamptz
)
RETURNS int
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_started_at IS NOT NULL AND p_ended_at IS NOT NULL AND p_ended_at > p_started_at
      THEN GREATEST(60, LEAST(28800, EXTRACT(EPOCH FROM (p_ended_at - p_started_at))::int))
    ELSE GREATEST(60, COALESCE(p_planned_seconds, 3000))
  END;
$$;

-- Faculty starts / initializes live liveness tracking for a session & batch
CREATE OR REPLACE FUNCTION public.start_class_attendance(
  p_session_id uuid,
  p_batch_id uuid,
  p_duration_seconds int DEFAULT 3000
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess public.sessions%ROWTYPE;
  v_batch public.batches%ROWTYPE;
  v_cs_id uuid;
  v_now timestamptz := now();
  v_dur int := GREATEST(60, LEAST(28800, COALESCE(p_duration_seconds, 3000)));
BEGIN
  SELECT * INTO v_sess FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_faculty(v_sess.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_batch FROM public.batches WHERE id = p_batch_id AND course_id = v_sess.course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  INSERT INTO public.class_attendance_sessions (
    institution_id, course_id, session_id, batch_id,
    planned_duration_seconds, started_at, ended_at, status, created_by, updated_at
  )
  VALUES (
    v_sess.institution_id, v_sess.course_id, p_session_id, p_batch_id,
    v_dur, v_now, NULL, 'live', public.me(), v_now
  )
  ON CONFLICT (session_id, batch_id) DO UPDATE
  SET
    planned_duration_seconds = EXCLUDED.planned_duration_seconds,
    started_at = coalesce(public.class_attendance_sessions.started_at, v_now),
    ended_at = NULL,
    status = CASE
      WHEN public.class_attendance_sessions.status = 'confirmed' THEN 'confirmed'
      ELSE 'live'
    END,
    updated_at = v_now
  RETURNING id INTO v_cs_id;

  -- Ensure a session_runs row exists so the common session attendance portal stays in sync
  INSERT INTO public.session_runs (institution_id, session_id, batch_id, started_at)
  VALUES (v_sess.institution_id, p_session_id, p_batch_id, v_now)
  ON CONFLICT (session_id, batch_id) DO NOTHING;

  -- Seed roster rows for all students in this batch
  INSERT INTO public.class_attendance_entries (
    class_session_id, institution_id, course_id, session_id, batch_id,
    student_id, active_seconds, auto_state, final_state, source
  )
  SELECT
    v_cs_id, v_sess.institution_id, v_sess.course_id, p_session_id, p_batch_id,
    e.student_id, 0, 'absent', 'absent', 'portal'
  FROM public.enrollments e
  WHERE e.course_id = v_sess.course_id
    AND e.batch_id = p_batch_id
  ON CONFLICT (session_id, batch_id, student_id) DO NOTHING;

  PERFORM public.audit(
    'start_class_attendance',
    'class_attendance_session',
    v_cs_id::text,
    jsonb_build_object('session_id', p_session_id, 'batch_id', p_batch_id, 'duration_seconds', v_dur),
    v_sess.institution_id
  );

  RETURN v_cs_id;
END;
$$;

-- Student portal heartbeat: records live active seconds and auto-updates >80% attendance
CREATE OR REPLACE FUNCTION public.record_class_liveness(
  p_session_id uuid,
  p_batch_id uuid DEFAULT NULL,
  p_delta_seconds int DEFAULT 15,
  p_source text DEFAULT 'portal'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_sess public.sessions%ROWTYPE;
  v_batch_id uuid;
  v_cs public.class_attendance_sessions%ROWTYPE;
  v_entry public.class_attendance_entries%ROWTYPE;
  v_now timestamptz := now();
  v_safe_delta int := GREATEST(0, LEAST(60, COALESCE(p_delta_seconds, 0)));
  v_src text := CASE
    WHEN p_source IN ('portal', 'engagement', 'lab') THEN p_source
    ELSE 'portal'
  END;
  v_eff_dur int;
  v_new_active int;
  v_auto public.attendance_state;
  v_final public.attendance_state;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_sess FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF p_batch_id IS NOT NULL THEN
    SELECT e.batch_id INTO v_batch_id
    FROM public.enrollments e
    WHERE e.course_id = v_sess.course_id
      AND e.batch_id = p_batch_id
      AND e.student_id = v_uid
    LIMIT 1;
  ELSE
    SELECT e.batch_id INTO v_batch_id
    FROM public.enrollments e
    WHERE e.course_id = v_sess.course_id
      AND e.student_id = v_uid
    LIMIT 1;
  END IF;

  IF v_batch_id IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.class_attendance_sessions (
    institution_id, course_id, session_id, batch_id,
    planned_duration_seconds, started_at, status, updated_at
  )
  VALUES (
    v_sess.institution_id, v_sess.course_id, p_session_id, v_batch_id,
    3000, v_now, 'live', v_now
  )
  ON CONFLICT (session_id, batch_id) DO NOTHING;

  SELECT * INTO v_cs
  FROM public.class_attendance_sessions
  WHERE session_id = p_session_id AND batch_id = v_batch_id;

  v_eff_dur := public._class_attendance_effective_duration(
    v_cs.planned_duration_seconds,
    v_cs.started_at,
    v_cs.ended_at
  );

  SELECT * INTO v_entry
  FROM public.class_attendance_entries
  WHERE session_id = p_session_id AND batch_id = v_batch_id AND student_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    v_new_active := v_safe_delta;
    v_auto := CASE WHEN (v_new_active * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state ELSE 'absent'::public.attendance_state END;
    v_final := v_auto;

    INSERT INTO public.class_attendance_entries (
      class_session_id, institution_id, course_id, session_id, batch_id, student_id,
      active_seconds, auto_state, final_state, source, first_seen_at, last_heartbeat_at, updated_at
    )
    VALUES (
      v_cs.id, v_sess.institution_id, v_sess.course_id, p_session_id, v_batch_id, v_uid,
      v_new_active, v_auto, v_final, v_src, v_now, v_now, v_now
    );
  ELSE
    v_new_active := LEAST(28800, v_entry.active_seconds + v_safe_delta);
    v_auto := CASE WHEN (v_new_active * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state ELSE 'absent'::public.attendance_state END;
    v_final := COALESCE(v_entry.manual_override_state, v_auto);

    UPDATE public.class_attendance_entries
    SET
      active_seconds = v_new_active,
      auto_state = v_auto,
      final_state = v_final,
      source = v_src,
      first_seen_at = COALESCE(first_seen_at, v_now),
      last_heartbeat_at = v_now,
      updated_at = v_now
    WHERE id = v_entry.id;
  END IF;

  RETURN jsonb_build_object(
    'active_seconds', v_new_active,
    'duration_seconds', v_eff_dur,
    'liveness_pct', ROUND(LEAST(100.0, (v_new_active::numeric / GREATEST(1, v_eff_dur)::numeric) * 100.0), 1),
    'auto_state', v_auto::text,
    'final_state', v_final::text
  );
END;
$$;

-- Faculty ends live class and freezes/recomputes >80% auto-attendance for all students
CREATE OR REPLACE FUNCTION public.end_class_attendance(
  p_session_id uuid,
  p_batch_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cs public.class_attendance_sessions%ROWTYPE;
  v_now timestamptz := now();
  v_eff_dur int;
BEGIN
  SELECT * INTO v_cs
  FROM public.class_attendance_sessions
  WHERE session_id = p_session_id AND batch_id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_faculty(v_cs.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.class_attendance_sessions
  SET
    ended_at = coalesce(ended_at, v_now),
    status = CASE WHEN status = 'confirmed' THEN 'confirmed' ELSE 'ended' END,
    updated_at = v_now
  WHERE id = v_cs.id
  RETURNING * INTO v_cs;

  v_eff_dur := public._class_attendance_effective_duration(
    v_cs.planned_duration_seconds,
    v_cs.started_at,
    v_cs.ended_at
  );

  -- Backfill any enrolled students without entries yet
  INSERT INTO public.class_attendance_entries (
    class_session_id, institution_id, course_id, session_id, batch_id,
    student_id, active_seconds, auto_state, final_state, source
  )
  SELECT
    v_cs.id, v_cs.institution_id, v_cs.course_id, p_session_id, p_batch_id,
    e.student_id, 0, 'absent', 'absent', 'portal'
  FROM public.enrollments e
  WHERE e.course_id = v_cs.course_id
    AND e.batch_id = p_batch_id
  ON CONFLICT (session_id, batch_id, student_id) DO NOTHING;

  UPDATE public.class_attendance_entries
  SET
    auto_state = CASE
      WHEN (active_seconds * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state
      ELSE 'absent'::public.attendance_state
    END,
    final_state = COALESCE(
      manual_override_state,
      CASE
        WHEN (active_seconds * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state
        ELSE 'absent'::public.attendance_state
      END
    ),
    updated_at = v_now
  WHERE class_session_id = v_cs.id;

  PERFORM public.audit(
    'end_class_attendance',
    'class_attendance_session',
    v_cs.id::text,
    jsonb_build_object('effective_duration_seconds', v_eff_dur),
    v_cs.institution_id
  );

  RETURN v_cs.id;
END;
$$;

-- Faculty manually overrides a single student's class attendance (or passes NULL to revert to Auto)
CREATE OR REPLACE FUNCTION public.set_class_attendance_override(
  p_session_id uuid,
  p_batch_id uuid,
  p_student_id uuid,
  p_override_state text,
  p_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess public.sessions%ROWTYPE;
  v_cs_id uuid;
  v_cs public.class_attendance_sessions%ROWTYPE;
  v_override public.attendance_state;
  v_eff_dur int;
  v_now timestamptz := now();
  v_reason text := left(trim(coalesce(p_reason, '')), 240);
BEGIN
  SELECT * INTO v_sess FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_faculty(v_sess.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.enrollments e
    WHERE e.course_id = v_sess.course_id
      AND e.batch_id = p_batch_id
      AND e.student_id = p_student_id
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF p_override_state IS NULL OR trim(p_override_state) = '' THEN
    v_override := NULL;
  ELSIF lower(trim(p_override_state)) IN ('present', 'late', 'absent') THEN
    v_override := lower(trim(p_override_state))::public.attendance_state;
  ELSE
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT id INTO v_cs_id
  FROM public.class_attendance_sessions
  WHERE session_id = p_session_id AND batch_id = p_batch_id;

  IF v_cs_id IS NULL THEN
    v_cs_id := public.start_class_attendance(p_session_id, p_batch_id, 3000);
  END IF;

  SELECT * INTO v_cs FROM public.class_attendance_sessions WHERE id = v_cs_id;
  v_eff_dur := public._class_attendance_effective_duration(
    v_cs.planned_duration_seconds,
    v_cs.started_at,
    v_cs.ended_at
  );

  INSERT INTO public.class_attendance_entries (
    class_session_id, institution_id, course_id, session_id, batch_id, student_id,
    active_seconds, auto_state, manual_override_state, manual_override_reason, final_state,
    source, overridden_by, overridden_at, updated_at
  )
  VALUES (
    v_cs_id, v_sess.institution_id, v_sess.course_id, p_session_id, p_batch_id, p_student_id,
    0, 'absent', v_override, CASE WHEN v_override IS NULL THEN '' ELSE v_reason END,
    COALESCE(v_override, 'absent'::public.attendance_state),
    'manual', CASE WHEN v_override IS NULL THEN NULL ELSE public.me() END,
    CASE WHEN v_override IS NULL THEN NULL ELSE v_now END, v_now
  )
  ON CONFLICT (session_id, batch_id, student_id) DO UPDATE
  SET
    auto_state = CASE
      WHEN (public.class_attendance_entries.active_seconds * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state
      ELSE 'absent'::public.attendance_state
    END,
    manual_override_state = v_override,
    manual_override_reason = CASE WHEN v_override IS NULL THEN '' ELSE v_reason END,
    final_state = COALESCE(
      v_override,
      CASE
        WHEN (public.class_attendance_entries.active_seconds * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state
        ELSE 'absent'::public.attendance_state
      END
    ),
    overridden_by = CASE WHEN v_override IS NULL THEN NULL ELSE public.me() END,
    overridden_at = CASE WHEN v_override IS NULL THEN NULL ELSE v_now END,
    updated_at = v_now;

  PERFORM public.audit(
    'class_attendance_override',
    'class_attendance_session',
    v_cs_id::text,
    jsonb_build_object('student_id', p_student_id, 'override', p_override_state, 'reason', v_reason),
    v_sess.institution_id
  );
END;
$$;

-- Faculty confirms attendance (including any pending manual overrides) into common portal attendance table
CREATE OR REPLACE FUNCTION public.confirm_class_attendance(
  p_session_id uuid,
  p_batch_id uuid,
  p_overrides jsonb DEFAULT '[]'::jsonb
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess public.sessions%ROWTYPE;
  v_course public.courses%ROWTYPE;
  v_batch public.batches%ROWTYPE;
  v_cs_id uuid;
  v_cs public.class_attendance_sessions%ROWTYPE;
  v_run_id uuid;
  v_now timestamptz := now();
  v_eod_ist timestamptz := ((v_now AT TIME ZONE 'Asia/Kolkata')::date::timestamp + time '23:59') AT TIME ZONE 'Asia/Kolkata';
  v_eff_dur int;
  v_ov jsonb;
  v_sid uuid;
  v_state_txt text;
  v_reason text;
  v_row RECORD;
  v_count int := 0;
BEGIN
  SELECT * INTO v_sess FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_faculty(v_sess.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_course FROM public.courses WHERE id = v_sess.course_id;
  SELECT * INTO v_batch FROM public.batches WHERE id = p_batch_id AND course_id = v_sess.course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF p_overrides IS NOT NULL AND jsonb_typeof(p_overrides) <> 'array' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT id INTO v_cs_id
  FROM public.class_attendance_sessions
  WHERE session_id = p_session_id AND batch_id = p_batch_id;

  IF v_cs_id IS NULL THEN
    v_cs_id := public.start_class_attendance(p_session_id, p_batch_id, 3000);
  END IF;

  SELECT * INTO v_cs
  FROM public.class_attendance_sessions
  WHERE id = v_cs_id
  FOR UPDATE;

  -- Seed any missing enrolled students before overrides
  INSERT INTO public.class_attendance_entries (
    class_session_id, institution_id, course_id, session_id, batch_id,
    student_id, active_seconds, auto_state, final_state, source
  )
  SELECT
    v_cs_id, v_sess.institution_id, v_sess.course_id, p_session_id, p_batch_id,
    e.student_id, 0, 'absent', 'absent', 'portal'
  FROM public.enrollments e
  WHERE e.course_id = v_sess.course_id AND e.batch_id = p_batch_id
  ON CONFLICT (session_id, batch_id, student_id) DO NOTHING;

  -- Apply optional manual overrides atomically
  IF p_overrides IS NOT NULL AND jsonb_array_length(p_overrides) > 0 THEN
    FOR v_ov IN SELECT value FROM jsonb_array_elements(p_overrides)
    LOOP
      BEGIN
        v_sid := (v_ov->>'student_id')::uuid;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'invalid_input';
      END;
      v_state_txt := NULLIF(lower(trim(coalesce(v_ov->>'state', ''))), '');
      v_reason := left(trim(coalesce(v_ov->>'reason', '')), 240);

      IF v_state_txt IS NOT NULL AND v_state_txt NOT IN ('present', 'late', 'absent') THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM public.enrollments e
        WHERE e.course_id = v_sess.course_id AND e.batch_id = p_batch_id AND e.student_id = v_sid
      ) THEN
        RAISE EXCEPTION 'forbidden';
      END IF;

      UPDATE public.class_attendance_entries
      SET
        manual_override_state = CASE WHEN v_state_txt IS NULL THEN NULL ELSE v_state_txt::public.attendance_state END,
        manual_override_reason = CASE WHEN v_state_txt IS NULL THEN '' ELSE v_reason END,
        overridden_by = CASE WHEN v_state_txt IS NULL THEN NULL ELSE public.me() END,
        overridden_at = CASE WHEN v_state_txt IS NULL THEN NULL ELSE v_now END,
        updated_at = v_now
      WHERE session_id = p_session_id AND batch_id = p_batch_id AND student_id = v_sid;
    END LOOP;
  END IF;

  -- Freeze class session end timestamp if not already ended, compute effective duration
  UPDATE public.class_attendance_sessions
  SET
    started_at = coalesce(started_at, v_now),
    ended_at = coalesce(ended_at, v_now),
    status = 'confirmed',
    confirmed_at = v_now,
    confirmed_by = public.me(),
    updated_at = v_now
  WHERE id = v_cs_id
  RETURNING * INTO v_cs;

  v_eff_dur := public._class_attendance_effective_duration(
    v_cs.planned_duration_seconds,
    v_cs.started_at,
    v_cs.ended_at
  );

  -- Recompute auto_state (>80%) & final_state cleanly
  UPDATE public.class_attendance_entries
  SET
    auto_state = CASE
      WHEN (active_seconds * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state
      ELSE 'absent'::public.attendance_state
    END,
    final_state = COALESCE(
      manual_override_state,
      CASE
        WHEN (active_seconds * 100) > (v_eff_dur * 80) THEN 'present'::public.attendance_state
        ELSE 'absent'::public.attendance_state
      END
    ),
    updated_at = v_now
  WHERE class_session_id = v_cs_id;

  -- Ensure common session_runs row exists and mark attendance_done = true
  INSERT INTO public.session_runs (
    institution_id, session_id, batch_id, started_at, attendance_done, post_close
  )
  VALUES (
    v_sess.institution_id, p_session_id, p_batch_id, coalesce(v_cs.started_at, v_now), true, v_eod_ist
  )
  ON CONFLICT (session_id, batch_id) DO UPDATE
  SET
    attendance_done = true,
    started_at = coalesce(public.session_runs.started_at, v_cs.started_at, v_now),
    post_close = coalesce(public.session_runs.post_close, v_eod_ist)
  RETURNING id INTO v_run_id;

  -- Write every enrolled student's confirmed final_state into the common attendance portal
  FOR v_row IN
    SELECT e.student_id, cae.final_state
    FROM public.enrollments e
    JOIN public.class_attendance_entries cae
      ON cae.session_id = p_session_id AND cae.batch_id = p_batch_id AND cae.student_id = e.student_id
    WHERE e.course_id = v_sess.course_id AND e.batch_id = p_batch_id
  LOOP
    INSERT INTO public.attendance (
      institution_id, session_run_id, student_id, state, marked_by, at
    )
    VALUES (
      v_sess.institution_id, v_run_id, v_row.student_id, v_row.final_state, public.me(), v_now
    )
    ON CONFLICT (session_run_id, student_id) WHERE session_run_id IS NOT NULL
    DO UPDATE SET state = EXCLUDED.state, marked_by = public.me(), at = v_now;

    PERFORM public.notify(
      v_row.student_id,
      'attendance_marked',
      coalesce(v_course.code, 'Class') || ' · ' || CASE
        WHEN v_row.final_state = 'present' THEN 'Confirmed present: '
        WHEN v_row.final_state = 'late' THEN 'Confirmed late: '
        ELSE 'Confirmed absent: '
      END || v_sess.topic,
      'Class attendance for ' || v_sess.topic || ' (' || v_batch.name || ') was confirmed as ' || v_row.final_state::text || '.',
      '/student/lab/' || v_sess.id::text,
      v_sess.institution_id
    );

    v_count := v_count + 1;
  END LOOP;

  UPDATE public.sessions
  SET
    status = 'conducted',
    pre_close = least(coalesce(pre_close, v_now), v_now),
    post_close = coalesce(post_close, v_eod_ist)
  WHERE id = v_sess.id;

  PERFORM public.audit(
    'confirm_class_attendance',
    'class_attendance_session',
    v_cs_id::text,
    jsonb_build_object(
      'session_id', p_session_id,
      'batch_id', p_batch_id,
      'run_id', v_run_id,
      'count', v_count
    ),
    v_sess.institution_id
  );

  RETURN v_count;
END;
$$;

-- Faculty triggers Assist alert notification to students below <75% attendance
CREATE OR REPLACE FUNCTION public.notify_low_attendance_students(
  p_course_id uuid,
  p_student_ids uuid[],
  p_min_pct int DEFAULT 75
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_course public.courses%ROWTYPE;
  v_sid uuid;
  v_notified int := 0;
  v_thresh int := GREATEST(1, LEAST(100, COALESCE(p_min_pct, 75)));
BEGIN
  SELECT * INTO v_course FROM public.courses WHERE id = p_course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT (public.is_course_faculty(p_course_id) OR public.can_oversee_course(p_course_id)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF p_student_ids IS NULL OR array_length(p_student_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  FOREACH v_sid IN ARRAY p_student_ids
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.enrollments e
      WHERE e.course_id = p_course_id AND e.student_id = v_sid
    ) THEN
      PERFORM public.notify(
        v_sid,
        'low_attendance',
        coalesce(v_course.code, 'Course') || ' · Attendance below ' || v_thresh::text || '%',
        'Your attendance in ' || v_course.title || ' is below the ' || v_thresh::text || '% minimum required for exam eligibility. Attend upcoming sessions regularly.',
        '/student',
        v_course.institution_id
      );
      v_notified := v_notified + 1;
    END IF;
  END LOOP;

  PERFORM public.audit(
    'notify_low_attendance',
    'course',
    p_course_id::text,
    jsonb_build_object('count', v_notified, 'threshold_pct', v_thresh),
    v_course.institution_id
  );

  RETURN v_notified;
END;
$$;

REVOKE ALL ON FUNCTION public.start_class_attendance(uuid, uuid, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_class_liveness(uuid, uuid, int, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.end_class_attendance(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_class_attendance_override(uuid, uuid, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_class_attendance(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.notify_low_attendance_students(uuid, uuid[], int) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.start_class_attendance(uuid, uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_class_liveness(uuid, uuid, int, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.end_class_attendance(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_class_attendance_override(uuid, uuid, uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_class_attendance(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.notify_low_attendance_students(uuid, uuid[], int) TO authenticated;
