-- 0129_careerspot_actions_and_country.sql
-- CareerSpot: country/region column on placement_jobs, student like/save job actions,
-- and CSP-safe trending career/tech news table.

ALTER TABLE public.placement_jobs
  ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'Global';

CREATE INDEX IF NOT EXISTS idx_placement_jobs_country
  ON public.placement_jobs (country)
  WHERE active = true;

-- Backfill country from existing location strings
UPDATE public.placement_jobs
SET country = CASE
  WHEN location ~* '\b(india|bangalore|bengaluru|pune|hyderabad|mumbai|delhi|chennai|noida|gurugram)\b' THEN 'India'
  WHEN location ~* '\b(usa|united states|u\.s\.|california|new york|san francisco|texas|seattle|austin|boston|chicago)\b' THEN 'United States'
  WHEN location ~* '\b(uk|united kingdom|london|manchester|england)\b' THEN 'United Kingdom'
  WHEN location ~* '\b(germany|berlin|munich|münchen|hamburg|frankfurt|stuttgart|darmstadt|nürnberg)\b' THEN 'Germany'
  WHEN location ~* '\b(canada|toronto|vancouver|montreal)\b' THEN 'Canada'
  WHEN location ~* '\b(europe|eu|emea)\b' THEN 'Europe'
  WHEN location ~* '\b(worldwide|anywhere|global|remote)\b' THEN 'Worldwide'
  ELSE 'Global'
END
WHERE country = 'Global';

-- Student Like / Save job actions
CREATE TABLE IF NOT EXISTS public.student_job_actions (
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.placement_jobs(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  liked boolean NOT NULL DEFAULT false,
  saved boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, job_id)
);

ALTER TABLE public.student_job_actions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS job_actions_select ON public.student_job_actions;
CREATE POLICY job_actions_select ON public.student_job_actions
  FOR SELECT TO authenticated
  USING (student_id = public.me() OR public.is_super_admin());

CREATE OR REPLACE FUNCTION public.toggle_job_action(
  p_job_id uuid,
  p_liked boolean DEFAULT NULL,
  p_saved boolean DEFAULT NULL
)
RETURNS TABLE(liked boolean, saved boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_inst uuid := public.my_institution();
  v_liked boolean;
  v_saved boolean;
BEGIN
  IF v_uid IS NULL OR v_inst IS NULL OR public.my_role() <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.student_job_actions (student_id, job_id, institution_id, liked, saved, updated_at)
  VALUES (
    v_uid,
    p_job_id,
    v_inst,
    coalesce(p_liked, false),
    coalesce(p_saved, false),
    now()
  )
  ON CONFLICT (student_id, job_id) DO UPDATE SET
    liked = coalesce(p_liked, student_job_actions.liked),
    saved = coalesce(p_saved, student_job_actions.saved),
    updated_at = now()
  RETURNING student_job_actions.liked, student_job_actions.saved
  INTO v_liked, v_saved;

  RETURN QUERY SELECT v_liked, v_saved;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.toggle_job_action(uuid, boolean, boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.toggle_job_action(uuid, boolean, boolean) TO authenticated;

-- Trending Tech & Career News (synced by sync-jobs)
CREATE TABLE IF NOT EXISTS public.career_news (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id text NOT NULL UNIQUE,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'Tech Feed',
  topic text NOT NULL DEFAULT 'Engineering',
  url text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true
);

ALTER TABLE public.career_news ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS career_news_select ON public.career_news;
CREATE POLICY career_news_select ON public.career_news
  FOR SELECT TO authenticated
  USING (active = true OR public.is_super_admin());

INSERT INTO public.career_news (external_id, title, summary, source, topic, url)
VALUES
  ('seed-1', 'Cloud-Native & Kubernetes Skills Lead Entry-Level DevOps Hiring',
   'Employers increasingly prioritize Docker, Kubernetes, CI/CD, and cloud fundamentals alongside core programming.',
   'CareerSpot Brief', 'Cloud & DevOps', 'https://flyy4.com'),
  ('seed-2', 'Full-Stack TypeScript + PostgreSQL Remains Top Stack for Product Teams',
   'React, TypeScript, REST APIs, and relational SQL modeling dominate early-career software engineering job descriptions.',
   'CareerSpot Brief', 'Software Engineering', 'https://flyy4.com'),
  ('seed-3', 'AI Engineering & Python Data Pipelines Grow Across Campus Placements',
   'Hands-on Python, SQL, and applied machine learning projects significantly boost shortlist rates.',
   'CareerSpot Brief', 'Data & AI', 'https://flyy4.com')
ON CONFLICT (external_id) DO NOTHING;
