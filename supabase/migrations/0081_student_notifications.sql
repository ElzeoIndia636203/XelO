-- Student notifications for:
-- 1. Attendance marked (save_attendance)
-- 2. Post-test unlocked (trigger on submissions when all hidden tests pass)
-- 3. Classroom announcements, tasks, and resources (create_class_item)
-- 4. Lab results / marks finalized (set_viva, faculty_finalize_instant_test_marks, decide_final_marks)

-- ── 1. Attendance marked ───────────────────────────────────────────────────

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

-- ── 2. Post-test unlocked trigger ──────────────────────────────────────────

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

  -- Skip if student already started/submitted post-test or was already notified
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

DROP TRIGGER IF EXISTS trg_notify_post_test_unlocked ON public.submissions;
CREATE TRIGGER trg_notify_post_test_unlocked
  AFTER INSERT ON public.submissions
  FOR EACH ROW
  EXECUTE FUNCTION trg_fn_notify_post_test_unlocked();

-- ── 3. Classroom announcements, tasks, and resources ───────────────────────

CREATE OR REPLACE FUNCTION create_class_item(
  p_course_id uuid,
  p_week integer,
  p_kind class_item_kind,
  p_task_type class_task_type DEFAULT NULL,
  p_title text DEFAULT '',
  p_body text DEFAULT '',
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_due_at timestamptz DEFAULT NULL,
  p_url text DEFAULT NULL,
  p_file_path text DEFAULT NULL,
  p_answer_key jsonb DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co public.courses%ROWTYPE;
  v_url text := nullif(trim(coalesce(p_url, '')), '');
  v_file text := nullif(trim(coalesce(p_file_path, '')), '');
  v_id uuid;
  v_stu RECORD;
BEGIN
  IF NOT is_course_faculty(p_course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF p_week < 1 OR p_week > 30 OR trim(coalesce(p_title, '')) = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF (p_kind = 'task' AND p_task_type IS NULL) OR (p_kind <> 'task' AND p_task_type IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF v_url IS NOT NULL AND v_url !~* '^https://' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF v_file IS NOT NULL AND left(v_file, length(p_course_id::text) + 1) <> p_course_id::text || '/' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.class_items (
    institution_id, course_id, week, kind, task_type, title, body, payload, due_at, url, file_path, created_by
  )
  VALUES (
    v_co.institution_id,
    p_course_id,
    p_week,
    p_kind,
    p_task_type,
    trim(p_title),
    coalesce(p_body, ''),
    coalesce(p_payload, '{}'::jsonb),
    p_due_at,
    v_url,
    v_file,
    auth.uid()
  )
  RETURNING id INTO v_id;

  IF p_kind = 'task' THEN
    INSERT INTO public.class_answer_keys (item_id, institution_id, answer)
    VALUES (v_id, v_co.institution_id, coalesce(p_answer_key, '{}'::jsonb));
  END IF;

  FOR v_stu IN
    SELECT DISTINCT e.student_id
    FROM public.enrollments e
    JOIN public.batches b ON b.id = e.batch_id
    WHERE b.course_id = p_course_id
  LOOP
    PERFORM public.notify(
      v_stu.student_id,
      CASE p_kind
        WHEN 'announcement' THEN 'class_announcement'
        WHEN 'task' THEN 'class_task'
        ELSE 'class_resource'
      END,
      v_co.code || ' · ' || CASE p_kind
        WHEN 'announcement' THEN 'Announcement: '
        WHEN 'task' THEN 'New task: '
        ELSE 'New resource: '
      END || trim(p_title),
      CASE
        WHEN p_due_at IS NOT NULL THEN 'Due ' || to_char(p_due_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI') || ' IST.'
        ELSE 'Posted in ' || v_co.title || ' classroom (Week ' || p_week || ').'
      END,
      '/student/c/' || p_course_id::text || '/classroom',
      v_co.institution_id
    );
  END LOOP;

  PERFORM public.audit(
    'create_class_item',
    'class_item',
    v_id::text,
    jsonb_build_object('course_id', p_course_id, 'week', p_week, 'kind', p_kind::text),
    v_co.institution_id
  );

  RETURN v_id;
END;
$$;

-- ── 4a. Lab viva marks recorded ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION set_viva(
  p_student_id uuid,
  p_session_id uuid,
  p_assessment_id uuid,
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

-- ── 4b. Instant coding test marks finalized ────────────────────────────────

CREATE OR REPLACE FUNCTION faculty_finalize_instant_test_marks(p_test_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t public.instant_tests%ROWTYPE;
  v_att RECORD;
BEGIN
  SELECT * INTO v_t FROM public.instant_tests WHERE id = p_test_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  IF NOT is_course_faculty(v_t.course_id) AND NOT has_role('super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.instant_test_attempts
  SET code_approved = true,
      marks_approved = true,
      approved_at = now(),
      approved_by = auth.uid(),
      final_score = round(
        COALESCE(pretest_score, 0)
        + COALESCE(coding_override_score, coding_score, 0)
        + COALESCE(viva_score, 0),
        2
      ),
      total_score = round(
        COALESCE(pretest_score, 0)
        + COALESCE(coding_override_score, coding_score, 0)
        + COALESCE(viva_score, 0),
        2
      )
  WHERE test_id = p_test_id;

  UPDATE public.instant_tests
  SET status = 'finalized',
      active = false
  WHERE id = p_test_id;

  FOR v_att IN
    SELECT student_id, final_score
    FROM public.instant_test_attempts
    WHERE test_id = p_test_id
  LOOP
    PERFORM public.notify(
      v_att.student_id,
      'instant_test_finalized',
      'Results published: ' || v_t.topic,
      'Your final score is ' || coalesce(v_att.final_score, 0) || ' / ' || v_t.total_marks || '.',
      '/student',
      v_t.institution_id
    );
  END LOOP;

  PERFORM public.audit(
    'finalize_instant_test_marks',
    'instant_test',
    p_test_id::text,
    jsonb_build_object('topic', v_t.topic),
    v_t.institution_id
  );
END;
$$;

-- ── 4c. Final course marks accepted by CoE ─────────────────────────────────

CREATE OR REPLACE FUNCTION decide_final_marks(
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
