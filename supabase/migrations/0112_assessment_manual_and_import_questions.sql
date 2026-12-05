-- =============================================================
-- 0112 Add manual & Excel-imported questions to End-Sem Assessment
-- =============================================================

CREATE OR REPLACE FUNCTION add_assessment_questions(
  p_assessment_id uuid,
  p_questions jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_a public.assessments%ROWTYPE;
  v_co public.courses%ROWTYPE;
  v_item jsonb;
  v_qid uuid;
  v_tc jsonb;
  v_ord integer;
  v_lang text;
  v_code text;
  v_added integer := 0;
  v_diff text;
BEGIN
  SELECT * INTO v_a FROM public.assessments WHERE id = p_assessment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT * INTO v_co FROM public.courses WHERE id = v_a.course_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_co.faculty_id <> auth.uid() AND NOT public.has_role('super_admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF v_a.stage NOT IN ('rules', 'generate') THEN
    RAISE EXCEPTION 'stage_locked';
  END IF;

  IF p_questions IS NULL OR jsonb_typeof(p_questions) <> 'array' OR jsonb_array_length(p_questions) = 0 THEN
    RAISE EXCEPTION 'questions_required';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_questions)
  LOOP
    IF nullif(trim(coalesce(v_item->>'title', '')), '') IS NULL
       OR nullif(trim(coalesce(v_item->>'statement', '')), '') IS NULL THEN
      RAISE EXCEPTION 'invalid_question_payload';
    END IF;

    v_diff := lower(coalesce(v_item->>'difficulty', 'medium'));
    IF v_diff NOT IN ('easy', 'medium', 'hard') THEN
      v_diff := 'medium';
    END IF;

    INSERT INTO public.questions (
      institution_id,
      course_id,
      kind,
      assessment_id,
      co_code,
      difficulty,
      title,
      statement,
      input_spec,
      output_spec,
      constraints,
      status,
      source,
      valid,
      created_by
    )
    VALUES (
      v_a.institution_id,
      v_a.course_id,
      'endsem',
      p_assessment_id,
      coalesce(nullif(trim(v_item->>'co_code'), ''), 'CO1'),
      v_diff::question_difficulty,
      trim(v_item->>'title'),
      trim(v_item->>'statement'),
      coalesce(v_item->>'input_spec', ''),
      coalesce(v_item->>'output_spec', ''),
      coalesce(v_item->>'constraints', ''),
      'candidate',
      'faculty',
      true,
      auth.uid()
    )
    RETURNING id INTO v_qid;

    v_ord := 1;
    IF jsonb_typeof(v_item->'visible_tests') = 'array' THEN
      FOR v_tc IN SELECT * FROM jsonb_array_elements(v_item->'visible_tests')
      LOOP
        INSERT INTO public.test_cases (institution_id, question_id, ord, input, expected, hidden)
        VALUES (
          v_a.institution_id,
          v_qid,
          v_ord,
          coalesce(v_tc->>'input', ''),
          coalesce(v_tc->>'expected', ''),
          false
        );
        v_ord := v_ord + 1;
      END LOOP;
    END IF;

    IF jsonb_typeof(v_item->'hidden_tests') = 'array' THEN
      FOR v_tc IN SELECT * FROM jsonb_array_elements(v_item->'hidden_tests')
      LOOP
        INSERT INTO public.test_cases (institution_id, question_id, ord, input, expected, hidden)
        VALUES (
          v_a.institution_id,
          v_qid,
          v_ord,
          coalesce(v_tc->>'input', ''),
          coalesce(v_tc->>'expected', ''),
          true
        );
        v_ord := v_ord + 1;
      END LOOP;
    END IF;

    IF jsonb_typeof(v_item->'references') = 'object' THEN
      FOR v_lang, v_code IN SELECT key, value FROM jsonb_each_text(v_item->'references')
      LOOP
        IF v_lang IN ('c', 'cpp', 'java', 'python', 'rust', 'go') AND length(trim(coalesce(v_code, ''))) > 0 THEN
          INSERT INTO public.reference_solutions (institution_id, question_id, lang, code)
          VALUES (v_a.institution_id, v_qid, v_lang, v_code)
          ON CONFLICT (question_id, lang) DO UPDATE SET code = EXCLUDED.code;
        END IF;
      END LOOP;
    END IF;

    INSERT INTO public.assessment_questions (institution_id, assessment_id, question_id, approved)
    VALUES (v_a.institution_id, p_assessment_id, v_qid, false);

    v_added := v_added + 1;
  END LOOP;

  IF v_a.stage = 'rules' THEN
    UPDATE public.assessments
    SET stage = 'generate',
        rules_locked = true
    WHERE id = p_assessment_id;
  END IF;

  PERFORM public.audit(
    'assessment_questions_added',
    'assessment',
    p_assessment_id::text,
    jsonb_build_object('added', v_added),
    v_a.institution_id
  );

  RETURN v_added;
END;
$$;

GRANT EXECUTE ON FUNCTION add_assessment_questions(uuid, jsonb) TO authenticated;
