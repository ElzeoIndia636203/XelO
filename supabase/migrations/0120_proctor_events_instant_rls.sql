-- Allow course staff and the owning student to SELECT proctor_events for
-- instant coding tests (via instant_attempt_id). Previously 0019_endsem_access.sql
-- only checked paper_id, so all instant test proctor_events were hidden by RLS.

DROP POLICY IF EXISTS proctor_events_instant_staff_select ON public.proctor_events;
CREATE POLICY proctor_events_instant_staff_select ON public.proctor_events
  FOR SELECT TO authenticated
  USING (
    instant_attempt_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.instant_test_attempts ita
      JOIN public.instant_tests it ON it.id = ita.test_id
      WHERE ita.id = proctor_events.instant_attempt_id
        AND can_read_course(it.course_id)
    )
  );

DROP POLICY IF EXISTS proctor_events_instant_student_select ON public.proctor_events;
CREATE POLICY proctor_events_instant_student_select ON public.proctor_events
  FOR SELECT TO authenticated
  USING (
    instant_attempt_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.instant_test_attempts ita
      WHERE ita.id = proctor_events.instant_attempt_id
        AND ita.student_id = auth.uid()
    )
  );
