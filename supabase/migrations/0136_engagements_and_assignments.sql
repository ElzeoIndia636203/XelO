-- Engagements (Kahoot quiz, flashcards, match columns, wordcloud, youtube, ppt, pdf)
-- and PDF Assignments with Online Evaluation, AI/Plag check, and CO attainment linkage.

CREATE TABLE IF NOT EXISTS public.engagement_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('kahoot_quiz', 'flashcards', 'match_columns', 'wordcloud', 'youtube', 'ppt', 'pdf')),
  title text NOT NULL,
  topic text NOT NULL DEFAULT '',
  difficulty text NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'completed', 'closed')),
  current_question_index integer NOT NULL DEFAULT 0,
  question_started_at timestamptz,
  timer_seconds integer NOT NULL DEFAULT 30,
  content jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_engagement_activities_course
  ON public.engagement_activities (course_id, status, created_at DESC);

ALTER TABLE public.engagement_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS engagement_activities_select ON public.engagement_activities;
CREATE POLICY engagement_activities_select ON public.engagement_activities
  FOR SELECT TO authenticated
  USING (
    public.is_course_faculty(course_id)
    OR public.can_oversee_course(course_id)
    OR (public.is_course_student(course_id) AND status IN ('live', 'completed', 'closed'))
  );

DROP POLICY IF EXISTS engagement_activities_faculty_write ON public.engagement_activities;
CREATE POLICY engagement_activities_faculty_write ON public.engagement_activities
  FOR ALL TO authenticated
  USING (public.is_course_faculty(course_id))
  WITH CHECK (public.is_course_faculty(course_id));

CREATE TABLE IF NOT EXISTS public.engagement_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL REFERENCES public.engagement_activities(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  question_index integer NOT NULL DEFAULT 0,
  answer_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_correct boolean NOT NULL DEFAULT false,
  points integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_engagement_responses_activity
  ON public.engagement_responses (activity_id, question_index, created_at DESC);

ALTER TABLE public.engagement_responses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS engagement_responses_select ON public.engagement_responses;
CREATE POLICY engagement_responses_select ON public.engagement_responses
  FOR SELECT TO authenticated
  USING (
    public.is_course_faculty(course_id)
    OR public.can_oversee_course(course_id)
    OR public.is_course_student(course_id)
  );

DROP POLICY IF EXISTS engagement_responses_student_insert ON public.engagement_responses;
CREATE POLICY engagement_responses_student_insert ON public.engagement_responses
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = public.me()
    AND public.is_course_student(course_id)
  );

CREATE OR REPLACE FUNCTION public.engagement_leaderboard(p_activity_id uuid)
RETURNS TABLE (
  student_id uuid,
  full_name text,
  roll_no text,
  total_points bigint,
  correct_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    r.student_id,
    p.full_name,
    coalesce(p.roll_no, '') AS roll_no,
    sum(r.points)::bigint AS total_points,
    sum(CASE WHEN r.is_correct THEN 1 ELSE 0 END)::bigint AS correct_count
  FROM public.engagement_responses r
  JOIN public.profiles p ON p.id = r.student_id
  WHERE r.activity_id = p_activity_id
  GROUP BY r.student_id, p.full_name, p.roll_no
  ORDER BY total_points DESC, correct_count DESC, min(r.created_at) ASC;
$$;

GRANT EXECUTE ON FUNCTION public.engagement_leaderboard(uuid) TO authenticated;

-- PDF Assignments & Online Evaluation Portal
CREATE TABLE IF NOT EXISTS public.pdf_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL,
  kind text NOT NULL DEFAULT 'assignment' CHECK (kind IN ('assignment', 'assessment')),
  instructions text NOT NULL DEFAULT '',
  due_at timestamptz,
  graded boolean NOT NULL DEFAULT false,
  co_code text NOT NULL DEFAULT '',
  questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_marks numeric(6,2) NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pdf_assignments_course
  ON public.pdf_assignments (course_id, created_at DESC);

ALTER TABLE public.pdf_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pdf_assignments_select ON public.pdf_assignments;
CREATE POLICY pdf_assignments_select ON public.pdf_assignments
  FOR SELECT TO authenticated
  USING (
    public.is_course_faculty(course_id)
    OR public.can_oversee_course(course_id)
    OR (public.is_course_student(course_id) AND active = true)
  );

DROP POLICY IF EXISTS pdf_assignments_faculty_write ON public.pdf_assignments;
CREATE POLICY pdf_assignments_faculty_write ON public.pdf_assignments
  FOR ALL TO authenticated
  USING (public.is_course_faculty(course_id))
  WITH CHECK (public.is_course_faculty(course_id));

CREATE TABLE IF NOT EXISTS public.pdf_assignment_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES public.pdf_assignments(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storage_path text NOT NULL DEFAULT '',
  file_name text NOT NULL DEFAULT '',
  extracted_text text NOT NULL DEFAULT '',
  question_marks jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_awarded numeric(6,2),
  feedback text NOT NULL DEFAULT '',
  evaluated_at timestamptz,
  evaluated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ai_score integer CHECK (ai_score IS NULL OR ai_score BETWEEN 0 AND 100),
  plag_score integer CHECK (plag_score IS NULL OR plag_score BETWEEN 0 AND 100),
  plag_report jsonb NOT NULL DEFAULT '{}'::jsonb,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_pdf_assignment_submissions_assignment
  ON public.pdf_assignment_submissions (assignment_id, submitted_at DESC);

ALTER TABLE public.pdf_assignment_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pdf_submissions_select ON public.pdf_assignment_submissions;
CREATE POLICY pdf_submissions_select ON public.pdf_assignment_submissions
  FOR SELECT TO authenticated
  USING (
    student_id = public.me()
    OR public.is_course_faculty(course_id)
    OR public.can_oversee_course(course_id)
  );

DROP POLICY IF EXISTS pdf_submissions_student_insert ON public.pdf_assignment_submissions;
CREATE POLICY pdf_submissions_student_insert ON public.pdf_assignment_submissions
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = public.me()
    AND public.is_course_student(course_id)
  );

DROP POLICY IF EXISTS pdf_submissions_student_update ON public.pdf_assignment_submissions;
CREATE POLICY pdf_submissions_student_update ON public.pdf_assignment_submissions
  FOR UPDATE TO authenticated
  USING (
    (student_id = public.me() AND evaluated_at IS NULL)
    OR public.is_course_faculty(course_id)
  )
  WITH CHECK (
    (student_id = public.me() AND evaluated_at IS NULL)
    OR public.is_course_faculty(course_id)
  );
