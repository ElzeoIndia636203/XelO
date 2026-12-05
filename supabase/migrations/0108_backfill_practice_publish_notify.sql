-- Backfill notifications for practice sets that were already published before 0106_practice_publish_notify.sql

DO $$
DECLARE
  v_rec RECORD;
  v_q_count int;
BEGIN
  FOR v_rec IN
    SELECT DISTINCT
      ps.id AS set_id,
      ps.title AS set_title,
      ps.questions AS set_questions,
      c.code AS course_code,
      c.institution_id,
      e.student_id
    FROM public.practice_sets ps
    JOIN public.courses c ON c.id = ps.course_id
    JOIN public.enrollments e ON e.course_id = ps.course_id
    JOIN public.profiles p ON p.id = e.student_id
    WHERE ps.published = true
      AND p.active = true
      AND NOT EXISTS (
        SELECT 1
        FROM public.notifications n
        WHERE n.user_id = e.student_id
          AND n.kind = 'practice_published'
          AND n.link = '/student/practice/' || ps.id::text
      )
  LOOP
    v_q_count := coalesce(jsonb_array_length(coalesce(v_rec.set_questions, '[]'::jsonb)), 0);
    PERFORM public.notify(
      v_rec.student_id,
      'practice_published',
      'New practice set: ' || v_rec.set_title,
      v_rec.course_code || ' · ' || v_q_count || ' practice question' || CASE WHEN v_q_count = 1 THEN '' ELSE 's' END || ' available.',
      '/student/practice/' || v_rec.set_id::text,
      v_rec.institution_id
    );
  END LOOP;
END;
$$;
