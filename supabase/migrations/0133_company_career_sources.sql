-- Company career pages managed by Super Admin for automatic job fetching.

CREATE TABLE IF NOT EXISTS public.company_career_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name text NOT NULL,
  careers_url text NOT NULL UNIQUE,
  provider text NOT NULL DEFAULT 'auto'
    CHECK (provider IN ('auto', 'greenhouse', 'lever', 'ashby', 'generic')),
  board_slug text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT 'India',
  active boolean NOT NULL DEFAULT true,
  last_synced_at timestamptz,
  last_job_count integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_career_sources ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_career_sources_admin_all ON public.company_career_sources;
CREATE POLICY company_career_sources_admin_all ON public.company_career_sources
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

ALTER TABLE public.placement_jobs
  DROP CONSTRAINT IF EXISTS placement_jobs_source_check;

ALTER TABLE public.placement_jobs
  ADD CONSTRAINT placement_jobs_source_check
  CHECK (
    source IN (
      'remotive',
      'arbeitnow',
      'themuse',
      'greenhouse',
      'lever',
      'jobicy',
      'himalayas',
      'adzuna',
      'jooble',
      'jsearch',
      'company_career',
      'manual'
    )
  );
