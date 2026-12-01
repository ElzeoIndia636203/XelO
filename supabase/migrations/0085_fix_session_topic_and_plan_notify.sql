-- Fix v_sess.title -> v_sess.topic in notification functions from 0081/0082
-- and restore 'plan_decision' kind in decide_course_plan (0046).

CREATE OR REPLACE FUNCTION save_attendance(
  p_run_id uuid,
  p_entries jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_run public.session_runs%ROWTYPE;
  v_sess public.sessions%ROWTYPE;
  v_course public.courses%ROWTYPE;
  v_entry jsonb;
  v_sid uuid;
  v_state text;
  v_now timestamptz := now();
  v_eod_ist timestamptz := ((v_now AT TIME ZONE 'Asia/Kolkata')::date::timestamp + time '23:59') AT TIME ZONE 'Asia/Kolkata';
BEGIN
  SELECT * INTO v_run FROM public.session_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT * INTO v_sess FROM public.sessions WHERE id = v_run.session_id;
  IF NOT is_course_faculty(v_sess.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_course FROM public.courses WHERE id = v_sess.course_id;

  IF jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    BEGIN
      v_sid := (v_entry->>'student_id')::uuid;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'invalid_input';
    END;
    v_state := lower(trim(coalesce(v_entry->>'state', '')));
    IF v_state NOT IN ('present', 'late', 'absent') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.enrollments e
      WHERE e.batch_id = v_run.batch_id AND e.student_id = v_sid
    ) THEN
      RAISE EXCEPTION 'forbidden';
    END IF;

    INSERT INTO public.attendance (
      institution_id, session_run_id, student_id, state, marked_by, at
    )
    VALUES (
      v_run.institution_id, p_run_id, v_sid, v_state::attendance_state, auth.uid(), v_now
    )
    ON CONFLICT (session_run_id, student_id) WHERE session_run_id IS NOT NULL
    DO UPDATE SET state = EXCLUDED.state, marked_by = auth.uid(), at = v_now;

    PERFORM public.notify(
      v_sid,
      'attendance_marked',
      coalesce(v_course.code, 'Lab') || ' · ' || CASE
        WHEN v_state = 'present' THEN 'Marked present: '
        WHEN v_state = 'late' THEN 'Marked late: '
        ELSE 'Marked absent: '
      END || v_sess.topic,
      'Your attendance for ' || v_sess.topic || ' was recorded as ' || v_state || '.',
      '/student/lab/' || v_sess.id::text,
      v_run.institution_id
    );
  END LOOP;

  UPDATE public.session_runs
  SET
    attendance_done = true,
    started_at = coalesce(started_at, v_now),
    post_close = coalesce(post_close, v_eod_ist)
  WHERE id = p_run_id;

  UPDATE public.sessions
  SET
    status = 'conducted',
    pre_close = least(coalesce(pre_close, v_now), v_now),
    post_close = v_eod_ist
  WHERE id = v_sess.id;

  PERFORM public.audit(
    'save_attendance',
    'session_run',
    p_run_id::text,
    jsonb_build_object('count', jsonb_array_length(p_entries)),
    v_run.institution_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION trg_fn_notify_post_test_unlocked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req_qs integer;
  v_passed_qs integer;
  v_sess public.sessions%ROWTYPE;
  v_course public.courses%ROWTYPE;
BEGIN
  IF NEW.context <> 'lab'
     OR NEW.mode <> 'submit'
     OR NEW.session_id IS NULL
     OR coalesce(NEW.hidden_total, 0) <= 0
     OR NEW.hidden_passed <> NEW.hidden_total THEN
    RETURN NEW;
  END IF;

  SELECT count(*)::integer INTO v_req_qs
  FROM public.session_questions
  WHERE session_id = NEW.session_id;

  IF v_req_qs < 2 THEN
    RETURN NEW;
  END IF;

  SELECT count(DISTINCT sq.question_id)::integer INTO v_passed_qs
  FROM public.session_questions sq
  JOIN public.submissions sub
    ON sub.question_id = sq.question_id
   AND sub.student_id = NEW.student_id
   AND sub.mode = 'submit'
   AND sub.hidden_total > 0
   AND sub.hidden_passed = sub.hidden_total
  WHERE sq.session_id = NEW.session_id;

  IF v_passed_qs < v_req_qs THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.test_attempts
    WHERE session_id = NEW.session_id
      AND student_id = NEW.student_id
      AND bank = 'post'
  ) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.notifications
    WHERE user_id = NEW.student_id
      AND kind = 'post_test_unlocked'
      AND link = '/student/lab/' || NEW.session_id::text
  ) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_sess FROM public.sessions WHERE id = NEW.session_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_course FROM public.courses WHERE id = v_sess.course_id;

  PERFORM public.notify(
    NEW.student_id,
    'post_test_unlocked',
    coalesce(v_course.code, 'Lab') || ' · Post-test unlocked: ' || v_sess.topic,
    'All hidden tests passed. Complete your post-test before 23:59 IST today.',
    '/student/lab/' || NEW.session_id::text,
    NEW.institution_id
  );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION set_viva(
  p_session_id uuid,
  p_student_id uuid,
  p_marks numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess public.sessions%ROWTYPE;
  v_course public.courses%ROWTYPE;
  v_max_viva numeric := 10;
  v_att_state attendance_state;
  v_id uuid;
BEGIN
  IF p_session_id IS NOT NULL THEN
    SELECT * INTO v_sess FROM public.sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    IF NOT is_course_faculty(v_sess.course_id) THEN
      RAISE EXCEPTION 'forbidden';
    END IF;

    SELECT * INTO v_course FROM public.courses WHERE id = v_sess.course_id;
    v_max_viva := coalesce((v_course.rubric->>'viva')::numeric, 10);

    IF p_marks < 0 OR p_marks > v_max_viva THEN
      RAISE EXCEPTION 'viva_exceeds_rubric';
    END IF;

    SELECT a.state INTO v_att_state
    FROM public.attendance a
    JOIN public.session_runs sr ON sr.id = a.session_run_id
    WHERE sr.session_id = p_session_id AND a.student_id = p_student_id
    ORDER BY a.at DESC
    LIMIT 1;

    IF v_att_state IS NULL OR v_att_state = 'absent' THEN
      RAISE EXCEPTION 'student_absent';
    END IF;

    INSERT INTO public.viva (institution_id, session_id, student_id, marks, examiner_id, updated_at)
    VALUES (v_course.institution_id, p_session_id, p_student_id, p_marks, auth.uid(), now())
    ON CONFLICT (session_id, student_id) WHERE session_id IS NOT NULL
    DO UPDATE SET marks = EXCLUDED.marks, examiner_id = auth.uid(), updated_at = now()
    RETURNING id INTO v_id;

    PERFORM public.notify(
      p_student_id,
      'lab_marks_updated',
      v_course.code || ' · Viva marks recorded: ' || v_sess.topic,
      'Your viva marks (' || p_marks || ' / ' || v_max_viva || ') for ' || v_sess.topic || ' have been recorded.',
      '/student/lab/' || p_session_id::text,
      v_course.institution_id
    );

    PERFORM public.audit(
      'set_viva',
      'viva',
      v_id::text,
      jsonb_build_object('session_id', p_session_id, 'student_id', p_student_id, 'marks', p_marks),
      v_course.institution_id
    );

    RETURN v_id;
  END IF;

  RAISE EXCEPTION 'invalid_input';
END;
$$;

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
        v_course.code || ' · Lab started: ' || v_sess.topic,
        'Your lab session has started. Check in now and begin the pre-test.',
        '/student/lab/' || p_session_id::text,
        v_sess.institution_id
      );
    END LOOP;
  END IF;

  RETURN v_run_id;
END;
$$;

CREATE OR REPLACE FUNCTION decide_course_plan(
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
     OR v_co.institution_id <> my_institution()
     OR NOT (
       v_co.department_id = my_hod_department()
       OR auth.uid() = ANY(v_co.approval_hod_ids)
     ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_co.plan_status <> 'sent' THEN
    RAISE EXCEPTION 'not_pending';
  END IF;

  IF NOT p_approve AND v_remark IS NULL THEN
    RAISE EXCEPTION 'remark_required';
  END IF;

  SELECT jsonb_build_object(
    'rubric', v_co.rubric,
    'outcomes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('code', o.code, 'statement', o.statement, 'btl', o.btl, 'unit', o.unit) ORDER BY o.code)
      FROM public.course_outcomes o WHERE o.course_id = p_course_id
    ), '[]'::jsonb),
    'map', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('co_id', m.co_id, 'po_code', m.po_code, 'level', m.level) ORDER BY m.co_id, m.po_code)
      FROM public.co_po_map m WHERE m.course_id = p_course_id
    ), '[]'::jsonb)
  ) INTO v_payload;

  v_hash := encode(sha256(convert_to(v_payload::text, 'UTF8')), 'hex');

  UPDATE public.courses
  SET plan_status = CASE WHEN p_approve THEN 'approved'::plan_approval_status ELSE 'declined'::plan_approval_status END,
      plan_remark = v_remark
  WHERE id = p_course_id;

  INSERT INTO public.approvals (
    institution_id, object_type, object_id, approver_id, decision, remark, content_hash
  )
  VALUES (
    v_co.institution_id,
    'course_plan',
    p_course_id,
    auth.uid(),
    CASE WHEN p_approve THEN 'approved'::approval_decision ELSE 'declined'::approval_decision END,
    v_remark,
    v_hash
  );

  PERFORM public.notify(
    v_co.faculty_id,
    'plan_decision',
    CASE WHEN p_approve THEN 'Course plan approved: ' ELSE 'Course plan declined: ' END || v_co.code,
    coalesce(v_remark, 'Your course plan is ' || CASE WHEN p_approve THEN 'approved.' ELSE 'returned.' END),
    '/faculty/c/' || v_co.id::text || '/setup',
    v_co.institution_id
  );

  PERFORM public.audit(
    CASE WHEN p_approve THEN 'approve_course_plan' ELSE 'decline_course_plan' END,
    'course',
    p_course_id::text,
    jsonb_build_object('code', v_co.code, 'hash', v_hash, 'remark', v_remark),
    v_co.institution_id
  );
END;
$$;
