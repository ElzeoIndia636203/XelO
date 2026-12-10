-- Expand placement_jobs.source CHECK constraint to support Greenhouse, Lever,
-- Jobicy, Himalayas, Adzuna, Jooble, and JSearch alongside existing sources.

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
      'manual'
    )
  );
