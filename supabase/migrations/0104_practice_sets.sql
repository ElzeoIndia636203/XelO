-- Practice tab: unproctored, ungraded coding practice sets for faculty & students

CREATE TABLE IF NOT EXISTS public.practice_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  title text NOT NULL,
  topic text NOT NULL DEFAULT '',
  co_code text NOT NULL DEFAULT '',
  allowed_langs text[] NOT NULL DEFAULT ARRAY['c', 'cpp', 'java', 'python']::text[],
  published boolean NOT NULL DEFAULT false,
  questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_practice_sets_course ON public.practice_sets (course_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.practice_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  practice_set_id uuid NOT NULL REFERENCES public.practice_sets(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  solved_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (practice_set_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_practice_progress_student ON public.practice_progress (student_id, practice_set_id);

ALTER TABLE public.practice_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.practice_progress ENABLE ROW LEVEL SECURITY;

-- Faculty & oversight only on practice_sets (hidden_tests & reference_code live inside questions jsonb)
DROP POLICY IF EXISTS practice_sets_staff_read ON public.practice_sets;
CREATE POLICY practice_sets_staff_read
  ON public.practice_sets
  FOR SELECT
  TO authenticated
  USING (public.is_course_faculty(course_id) OR public.can_oversee_course(course_id));

-- Students read only their own practice_progress; staff read course progress
DROP POLICY IF EXISTS practice_progress_read ON public.practice_progress;
CREATE POLICY practice_progress_read
  ON public.practice_progress
  FOR SELECT
  TO authenticated
  USING (
    student_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.practice_sets ps
      WHERE ps.id = practice_progress.practice_set_id
        AND (public.is_course_faculty(ps.course_id) OR public.can_oversee_course(ps.course_id))
    )
  );

CREATE OR REPLACE FUNCTION public.faculty_upsert_practice_set(
  p_course_id uuid,
  p_title text,
  p_topic text DEFAULT '',
  p_co_code text DEFAULT '',
  p_allowed_langs text[] DEFAULT ARRAY['c', 'cpp', 'java', 'python']::text[],
  p_questions jsonb DEFAULT '[]'::jsonb,
  p_published boolean DEFAULT false,
  p_set_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_co public.courses%ROWTYPE;
  v_id uuid;
BEGIN
  IF NOT public.is_course_faculty(p_course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = p_course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF trim(coalesce(p_title, '')) = '' OR jsonb_typeof(coalesce(p_questions, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF p_set_id IS NOT NULL THEN
    UPDATE public.practice_sets
    SET title = trim(p_title),
        topic = trim(coalesce(p_topic, '')),
        co_code = trim(coalesce(p_co_code, '')),
        allowed_langs = CASE WHEN coalesce(array_length(p_allowed_langs, 1), 0) > 0 THEN p_allowed_langs ELSE ARRAY['c']::text[] END,
        questions = coalesce(p_questions, '[]'::jsonb),
        published = coalesce(p_published, false),
        updated_at = now()
    WHERE id = p_set_id AND course_id = p_course_id
    RETURNING id INTO v_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v_id;
  END IF;

  INSERT INTO public.practice_sets (
    institution_id, course_id, created_by, title, topic, co_code, allowed_langs, published, questions
  ) VALUES (
    v_co.institution_id,
    v_co.id,
    auth.uid(),
    trim(p_title),
    trim(coalesce(p_topic, '')),
    trim(coalesce(p_co_code, '')),
    CASE WHEN coalesce(array_length(p_allowed_langs, 1), 0) > 0 THEN p_allowed_langs ELSE ARRAY['c']::text[] END,
    coalesce(p_published, false),
    coalesce(p_questions, '[]'::jsonb)
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.faculty_toggle_practice_publish(
  p_set_id uuid,
  p_published boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ps public.practice_sets%ROWTYPE;
BEGIN
  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF NOT public.is_course_faculty(v_ps.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.practice_sets
  SET published = coalesce(p_published, false),
      updated_at = now()
  WHERE id = p_set_id;

  RETURN coalesce(p_published, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.faculty_delete_practice_set(p_set_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ps public.practice_sets%ROWTYPE;
BEGIN
  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF NOT public.is_course_faculty(v_ps.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  DELETE FROM public.practice_sets WHERE id = p_set_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.faculty_list_practice_progress(p_set_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ps public.practice_sets%ROWTYPE;
  v_rows jsonb;
BEGIN
  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF NOT (public.is_course_faculty(v_ps.course_id) OR public.can_oversee_course(v_ps.course_id)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT coalesce(jsonb_agg(row_obj ORDER BY roll_no, full_name), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      p.id AS student_id,
      p.full_name,
      p.roll_no,
      coalesce(pp.solved_count, 0) AS solved_count,
      pp.updated_at,
      jsonb_build_object(
        'student_id', p.id,
        'full_name', p.full_name,
        'roll_no', coalesce(p.roll_no, ''),
        'solved_count', coalesce(pp.solved_count, 0),
        'updated_at', pp.updated_at
      ) AS row_obj
    FROM public.enrollments e
    JOIN public.profiles p ON p.id = e.student_id
    LEFT JOIN public.practice_progress pp
      ON pp.practice_set_id = p_set_id AND pp.student_id = e.student_id
    WHERE e.course_id = v_ps.course_id
  ) t;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.student_list_practice_sets()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  IF public.my_role() <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT coalesce(jsonb_agg(row_obj ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      ps.created_at,
      jsonb_build_object(
        'id', ps.id,
        'course_id', ps.course_id,
        'course_code', c.code,
        'course_title', c.title,
        'title', ps.title,
        'topic', ps.topic,
        'co_code', ps.co_code,
        'allowed_langs', ps.allowed_langs,
        'question_count', jsonb_array_length(coalesce(ps.questions, '[]'::jsonb)),
        'solved_count', coalesce(pp.solved_count, 0),
        'updated_at', ps.updated_at
      ) AS row_obj
    FROM public.practice_sets ps
    JOIN public.courses c ON c.id = ps.course_id
    JOIN public.enrollments e ON e.course_id = ps.course_id AND e.student_id = auth.uid()
    LEFT JOIN public.practice_progress pp ON pp.practice_set_id = ps.id AND pp.student_id = auth.uid()
    WHERE ps.published = true
  ) t;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.student_get_practice_set(p_set_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ps public.practice_sets%ROWTYPE;
  v_c public.courses%ROWTYPE;
  v_pp public.practice_progress%ROWTYPE;
  v_sanitized jsonb := '[]'::jsonb;
  v_q jsonb;
BEGIN
  IF public.my_role() <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id;
  IF NOT FOUND OR NOT v_ps.published THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_student(v_ps.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_c FROM public.courses WHERE id = v_ps.course_id;
  SELECT * INTO v_pp FROM public.practice_progress WHERE practice_set_id = p_set_id AND student_id = auth.uid();

  FOR v_q IN SELECT value FROM jsonb_array_elements(coalesce(v_ps.questions, '[]'::jsonb))
  LOOP
    v_sanitized := v_sanitized || jsonb_build_array(
      jsonb_build_object(
        'id', v_q->>'id',
        'title', v_q->>'title',
        'statement', v_q->>'statement',
        'input_spec', coalesce(v_q->>'input_spec', ''),
        'output_spec', coalesce(v_q->>'output_spec', ''),
        'constraints', coalesce(v_q->>'constraints', ''),
        'sample_input', coalesce(v_q->>'sample_input', ''),
        'sample_output', coalesce(v_q->>'sample_output', ''),
        'difficulty', coalesce(v_q->>'difficulty', 'easy'),
        'co_code', coalesce(v_q->>'co_code', v_ps.co_code),
        'visible_tests', coalesce(v_q->'visible_tests', '[]'::jsonb),
        'hidden_count', jsonb_array_length(coalesce(v_q->'hidden_tests', '[]'::jsonb))
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'id', v_ps.id,
    'course_id', v_ps.course_id,
    'course_code', v_c.code,
    'course_title', v_c.title,
    'title', v_ps.title,
    'topic', v_ps.topic,
    'co_code', v_ps.co_code,
    'allowed_langs', v_ps.allowed_langs,
    'solved_count', coalesce(v_pp.solved_count, 0),
    'answers', coalesce(v_pp.answers, '{}'::jsonb),
    'questions', v_sanitized
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.student_save_practice_draft(
  p_set_id uuid,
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
  v_ps public.practice_sets%ROWTYPE;
  v_pp public.practice_progress%ROWTYPE;
  v_answers jsonb;
  v_prev jsonb;
  v_merged jsonb;
BEGIN
  IF public.my_role() <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id;
  IF NOT FOUND OR NOT v_ps.published THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT public.is_course_student(v_ps.course_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.practice_progress (
    institution_id, practice_set_id, student_id, answers, solved_count
  ) VALUES (
    v_ps.institution_id, v_ps.id, auth.uid(), '{}'::jsonb, 0
  )
  ON CONFLICT (practice_set_id, student_id) DO NOTHING;

  SELECT * INTO v_pp
  FROM public.practice_progress
  WHERE practice_set_id = v_ps.id AND student_id = auth.uid()
  FOR UPDATE;

  v_answers := coalesce(v_pp.answers, '{}'::jsonb);
  v_prev := coalesce(v_answers->p_question_id, '{}'::jsonb);
  v_merged := v_prev || jsonb_build_object('lang', p_lang, 'code', p_code);
  v_answers := jsonb_set(v_answers, ARRAY[p_question_id], v_merged, true);

  UPDATE public.practice_progress
  SET answers = v_answers,
      updated_at = now()
  WHERE id = v_pp.id;

  RETURN jsonb_build_object('saved', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_practice_submission(
  p_set_id uuid,
  p_student_id uuid,
  p_question_id text,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ps public.practice_sets%ROWTYPE;
  v_pp public.practice_progress%ROWTYPE;
  v_answers jsonb;
  v_prev jsonb;
  v_merged jsonb;
  v_solved integer := 0;
  v_kv RECORD;
BEGIN
  SELECT * INTO v_ps FROM public.practice_sets WHERE id = p_set_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  INSERT INTO public.practice_progress (
    institution_id, practice_set_id, student_id, answers, solved_count
  ) VALUES (
    v_ps.institution_id, v_ps.id, p_student_id, '{}'::jsonb, 0
  )
  ON CONFLICT (practice_set_id, student_id) DO NOTHING;

  SELECT * INTO v_pp
  FROM public.practice_progress
  WHERE practice_set_id = v_ps.id AND student_id = p_student_id
  FOR UPDATE;

  v_answers := coalesce(v_pp.answers, '{}'::jsonb);
  v_prev := coalesce(v_answers->p_question_id, '{}'::jsonb);
  v_merged := v_prev || coalesce(p_patch, '{}'::jsonb);
  v_answers := jsonb_set(v_answers, ARRAY[p_question_id], v_merged, true);

  FOR v_kv IN SELECT value FROM jsonb_each(v_answers)
  LOOP
    IF coalesce((v_kv.value->>'solved')::boolean, false) THEN
      v_solved := v_solved + 1;
    END IF;
  END LOOP;

  UPDATE public.practice_progress
  SET answers = v_answers,
      solved_count = v_solved,
      updated_at = now()
  WHERE id = v_pp.id;

  RETURN jsonb_build_object('solved_count', v_solved);
END;
$$;

REVOKE ALL ON FUNCTION public.faculty_upsert_practice_set(uuid, text, text, text, text[], jsonb, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_upsert_practice_set(uuid, text, text, text, text[], jsonb, boolean, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.faculty_toggle_practice_publish(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_toggle_practice_publish(uuid, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.faculty_delete_practice_set(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_delete_practice_set(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.faculty_list_practice_progress(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_list_practice_progress(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.student_list_practice_sets() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_list_practice_sets() TO authenticated;

REVOKE ALL ON FUNCTION public.student_get_practice_set(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_get_practice_set(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.student_save_practice_draft(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_save_practice_draft(uuid, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.record_practice_submission(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_practice_submission(uuid, uuid, text, jsonb) TO service_role;
