-- Engagement live attendance tracking (present, left_early -> absent, absent)
CREATE TABLE IF NOT EXISTS public.engagement_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL REFERENCES public.engagement_activities(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'present' CHECK (status IN ('present', 'left_early', 'absent')),
  camera_on boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (activity_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_engagement_attendance_activity
  ON public.engagement_attendance (activity_id, status);

ALTER TABLE public.engagement_attendance ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS engagement_attendance_select ON public.engagement_attendance;
CREATE POLICY engagement_attendance_select ON public.engagement_attendance
  FOR SELECT TO authenticated
  USING (
    public.is_course_faculty(course_id)
    OR public.can_oversee_course(course_id)
    OR student_id = public.me()
  );

DROP POLICY IF EXISTS engagement_attendance_student_write ON public.engagement_attendance;
CREATE POLICY engagement_attendance_student_write ON public.engagement_attendance
  FOR ALL TO authenticated
  USING (student_id = public.me() AND public.is_course_student(course_id))
  WITH CHECK (student_id = public.me() AND public.is_course_student(course_id));

DROP POLICY IF EXISTS engagement_attendance_faculty_write ON public.engagement_attendance;
CREATE POLICY engagement_attendance_faculty_write ON public.engagement_attendance
  FOR ALL TO authenticated
  USING (public.is_course_faculty(course_id))
  WITH CHECK (public.is_course_faculty(course_id));
